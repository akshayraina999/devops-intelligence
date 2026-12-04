import time
from typing import Any, TypedDict

import httpx
from langgraph.graph import END, START, StateGraph

from app.advanced.remediation import build_remediation_plan
from app.advanced.store import governance_store
from app.agent.tools import redact_sensitive_text
from app.incidents.store import incident_store
from app.schemas.advanced import (
    DependencyEdge,
    DependencyMapResponse,
    DependencyNode,
    HistoricalComparisonResponse,
    HistoricalDeltaItem,
    WorkflowRunRecord,
    WorkflowRunRequest,
    WorkflowStepResult,
)
from app.schemas.ai import ChatMessage
from app.services.devops_engine import devops_engine_service
from app.services.ollama import ollama_service


async def build_dependency_map(
    *,
    kubernetes_context: str | None = None,
    namespace: str | None = None,
) -> DependencyMapResponse:
    """Fuse Kubernetes Service/Workload/Config topology with OpenTelemetry span edges."""
    warnings: list[str] = []
    ctx = (kubernetes_context or "").strip() or None
    if not ctx:
        try:
            statuses = await devops_engine_service.get_cluster_statuses()
            ctx = statuses.get("current_context") or None
        except (httpx.HTTPError, ValueError) as exc:
            warnings.append(f"Cluster discovery unavailable ({type(exc).__name__}).")

    node_map: dict[str, DependencyNode] = {}
    edge_keys: set[str] = set()
    edges: list[DependencyEdge] = []

    def add_node(node: DependencyNode) -> None:
        if node.id not in node_map:
            node_map[node.id] = node

    def add_edge(edge: DependencyEdge) -> None:
        key = f"{edge.source}|{edge.relation}|{edge.target}"
        if key not in edge_keys:
            edge_keys.add(key)
            edges.append(edge)

    if ctx:
        try:
            topo = await devops_engine_service.get_topology(ctx, namespace=namespace)
            for raw_n in topo.get("nodes") or []:
                add_node(
                    DependencyNode(
                        id=str(raw_n.get("id", "")),
                        kind=str(raw_n.get("kind", "Resource")),
                        name=str(raw_n.get("name", "")),
                        namespace=raw_n.get("namespace"),
                        status=raw_n.get("status"),
                        detail=redact_sensitive_text(str(raw_n.get("detail") or "")) or None,
                        source="kubernetes",
                    )
                )
            for raw_e in topo.get("edges") or []:
                add_edge(
                    DependencyEdge(
                        source=str(raw_e.get("source", "")),
                        target=str(raw_e.get("target", "")),
                        relation=str(raw_e.get("relation", "depends_on")),
                        detail=raw_e.get("detail"),
                    )
                )
        except (httpx.HTTPError, ValueError) as exc:
            warnings.append(f"Kubernetes topology unavailable ({type(exc).__name__}).")

    # Enrich with OpenTelemetry span parent->child service dependencies when traces exist.
    try:
        traces = await devops_engine_service.search_observability_traces(limit=15, since_minutes=60)
        for tr in traces:
            spans = tr.get("spans") or []
            by_span_id = {sp.get("span_id"): sp for sp in spans if sp.get("span_id")}
            for sp in spans:
                child_svc = str(sp.get("service_name") or "").strip()
                if not child_svc:
                    continue
                parent_id = sp.get("parent_span_id")
                parent_svc = (
                    str(by_span_id[parent_id].get("service_name") or "").strip()
                    if parent_id and parent_id in by_span_id
                    else ""
                )
                child_node_id = f"OtelService:{child_svc}"
                add_node(
                    DependencyNode(
                        id=child_node_id,
                        kind="OtelService",
                        name=child_svc,
                        status="error" if tr.get("has_error") else "healthy",
                        source="opentelemetry",
                    )
                )
                if parent_svc and parent_svc != child_svc:
                    parent_node_id = f"OtelService:{parent_svc}"
                    add_node(
                        DependencyNode(
                            id=parent_node_id,
                            kind="OtelService",
                            name=parent_svc,
                            source="opentelemetry",
                        )
                    )
                    add_edge(
                        DependencyEdge(
                            source=parent_node_id,
                            target=child_node_id,
                            relation="otel_trace_calls",
                            detail=sp.get("operation_name"),
                        )
                    )
    except (httpx.HTTPError, ValueError):
        pass

    return DependencyMapResponse(
        kubernetes_context=ctx,
        namespace=namespace,
        nodes=list(node_map.values()),
        edges=edges,
        warnings=warnings,
    )


async def build_historical_comparison(
    *,
    kubernetes_context: str | None = None,
    namespace: str | None = None,
    service: str | None = None,
) -> HistoricalComparisonResponse:
    """Compare live cluster & service health against persisted incident and workflow history."""
    ctx = (kubernetes_context or "").strip() or None
    svc_filter = (service or "").strip() or None

    _, all_incidents = incident_store.list_incidents(service=svc_filter, limit=200)
    if namespace:
        all_incidents = [i for i in all_incidents if i.namespace == namespace]

    past_runs = governance_store.list_workflow_runs(service=svc_filter, limit=50)
    recurring = sorted(
        {i.group_key for i in all_incidents if i.occurrence_count >= 2}
    )

    deltas: list[HistoricalDeltaItem] = []

    active_inc = [i for i in all_incidents if i.status != "resolved"]
    resolved_inc = [i for i in all_incidents if i.status == "resolved"]

    if all_incidents:
        deltas.append(
            HistoricalDeltaItem(
                category="Incidents",
                title="Recurring vs resolved incident trend",
                baseline=f"{len(resolved_inc)} resolved historical incident(s)",
                current=f"{len(active_inc)} currently active incident(s)",
                trend="regression"
                if any(i.occurrence_count >= 2 and i.status != "resolved" for i in all_incidents)
                else ("improved" if len(active_inc) == 0 and len(resolved_inc) > 0 else "stable"),
                detail=(
                    f"Recurring service groups: {', '.join(recurring)}"
                    if recurring
                    else "No multi-occurrence regressions recorded."
                ),
            )
        )

    if ctx:
        try:
            workloads = await devops_engine_service.list_workloads(ctx, namespace)
            pods = await devops_engine_service.list_pods(ctx, namespace)
            if svc_filter:
                workloads = [w for w in workloads if svc_filter.lower() in str(w.get("name", "")).lower()]
                pods = [p for p in pods if svc_filter.lower() in str(p.get("name", "")).lower()]

            degraded = [w for w in workloads if str(w.get("status", "")).lower() == "degraded"]
            restarting = [p for p in pods if int(p.get("restarts") or 0) > 0]
            prior_critical = sum(1 for i in all_incidents if i.severity == "critical")

            deltas.append(
                HistoricalDeltaItem(
                    category="Kubernetes Workloads",
                    title=f"Live readiness vs historical baseline ({ctx})",
                    baseline=f"{prior_critical} prior critical incident(s) recorded",
                    current=f"{len(degraded)}/{len(workloads)} degraded workload(s), {len(restarting)} pod(s) with restarts",
                    trend="regression" if degraded or len(restarting) > 0 else "stable",
                    detail=", ".join(w.get("name", "") for w in degraded[:5]) or "All inspected workloads currently healthy.",
                )
            )
        except (httpx.HTTPError, ValueError):
            pass

    if not deltas:
        deltas.append(
            HistoricalDeltaItem(
                category="Baseline",
                title="Insufficient historical baseline",
                baseline="0 recorded incidents or prior workflows",
                current="Monitoring initial baseline",
                trend="new",
                detail="Run Incident Center correlation or Multi-Step Workflows to accumulate comparison history.",
            )
        )

    summary = (
        f"Compared against {len(all_incidents)} historical incident(s) and {len(past_runs)} prior investigation run(s)"
        + (f" for service '{svc_filter}'." if svc_filter else ".")
    )

    return HistoricalComparisonResponse(
        kubernetes_context=ctx,
        namespace=namespace,
        service=svc_filter,
        prior_incidents_count=len(all_incidents),
        recurring_groups=recurring,
        recent_workflows_count=len(past_runs),
        deltas=deltas,
        summary=summary,
    )


class _WorkflowState(TypedDict, total=False):
    goal: str
    kubernetes_context: str | None
    namespace: str | None
    service: str | None
    incident_id: str | None
    create_remediation_proposals: bool
    steps: list[WorkflowStepResult]
    blast_radius: list[str]
    historical_notes: list[str]
    degraded_deployments: list[dict[str, Any]]
    unhealthy_pods: list[dict[str, Any]]
    synthesis: str
    proposed_remediation_ids: list[str]
    used_llm: bool
    has_warnings: bool


async def _discover_scope_node(state: _WorkflowState) -> dict:
    started = time.perf_counter()
    ctx = (state.get("kubernetes_context") or "").strip() or None
    ns = state.get("namespace")
    svc = (state.get("service") or "").strip().lower() or None
    findings: list[str] = []
    degraded_deps: list[dict[str, Any]] = []
    bad_pods: list[dict[str, Any]] = []
    has_warnings = False

    if not ctx:
        try:
            statuses = await devops_engine_service.get_cluster_statuses()
            ctx = statuses.get("current_context") or None
        except (httpx.HTTPError, ValueError):
            ctx = None

    if ctx:
        try:
            pods = await devops_engine_service.list_pods(ctx, ns)
            workloads = await devops_engine_service.list_workloads(ctx, ns)
            if svc:
                pods = [p for p in pods if svc in str(p.get("name", "")).lower()]
                workloads = [w for w in workloads if svc in str(w.get("name", "")).lower()]

            for w in workloads:
                if str(w.get("status", "")).lower() == "degraded":
                    degraded_deps.append(w)
            for p in pods:
                if (
                    p.get("phase") in ("Failed", "Pending")
                    or int(p.get("ready_containers") or 0) < int(p.get("total_containers") or 0)
                    or p.get("issues")
                ):
                    bad_pods.append(p)

            findings.append(
                f"Context '{ctx}': {len(workloads)} workload(s) ({len(degraded_deps)} degraded), {len(pods)} pod(s) ({len(bad_pods)} unhealthy)."
            )
            step_status = "completed"
        except (httpx.HTTPError, ValueError) as exc:
            has_warnings = True
            findings.append(f"Kubernetes discovery unavailable ({type(exc).__name__}).")
            step_status = "warning"
    else:
        has_warnings = True
        findings.append("No Kubernetes context selected or reachable.")
        step_status = "warning"

    step = WorkflowStepResult(
        step="discover_scope",
        status=step_status,
        summary=findings[0],
        findings=findings,
        duration_ms=round((time.perf_counter() - started) * 1000, 1),
    )
    return {
        "kubernetes_context": ctx,
        "degraded_deployments": degraded_deps,
        "unhealthy_pods": bad_pods,
        "has_warnings": has_warnings,
        "steps": [step],
    }


async def _map_dependencies_node(state: _WorkflowState) -> dict:
    started = time.perf_counter()
    topo = await build_dependency_map(
        kubernetes_context=state.get("kubernetes_context"),
        namespace=state.get("namespace"),
    )
    svc_filter = (state.get("service") or "").strip().lower()
    blast: list[str] = []
    for edge in topo.edges:
        if not svc_filter or svc_filter in edge.source.lower() or svc_filter in edge.target.lower():
            blast.append(f"{edge.source} -[{edge.relation}]-> {edge.target}")

    blast = blast[:15]
    findings = [
        f"Mapped {len(topo.nodes)} node(s) and {len(topo.edges)} dependency edge(s).",
        *blast[:5],
    ]
    step = WorkflowStepResult(
        step="map_dependencies",
        status="warning" if topo.warnings and not topo.nodes else "completed",
        summary=findings[0],
        findings=findings,
        duration_ms=round((time.perf_counter() - started) * 1000, 1),
    )
    return {
        "blast_radius": blast,
        "steps": list(state.get("steps") or []) + [step],
    }


async def _compare_history_node(state: _WorkflowState) -> dict:
    started = time.perf_counter()
    hist = await build_historical_comparison(
        kubernetes_context=state.get("kubernetes_context"),
        namespace=state.get("namespace"),
        service=state.get("service"),
    )
    notes = [
        f"[{d.category} | {d.trend}] {d.title}: baseline='{d.baseline}' vs current='{d.current}'"
        for d in hist.deltas
    ]
    step = WorkflowStepResult(
        step="compare_history",
        status="completed",
        summary=hist.summary,
        findings=notes,
        duration_ms=round((time.perf_counter() - started) * 1000, 1),
    )
    return {
        "historical_notes": notes,
        "steps": list(state.get("steps") or []) + [step],
    }


async def _synthesize_plan_node(state: _WorkflowState) -> dict:
    started = time.perf_counter()
    ctx = state.get("kubernetes_context") or "unspecified"
    proposed_ids: list[str] = []

    if state.get("create_remediation_proposals") and state.get("kubernetes_context"):
        for dep in (state.get("degraded_deployments") or [])[:2]:
            if str(dep.get("kind", "")).lower() != "deployment":
                continue
            dep_name = str(dep.get("name") or "")
            dep_ns = str(dep.get("namespace") or "default")
            if not dep_name:
                continue
            try:
                _, preview, rollback, risk = build_remediation_plan(
                    action_type="rollout_restart_deployment",
                    target_name=dep_name,
                    namespace=dep_ns,
                    kubernetes_context=ctx,
                )
                rec = governance_store.create_remediation(
                    action_type="rollout_restart_deployment",
                    target_name=dep_name,
                    namespace=dep_ns,
                    kubernetes_context=ctx,
                    command_preview=preview,
                    rollback_hint=rollback,
                    risk_level=risk,
                    reason=f"Proposed by workflow for degraded deployment {dep_ns}/{dep_name}: {state.get('goal')}",
                    incident_id=state.get("incident_id"),
                    proposed_by="langgraph-workflow",
                )
                proposed_ids.append(rec.id)
            except ValueError:
                pass

        for pod in (state.get("unhealthy_pods") or [])[:1]:
            pod_name = str(pod.get("name") or "")
            pod_ns = str(pod.get("namespace") or "default")
            if not pod_name:
                continue
            try:
                _, preview, rollback, risk = build_remediation_plan(
                    action_type="capture_pod_diagnostics",
                    target_name=pod_name,
                    namespace=pod_ns,
                    kubernetes_context=ctx,
                )
                rec = governance_store.create_remediation(
                    action_type="capture_pod_diagnostics",
                    target_name=pod_name,
                    namespace=pod_ns,
                    kubernetes_context=ctx,
                    command_preview=preview,
                    rollback_hint=rollback,
                    risk_level=risk,
                    reason=f"Read-only diagnostics for unhealthy pod {pod_ns}/{pod_name}",
                    incident_id=state.get("incident_id"),
                    proposed_by="langgraph-workflow",
                )
                proposed_ids.append(rec.id)
            except ValueError:
                pass

    context_summary = (
        f"Goal: {state.get('goal')}\n"
        f"Cluster Context: {ctx}, Namespace: {state.get('namespace') or 'all'}, Service: {state.get('service') or 'all'}\n"
        f"Step Findings:\n"
        + "\n".join(f"- {s.step}: {s.summary}" for s in (state.get("steps") or []))
        + "\nDependency Blast Radius:\n"
        + ("\n".join(f"- {b}" for b in (state.get("blast_radius") or [])[:8]) or "- None mapped")
        + "\nHistorical Comparison:\n"
        + ("\n".join(f"- {h}" for h in (state.get("historical_notes") or [])) or "- None")
        + f"\nPending Remediation Proposals Created: {len(proposed_ids)}"
    )

    used_llm = False
    synthesis = ""
    try:
        res = await ollama_service.chat(
            [
                ChatMessage(
                    role="user",
                    content=(
                        "Summarize this multi-step infrastructure investigation concisely in 3 sections: "
                        "**Scope & Findings**, **Dependency Blast Radius & History**, and **Human-Approved Next Steps**. "
                        "Cite ONLY the verified facts below:\n\n" + context_summary
                    ),
                )
            ]
        )
        synthesis = str(res.get("message", {}).get("content", "")).strip()
        if synthesis:
            used_llm = True
    except (httpx.HTTPError, ValueError):
        synthesis = ""

    if not synthesis:
        synthesis = (
            "### Structured Investigation Summary (Offline Synthesis)\n\n"
            + context_summary
            + "\n\n*Note: Ollama synthesis was skipped/unreachable; all findings above reflect live collected evidence.*"
        )

    step = WorkflowStepResult(
        step="synthesize_plan",
        status="completed",
        summary=f"Generated synthesis ({'LLM' if used_llm else 'deterministic'}) and {len(proposed_ids)} approval-gated proposal(s).",
        findings=[f"Created remediation proposal ID: {rid}" for rid in proposed_ids],
        duration_ms=round((time.perf_counter() - started) * 1000, 1),
    )
    return {
        "synthesis": synthesis,
        "proposed_remediation_ids": proposed_ids,
        "used_llm": used_llm,
        "steps": list(state.get("steps") or []) + [step],
    }


def _build_workflow_graph():
    builder = StateGraph(_WorkflowState)
    builder.add_node("discover_scope", _discover_scope_node)
    builder.add_node("map_dependencies", _map_dependencies_node)
    builder.add_node("compare_history", _compare_history_node)
    builder.add_node("synthesize_plan", _synthesize_plan_node)

    builder.add_edge(START, "discover_scope")
    builder.add_edge("discover_scope", "map_dependencies")
    builder.add_edge("map_dependencies", "compare_history")
    builder.add_edge("compare_history", "synthesize_plan")
    builder.add_edge("synthesize_plan", END)
    return builder.compile()


_multistep_graph = _build_workflow_graph()


async def run_multistep_investigation(request: WorkflowRunRequest) -> WorkflowRunRecord:
    final_state = await _multistep_graph.ainvoke(
        {
            "goal": request.goal.strip(),
            "kubernetes_context": request.kubernetes_context,
            "namespace": request.namespace,
            "service": request.service,
            "incident_id": request.incident_id,
            "create_remediation_proposals": request.create_remediation_proposals,
        }
    )

    return governance_store.save_workflow_run(
        goal=request.goal.strip(),
        kubernetes_context=final_state.get("kubernetes_context"),
        namespace=request.namespace,
        service=request.service,
        incident_id=request.incident_id,
        status="completed_with_warnings" if final_state.get("has_warnings") else "completed",
        steps=final_state.get("steps") or [],
        blast_radius=final_state.get("blast_radius") or [],
        historical_notes=final_state.get("historical_notes") or [],
        synthesis=final_state.get("synthesis") or "",
        proposed_remediation_ids=final_state.get("proposed_remediation_ids") or [],
        used_llm=bool(final_state.get("used_llm")),
    )
