from fastapi import APIRouter, Depends, HTTPException, Query

from app.advanced.engine import (
    build_dependency_map,
    build_historical_comparison,
    run_multistep_investigation,
)
from app.advanced.remediation import build_remediation_plan, execute_approved_remediation
from app.advanced.store import governance_store
from app.core.config import settings
from app.core.security import Principal, parse_auth_tokens, require_role
from app.schemas.advanced import (
    AuditLogListResponse,
    DependencyMapResponse,
    HistoricalComparisonResponse,
    RemediationDecisionRequest,
    RemediationExecuteRequest,
    RemediationListResponse,
    RemediationProposalRequest,
    RemediationRecord,
    WorkflowRunListResponse,
    WorkflowRunRecord,
    WorkflowRunRequest,
)

router = APIRouter(tags=["Advanced Agent Capabilities"])


@router.get("/security/status")
async def get_security_status():
    return {
        "auth_enabled": settings.auth_enabled,
        "configured_token_count": len(parse_auth_tokens(settings.auth_tokens)),
        "rate_limit_rpm": settings.rate_limit_rpm,
        "max_request_bytes": settings.max_request_bytes,
        "remediation_execution_enabled": settings.remediation_execution_enabled,
        "devops_engine_token_configured": bool(settings.devops_engine_api_token),
        "secret_redaction_active": True,
    }


@router.get("/workflows/topology", response_model=DependencyMapResponse, dependencies=[Depends(require_role("viewer"))])
async def get_dependency_topology(
    kubernetes_context: str | None = Query(default=None),
    namespace: str | None = Query(default=None),
):
    return await build_dependency_map(
        kubernetes_context=kubernetes_context,
        namespace=namespace,
    )


@router.get("/workflows/history-compare", response_model=HistoricalComparisonResponse, dependencies=[Depends(require_role("viewer"))])
async def get_historical_comparison(
    kubernetes_context: str | None = Query(default=None),
    namespace: str | None = Query(default=None),
    service: str | None = Query(default=None),
):
    return await build_historical_comparison(
        kubernetes_context=kubernetes_context,
        namespace=namespace,
        service=service,
    )


@router.post("/workflows/investigate", response_model=WorkflowRunRecord, dependencies=[Depends(require_role("operator"))])
async def trigger_multistep_investigation(request: WorkflowRunRequest):
    return await run_multistep_investigation(request)


@router.get("/workflows/runs", response_model=WorkflowRunListResponse, dependencies=[Depends(require_role("viewer"))])
async def list_workflow_runs(
    service: str | None = Query(default=None),
    limit: int = Query(default=50, ge=1, le=200),
):
    return WorkflowRunListResponse(
        items=governance_store.list_workflow_runs(service=service, limit=limit)
    )


@router.get("/remediations", response_model=RemediationListResponse, dependencies=[Depends(require_role("viewer"))])
async def list_remediations(limit: int = Query(default=100, ge=1, le=500)):
    items = governance_store.list_remediations(limit=limit)
    return RemediationListResponse(
        pending_count=sum(1 for r in items if r.status == "pending_approval"),
        approved_count=sum(1 for r in items if r.status == "approved"),
        executed_count=sum(1 for r in items if r.status == "executed"),
        rejected_count=sum(1 for r in items if r.status == "rejected"),
        live_execution_enabled=settings.remediation_execution_enabled,
        items=items,
    )


@router.post("/remediations", response_model=RemediationRecord, status_code=201, dependencies=[Depends(require_role("operator"))])
async def propose_remediation(request: RemediationProposalRequest):
    try:
        _, preview, rollback, risk = build_remediation_plan(
            action_type=request.action_type,
            target_name=request.target_name,
            namespace=request.namespace,
            kubernetes_context=request.kubernetes_context,
            replicas=request.replicas,
        )
    except ValueError as exc:
        raise HTTPException(status_code=400, detail=str(exc)) from exc

    return governance_store.create_remediation(
        action_type=request.action_type,
        target_name=request.target_name.strip(),
        namespace=request.namespace.strip() or "default",
        kubernetes_context=request.kubernetes_context.strip(),
        command_preview=preview,
        rollback_hint=rollback,
        risk_level=risk,
        reason=request.reason.strip(),
        replicas=request.replicas,
        incident_id=request.incident_id,
        workflow_run_id=request.workflow_run_id,
        proposed_by=request.proposed_by,
    )


@router.post("/remediations/{remediation_id}/decision", response_model=RemediationRecord)
async def decide_remediation(
    remediation_id: str,
    request: RemediationDecisionRequest,
    principal: Principal = Depends(require_role("admin")),
):
    existing = governance_store.get_remediation(remediation_id)
    if not existing:
        raise HTTPException(status_code=404, detail="Remediation proposal not found.")
    if existing.status not in ("pending_approval", "approved"):
        raise HTTPException(
            status_code=409,
            detail=f"Remediation is already in terminal state '{existing.status}'.",
        )

    updated = governance_store.decide_remediation(
        remediation_id,
        approve=request.decision == "approve",
        reviewer=request.reviewer,
        comment=request.comment,
    )
    assert updated is not None
    return updated


@router.post("/remediations/{remediation_id}/execute", response_model=RemediationRecord)
async def execute_remediation(
    remediation_id: str,
    request: RemediationExecuteRequest | None = None,
    principal: Principal = Depends(require_role("admin")),
):
    req = request or RemediationExecuteRequest()
    existing = governance_store.get_remediation(remediation_id)
    if not existing:
        raise HTTPException(status_code=404, detail="Remediation proposal not found.")

    if existing.status != "approved":
        governance_store.record_audit(
            actor=req.executor,
            action="remediation.execute.denied",
            resource=f"{existing.kubernetes_context}/{existing.namespace}/{existing.target_name}",
            outcome="denied",
            risk_level=existing.risk_level,
            details={"remediation_id": remediation_id, "status": existing.status},
        )
        raise HTTPException(
            status_code=403,
            detail=f"Remediation '{remediation_id}' requires human approval before execution (current status: '{existing.status}').",
        )

    try:
        success, mode, output = await execute_approved_remediation(
            existing, dry_run=req.dry_run
        )
    except PermissionError as exc:
        governance_store.record_audit(
            actor=req.executor,
            action="remediation.execute.blocked",
            resource=f"{existing.kubernetes_context}/{existing.namespace}/{existing.target_name}",
            outcome="denied",
            risk_level=existing.risk_level,
            details={"remediation_id": remediation_id, "reason": str(exc)},
        )
        raise HTTPException(status_code=403, detail=str(exc)) from exc

    updated = governance_store.mark_remediation_executed(
        remediation_id,
        success=success,
        mode=mode,
        output=output,
        executor=req.executor,
    )
    assert updated is not None
    return updated


@router.get("/audit", response_model=AuditLogListResponse, dependencies=[Depends(require_role("admin"))])
async def list_audit_logs(
    action: str | None = Query(default=None),
    actor: str | None = Query(default=None),
    limit: int = Query(default=100, ge=1, le=500),
):
    total, items = governance_store.list_audit_logs(
        action=action, actor=actor, limit=limit
    )
    return AuditLogListResponse(total=total, items=items)
