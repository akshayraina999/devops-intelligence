import json
import re

from fastapi import APIRouter, Depends, HTTPException, Query
import httpx

from app.agent.graph import prepare_chat_workflow
from app.core.security import require_role
from app.incidents.correlator import collect_and_group_incidents
from app.incidents.store import incident_store
from app.schemas.ai import ChatMessage
from app.schemas.incident import (
    IncidentCreateRequest,
    IncidentHypothesizeResponse,
    IncidentListResponse,
    IncidentNoteRequest,
    IncidentRecord,
    IncidentSeverity,
    IncidentStatus,
    IncidentStatusUpdateRequest,
    IncidentSyncRequest,
    IncidentSyncResponse,
)
from app.services.ollama import ollama_service

router = APIRouter(prefix="/incidents", tags=["Incidents"])

_JSON_BLOCK_RE = re.compile(r"\{.*\}", re.DOTALL)


def _extract_hypothesis_payload(raw_text: str, incident: IncidentRecord) -> dict:
    fallback = {
        "title": f"AI root-cause analysis for {incident.namespace}/{incident.service}",
        "confidence": "medium",
        "reasoning": raw_text.strip() or "Review observed evidence and verify cluster state.",
        "supporting_evidence": [
            f"[{e.source}] {e.title}: {e.detail}" for e in incident.evidence[:4]
        ],
        "recommended_checks": [
            f"kubectl get pods,events -n {incident.namespace}",
            f"kubectl logs -n {incident.namespace} -l app={incident.service} --tail=100",
        ],
    }

    match = _JSON_BLOCK_RE.search(raw_text or "")
    if not match:
        return fallback

    try:
        parsed = json.loads(match.group(0))
    except json.JSONDecodeError:
        return fallback

    if not isinstance(parsed, dict):
        return fallback

    confidence = str(parsed.get("confidence", "medium")).lower()
    if confidence not in ("high", "medium", "low"):
        confidence = "medium"

    supporting = parsed.get("supporting_evidence")
    if not isinstance(supporting, list) or not supporting:
        supporting = fallback["supporting_evidence"]

    checks = parsed.get("recommended_checks")
    if not isinstance(checks, list) or not checks:
        checks = fallback["recommended_checks"]

    return {
        "title": str(parsed.get("title") or fallback["title"])[:200],
        "confidence": confidence,
        "reasoning": str(parsed.get("reasoning") or fallback["reasoning"])[:2500],
        "supporting_evidence": [str(item)[:300] for item in supporting[:6]],
        "recommended_checks": [str(item)[:300] for item in checks[:6]],
    }


@router.get("", response_model=IncidentListResponse, dependencies=[Depends(require_role("viewer"))])
async def list_incidents(
    status: IncidentStatus | None = Query(default=None),
    severity: IncidentSeverity | None = Query(default=None),
    service: str | None = Query(default=None),
    search: str | None = Query(default=None),
    limit: int = Query(default=100, ge=1, le=500),
):
    stats, items = incident_store.list_incidents(
        status=status,
        severity=severity,
        service=service,
        search=search,
        limit=limit,
    )
    return IncidentListResponse(stats=stats, items=items)


@router.post("/sync", response_model=IncidentSyncResponse, dependencies=[Depends(require_role("operator"))])
async def sync_incidents(request: IncidentSyncRequest | None = None):
    req = request or IncidentSyncRequest()
    k8s_ctx, candidates, warnings = await collect_and_group_incidents(
        kubernetes_context=req.kubernetes_context,
        namespace=req.namespace,
        cicd_provider=req.cicd_provider,
        cicd_project=req.cicd_project,
    )
    created, updated, reopened = incident_store.sync_detected_incidents(candidates)
    stats, items = incident_store.list_incidents(limit=100)
    return IncidentSyncResponse(
        kubernetes_context=k8s_ctx,
        created_count=created,
        updated_count=updated,
        reopened_count=reopened,
        warnings=warnings,
        stats=stats,
        items=items,
    )


@router.post("", response_model=IncidentRecord, status_code=201, dependencies=[Depends(require_role("operator"))])
async def create_incident(request: IncidentCreateRequest):
    return incident_store.create_manual_incident(request)


@router.get("/{incident_id}", response_model=IncidentRecord)
async def get_incident(incident_id: str):
    record = incident_store.get_incident(incident_id)
    if not record:
        raise HTTPException(status_code=404, detail="Incident not found.")
    return record


@router.patch("/{incident_id}/status", response_model=IncidentRecord, dependencies=[Depends(require_role("operator"))])
async def update_incident_status(
    incident_id: str, request: IncidentStatusUpdateRequest
):
    record = incident_store.update_status(
        incident_id,
        status=request.status,
        note=request.note,
        actor=request.actor,
    )
    if not record:
        raise HTTPException(status_code=404, detail="Incident not found.")
    return record


@router.post("/{incident_id}/notes", response_model=IncidentRecord, dependencies=[Depends(require_role("operator"))])
async def add_incident_note(incident_id: str, request: IncidentNoteRequest):
    record = incident_store.add_note(
        incident_id,
        note=request.note,
        actor=request.actor,
    )
    if not record:
        raise HTTPException(status_code=404, detail="Incident not found.")
    return record


@router.post("/{incident_id}/hypothesize", response_model=IncidentHypothesizeResponse, dependencies=[Depends(require_role("operator"))])
async def hypothesize_incident(incident_id: str):
    record = incident_store.get_incident(incident_id)
    if not record:
        raise HTTPException(status_code=404, detail="Incident not found.")

    evidence_summary = "\n".join(
        f"- [{e.source}] ({e.severity}) {e.title}: {e.detail}"
        for e in record.evidence[:15]
    ) or "- No structured evidence items recorded yet."

    prompt = (
        "Analyze this production incident and return ONLY valid JSON with keys "
        '"title", "confidence" ("high"|"medium"|"low"), "reasoning", '
        '"supporting_evidence" (list of strings citing exact observed evidence), '
        'and "recommended_checks" (list of strictly read-only diagnostic commands).\n\n'
        f"Incident: {record.title}\n"
        f"Service: {record.namespace}/{record.service}\n"
        f"Severity: {record.severity}, Occurrences: {record.occurrence_count}\n"
        f"Summary: {record.summary}\n"
        f"Recorded Evidence:\n{evidence_summary}"
    )

    state = await prepare_chat_workflow(
        [ChatMessage(role="user", content=prompt)],
        kubernetes_context=record.kubernetes_context,
        namespace=record.namespace,
        observability_service=record.service,
        incident_id=record.id,
    )

    try:
        result = await ollama_service.chat(
            [ChatMessage(role="user", content=prompt)],
            system_prompt=state.get("system_instruction"),
        )
    except httpx.TimeoutException as exc:
        raise HTTPException(
            status_code=504,
            detail="Ollama timed out while generating an AI incident hypothesis.",
        ) from exc
    except httpx.ConnectError as exc:
        raise HTTPException(
            status_code=503,
            detail="Ollama is unavailable; verify local LLM connectivity before generating an AI hypothesis.",
        ) from exc
    except httpx.HTTPError as exc:
        raise HTTPException(
            status_code=502,
            detail=f"AI hypothesis request failed: {exc}",
        ) from exc

    raw_content = str(result.get("message", {}).get("content", ""))
    parsed = _extract_hypothesis_payload(raw_content, record)
    saved = incident_store.save_ai_hypothesis(
        incident_id,
        title=parsed["title"],
        confidence=parsed["confidence"],
        reasoning=parsed["reasoning"],
        supporting_evidence=parsed["supporting_evidence"],
        recommended_checks=parsed["recommended_checks"],
    )
    if not saved:
        raise HTTPException(status_code=404, detail="Incident not found.")

    updated_record, generated_hyp = saved
    return IncidentHypothesizeResponse(
        incident=updated_record,
        generated_hypothesis=generated_hyp,
    )
