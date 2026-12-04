import asyncio
from dataclasses import dataclass, field
import hashlib
import re

import httpx

from app.agent.tools import redact_sensitive_text
from app.schemas.incident import IncidentEvidenceItem, IncidentSeverity
from app.services.devops_engine import devops_engine_service

_RS_POD_RE = re.compile(r"^(.+)-[a-f0-9]{6,10}-[a-z0-9]{4,5}$")
_JOB_POD_RE = re.compile(r"^(.+)-[a-z0-9]{5}$")
_STS_POD_RE = re.compile(r"^(.+)-\d+$")

_SEVERITY_RANK: dict[IncidentSeverity, int] = {
    "critical": 0,
    "high": 1,
    "medium": 2,
    "low": 3,
}


def normalize_service_name(raw_name: str | None) -> str:
    """Normalize Kubernetes pod/ReplicaSet/StatefulSet names into a logical service name."""
    name = (raw_name or "").strip().lower()
    if not name:
        return "unknown"

    match = _RS_POD_RE.match(name)
    if match:
        return match.group(1)

    match = _STS_POD_RE.match(name)
    if match and len(match.group(1)) >= 2:
        return match.group(1)

    # Also collapse <deployment>-<rs-hash> without pod suffix when present
    if re.match(r"^.+-[a-f0-9]{8,10}$", name):
        return name.rsplit("-", 1)[0]

    return name


def _higher_severity(a: IncidentSeverity, b: IncidentSeverity) -> IncidentSeverity:
    return a if _SEVERITY_RANK[a] <= _SEVERITY_RANK[b] else b


@dataclass
class DetectedIncidentCandidate:
    fingerprint: str
    group_key: str
    title: str
    summary: str
    severity: IncidentSeverity
    service: str
    namespace: str
    kubernetes_context: str | None
    source_types: list[str] = field(default_factory=list)
    evidence: list[IncidentEvidenceItem] = field(default_factory=list)
    hypotheses: list[dict] = field(default_factory=list)


def _build_starter_hypotheses(
    service: str,
    namespace: str,
    evidence: list[IncidentEvidenceItem],
) -> list[dict]:
    """Generate evidence-grounded starter hypotheses strictly from observed signals."""
    combined_text = "\n".join(
        f"{item.title} {item.detail}" for item in evidence
    ).lower()
    hypotheses: list[dict] = []

    if "oomkilled" in combined_text or "exit_code=137" in combined_text or "exit code 137" in combined_text:
        supporting = [
            f"[{item.source}] {item.title}: {item.detail}"
            for item in evidence
            if any(k in (item.title + item.detail).lower() for k in ("oom", "137", "memory"))
        ][:4]
        hypotheses.append(
            {
                "title": f"Memory exhaustion (OOMKilled) in {namespace}/{service}",
                "confidence": "high",
                "reasoning": (
                    "Container termination telemetry explicitly reports OOMKilled / exit code 137, "
                    "meaning the kernel cgroup killer terminated the container when memory usage "
                    "reached its configured memory limit."
                ),
                "supporting_evidence": supporting or [f"[{e.source}] {e.title}" for e in evidence[:3]],
                "recommended_checks": [
                    f"kubectl describe pod -n {namespace} -l app={service}",
                    f"kubectl top pod -n {namespace}",
                    f"kubectl logs -n {namespace} --previous <pod-name>",
                ],
            }
        )

    if any(k in combined_text for k in ("imagepullbackoff", "errimagepull", "pull image")):
        supporting = [
            f"[{item.source}] {item.title}: {item.detail}"
            for item in evidence
            if any(k in (item.title + item.detail).lower() for k in ("imagepull", "errimagepull", "image"))
        ][:4]
        hypotheses.append(
            {
                "title": f"Container image pull or registry auth failure for {namespace}/{service}",
                "confidence": "high",
                "reasoning": (
                    "Pod status or events indicate ImagePullBackOff/ErrImagePull. Verify the "
                    "image tag/digest exists and imagePullSecrets permit cluster access."
                ),
                "supporting_evidence": supporting or [f"[{e.source}] {e.title}" for e in evidence[:3]],
                "recommended_checks": [
                    f"kubectl describe pod -n {namespace} -l app={service}",
                    f"kubectl get events -n {namespace} --sort-by=.lastTimestamp",
                ],
            }
        )

    if "crashloopbackoff" in combined_text and not any(
        "OOMKilled" in h["title"] for h in hypotheses
    ):
        supporting = [
            f"[{item.source}] {item.title}: {item.detail}"
            for item in evidence
            if any(k in (item.title + item.detail).lower() for k in ("crashloop", "restart", "exit", "error"))
        ][:4]
        hypotheses.append(
            {
                "title": f"Repeated container startup crash loop in {namespace}/{service}",
                "confidence": "medium",
                "reasoning": (
                    "Containers are repeatedly exiting and entering CrashLoopBackOff. "
                    "Inspect previous terminated container logs, runtime config/env dependencies, and failing liveness/startup probes."
                ),
                "supporting_evidence": supporting or [f"[{e.source}] {e.title}" for e in evidence[:3]],
                "recommended_checks": [
                    f"kubectl logs -n {namespace} --previous <pod-name>",
                    f"kubectl describe pod -n {namespace} <pod-name>",
                ],
            }
        )

    if any(k in combined_text for k in ("failedscheduling", "unschedulable", "pending")):
        supporting = [
            f"[{item.source}] {item.title}: {item.detail}"
            for item in evidence
            if any(k in (item.title + item.detail).lower() for k in ("schedul", "pending", "cpu", "memory", "node"))
        ][:4]
        hypotheses.append(
            {
                "title": f"Pod scheduling constraint or resource pressure in {namespace}/{service}",
                "confidence": "medium",
                "reasoning": (
                    "Scheduling conditions or pending pods indicate insufficient node capacity, "
                    "taints/tolerations, or PVC binding delays."
                ),
                "supporting_evidence": supporting or [f"[{e.source}] {e.title}" for e in evidence[:3]],
                "recommended_checks": [
                    f"kubectl describe pods -n {namespace} --field-selector=status.phase=Pending",
                    "kubectl describe nodes",
                ],
            }
        )

    has_obs_errors = any(item.source == "observability" for item in evidence)
    has_cicd_fail = any(item.source == "cicd" for item in evidence)
    if has_obs_errors and not hypotheses:
        supporting = [
            f"[{item.source}] {item.title}: {item.detail}"
            for item in evidence
            if item.source in ("observability", "kubernetes")
        ][:4]
        hypotheses.append(
            {
                "title": f"Service error rate, alert, or trace anomaly on {namespace}/{service}",
                "confidence": "medium",
                "reasoning": (
                    "Prometheus alerts, Loki error logs, or OpenTelemetry error traces detected "
                    "runtime errors on this service."
                ),
                "supporting_evidence": supporting,
                "recommended_checks": [
                    f"kubectl get pods,events -n {namespace}",
                    f"kubectl logs -n {namespace} -l app={service} --tail=100",
                ],
            }
        )

    if has_cicd_fail:
        supporting = [
            f"[{item.source}] {item.title}: {item.detail}"
            for item in evidence
            if item.source in ("cicd", "kubernetes")
        ][:4]
        hypotheses.append(
            {
                "title": f"Recent CI/CD pipeline failure correlated with {namespace}/{service}",
                "confidence": "medium" if not has_obs_errors else "high",
                "reasoning": (
                    "Recent CI/CD pipeline or job failures overlap with this service, suggesting "
                    "a broken build artifact, test regression, or deployment rollout issue."
                ),
                "supporting_evidence": supporting,
                "recommended_checks": [
                    f"kubectl rollout status deployment/{service} -n {namespace}",
                    f"kubectl rollout history deployment/{service} -n {namespace}",
                ],
            }
        )

    if not hypotheses and evidence:
        hypotheses.append(
            {
                "title": f"Workload health degradation on {namespace}/{service}",
                "confidence": "low",
                "reasoning": (
                    "Observed cluster or telemetry signals show degraded readiness/health; "
                    "run AI root-cause hypothesis generation or inspect pod logs for deeper isolation."
                ),
                "supporting_evidence": [
                    f"[{item.source}] {item.title}: {item.detail}"
                    for item in evidence[:4]
                ],
                "recommended_checks": [
                    f"kubectl get all -n {namespace}",
                    f"kubectl get events -n {namespace} --sort-by=.lastTimestamp",
                ],
            }
        )

    return hypotheses


async def collect_and_group_incidents(
    *,
    kubernetes_context: str | None = None,
    namespace: str | None = None,
    cicd_provider: str | None = None,
    cicd_project: str | None = None,
) -> tuple[str | None, list[DetectedIncidentCandidate], list[str]]:
    """Collect live failures from Kubernetes, Observability, and CI/CD, and group related signals."""
    warnings: list[str] = []
    buckets: dict[str, dict] = {}

    def ensure_bucket(ns: str, service: str, k8s_ctx: str | None) -> dict:
        ns_clean = (ns or "default").strip() or "default"
        svc_clean = normalize_service_name(service)
        group_key = f"{ns_clean}/{svc_clean}"
        if group_key not in buckets:
            buckets[group_key] = {
                "group_key": group_key,
                "service": svc_clean,
                "namespace": ns_clean,
                "kubernetes_context": k8s_ctx,
                "severity": "medium",
                "source_types": set(),
                "evidence": [],
                "signals_seen": set(),
            }
        return buckets[group_key]

    def add_evidence(
        bucket: dict,
        *,
        source: str,
        title: str,
        detail: str,
        severity: IncidentSeverity,
        timestamp: str | None = None,
    ) -> None:
        safe_title = redact_sensitive_text(title).strip()
        safe_detail = redact_sensitive_text(detail).strip()
        dedup_key = f"{source}|{safe_title}|{safe_detail[:120]}"
        if dedup_key in bucket["signals_seen"]:
            return
        bucket["signals_seen"].add(dedup_key)
        bucket["source_types"].add(source)
        bucket["severity"] = _higher_severity(bucket["severity"], severity)
        bucket["evidence"].append(
            IncidentEvidenceItem(
                source=source,
                title=safe_title,
                detail=safe_detail,
                severity=severity,
                timestamp=timestamp,
            )
        )

    # Resolve Kubernetes context if omitted.
    k8s_ctx = (kubernetes_context or "").strip() or None
    if not k8s_ctx:
        try:
            statuses = await devops_engine_service.get_cluster_statuses()
            k8s_ctx = statuses.get("current_context") or None
        except (httpx.HTTPError, ValueError) as exc:
            warnings.append(f"Cluster discovery unavailable ({type(exc).__name__}).")

    # 1. Kubernetes Pods, Workloads, Events
    if k8s_ctx:
        pods_res, workloads_res, events_res = await asyncio.gather(
            devops_engine_service.list_pods(k8s_ctx, namespace),
            devops_engine_service.list_workloads(k8s_ctx, namespace),
            devops_engine_service.list_events(k8s_ctx, namespace),
            return_exceptions=True,
        )

        unhealthy_pods: list[dict] = []
        if isinstance(pods_res, list):
            for pod in pods_res:
                phase = str(pod.get("phase") or "")
                ready = int(pod.get("ready_containers") or 0)
                total = int(pod.get("total_containers") or 0)
                restarts = int(pod.get("restarts") or 0)
                issues = list(pod.get("issues") or [])
                reason = str(pod.get("reason") or "")
                is_unhealthy = (
                    phase in ("Failed", "Pending", "Unknown")
                    or (phase == "Running" and ready < total)
                    or restarts >= 3
                    or len(issues) > 0
                )
                if not is_unhealthy:
                    continue

                unhealthy_pods.append(pod)
                pod_ns = str(pod.get("namespace") or "default")
                pod_name = str(pod.get("name") or "unknown")
                bucket = ensure_bucket(pod_ns, pod_name, k8s_ctx)

                sev: IncidentSeverity = "medium"
                reason_lower = f"{reason} {' '.join(issues)}".lower()
                if (
                    "oomkilled" in reason_lower
                    or ("crashloopbackoff" in reason_lower and restarts >= 3)
                    or phase == "Failed"
                ):
                    sev = "critical"
                elif (
                    "imagepull" in reason_lower
                    or phase == "Pending"
                    or restarts >= 3
                    or ready < total
                ):
                    sev = "high"

                detail_parts = [
                    f"phase={phase}",
                    f"ready={ready}/{total}",
                    f"restarts={restarts}",
                ]
                if reason:
                    detail_parts.append(f"reason={reason}")
                if issues:
                    detail_parts.append("issues=" + "; ".join(issues))
                add_evidence(
                    bucket,
                    source="kubernetes",
                    title=f"Unhealthy Pod {pod_name}",
                    detail=", ".join(detail_parts),
                    severity=sev,
                )
        elif isinstance(pods_res, Exception):
            warnings.append(f"Kubernetes pods lookup skipped ({type(pods_res).__name__}).")

        # Deep pod inspection for up to 4 most severe unhealthy pods
        for pod in unhealthy_pods[:4]:
            pod_ns = str(pod.get("namespace") or "default")
            pod_name = str(pod.get("name") or "")
            if not pod_name:
                continue
            try:
                detail = await devops_engine_service.get_pod_detail(
                    k8s_ctx, pod_ns, pod_name
                )
                bucket = ensure_bucket(pod_ns, pod_name, k8s_ctx)
                for c in detail.get("containers") or []:
                    term_reason = c.get("last_termination_reason") or c.get("state_reason")
                    exit_code = c.get("exit_code")
                    if term_reason or exit_code not in (None, 0):
                        sev: IncidentSeverity = (
                            "critical"
                            if str(term_reason).lower() == "oomkilled" or exit_code == 137
                            else "high"
                        )
                        add_evidence(
                            bucket,
                            source="kubernetes",
                            title=f"Container '{c.get('name')}' state on {pod_name}",
                            detail=(
                                f"state={c.get('state')}, reason={term_reason or '--'}, "
                                f"exit_code={exit_code}, restarts={c.get('restart_count', 0)}"
                            ),
                            severity=sev,
                        )
            except (httpx.HTTPError, ValueError):
                pass

        if isinstance(workloads_res, list):
            for wl in workloads_res:
                if str(wl.get("status", "")).lower() != "degraded":
                    continue
                wl_ns = str(wl.get("namespace") or "default")
                wl_name = str(wl.get("name") or "unknown")
                wl_kind = str(wl.get("kind") or "Workload")
                bucket = ensure_bucket(wl_ns, wl_name, k8s_ctx)
                ready_r = int(wl.get("ready_replicas") or 0)
                desired_r = int(wl.get("desired_replicas") or 0)
                sev: IncidentSeverity = (
                    "critical" if desired_r > 0 and ready_r == 0 else "high"
                )
                issues_txt = "; ".join(wl.get("issues") or []) or "Degraded replica availability"
                add_evidence(
                    bucket,
                    source="kubernetes",
                    title=f"Degraded {wl_kind} {wl_name}",
                    detail=f"ready={ready_r}/{desired_r}; {issues_txt}",
                    severity=sev,
                )

        if isinstance(events_res, list):
            for ev in events_res:
                if str(ev.get("type", "")).lower() != "warning":
                    continue
                ev_ns = str(ev.get("namespace") or "default")
                ev_obj = str(ev.get("object_name") or "cluster")
                norm_svc = normalize_service_name(ev_obj)
                group_key = f"{ev_ns}/{norm_svc}"
                # Attach warning events to existing failing service groups or high-count events
                count = int(ev.get("count") or 1)
                if group_key not in buckets and count < 2:
                    continue
                bucket = ensure_bucket(ev_ns, ev_obj, k8s_ctx)
                add_evidence(
                    bucket,
                    source="kubernetes",
                    title=f"K8s Warning Event: {ev.get('reason')}",
                    detail=f"{ev.get('object_kind')}/{ev_obj} ({count}x): {ev.get('message')}",
                    severity="high" if count >= 3 else "medium",
                    timestamp=ev.get("last_seen") or ev.get("first_seen"),
                )

    # 2. Observability Overview (Prometheus alerts, Loki error logs, OTel error traces)
    try:
        overview = await devops_engine_service.get_observability_overview(
            context=k8s_ctx,
            namespace=namespace,
            window_minutes=60,
        )
        for alert in overview.get("alerts") or []:
            if str(alert.get("state", "")).lower() not in ("firing", "pending"):
                continue
            al_ns = str(alert.get("namespace") or namespace or "default")
            al_svc = str(alert.get("service") or alert.get("name") or "unknown")
            bucket = ensure_bucket(al_ns, al_svc, k8s_ctx)
            al_sev = str(alert.get("severity") or "warning").lower()
            mapped_sev: IncidentSeverity = (
                "critical"
                if al_sev in ("critical", "page") and str(alert.get("state")).lower() == "firing"
                else "high"
            )
            add_evidence(
                bucket,
                source="observability",
                title=f"Prometheus Alert {alert.get('name')} [{alert.get('state')}]",
                detail=alert.get("summary") or alert.get("description") or f"severity={al_sev}",
                severity=mapped_sev,
                timestamp=alert.get("active_at"),
            )

        for entry in (overview.get("recent_error_logs") or [])[:20]:
            lvl = str(entry.get("level") or "").lower()
            if lvl not in ("error", "fatal", "critical"):
                continue
            l_ns = str(entry.get("namespace") or namespace or "default")
            l_svc = str(entry.get("service") or entry.get("pod") or "unknown")
            if l_svc == "unknown":
                continue
            bucket = ensure_bucket(l_ns, l_svc, k8s_ctx)
            add_evidence(
                bucket,
                source="observability",
                title=f"Loki {lvl.upper()} log ({entry.get('pod') or l_svc})",
                detail=str(entry.get("line") or "")[:240],
                severity="high" if lvl == "fatal" else "medium",
                timestamp=entry.get("timestamp"),
            )

        for tr in overview.get("recent_traces") or []:
            if not tr.get("has_error"):
                continue
            tr_svc = str(tr.get("root_service") or "unknown")
            if tr_svc == "unknown":
                continue
            bucket = ensure_bucket(namespace or "default", tr_svc, k8s_ctx)
            add_evidence(
                bucket,
                source="observability",
                title=f"OTel Error Trace {str(tr.get('trace_id', ''))[:12]}",
                detail=(
                    f"operation={tr.get('root_operation')}, "
                    f"duration={float(tr.get('duration_ms') or 0):.1f}ms"
                ),
                severity="high",
                timestamp=tr.get("start_time"),
            )
    except (httpx.HTTPError, ValueError) as exc:
        warnings.append(f"Observability correlation skipped ({type(exc).__name__}).")

    # 3. CI/CD Insights (if requested or default configured)
    target_project = (cicd_project or "").strip() or None
    effective_provider = (cicd_provider or "").strip() or None
    if not target_project:
        try:
            cfg = await devops_engine_service.get_cicd_config()
            if cfg.get("gitlab_default_project"):
                target_project = cfg["gitlab_default_project"]
                effective_provider = effective_provider or "gitlab"
            elif cfg.get("github_default_repo"):
                target_project = cfg["github_default_repo"]
                effective_provider = effective_provider or "github"
        except (httpx.HTTPError, ValueError):
            target_project = None

    if target_project:
        try:
            insights = await devops_engine_service.get_cicd_insights(
                provider=effective_provider,
                project=target_project,
                limit=5,
            )
            recent = insights.get("recent_pipelines") or []
            failed_pipelines = [
                pl for pl in recent if str(pl.get("status", "")).lower() in ("failed", "failure")
            ]
            if failed_pipelines:
                proj_slug = target_project.split("/")[-1].lower()
                # Attach to matching service bucket if one exists, otherwise create CI/CD group.
                matched_bucket = None
                for b in buckets.values():
                    if proj_slug in b["service"] or b["service"] in proj_slug:
                        matched_bucket = b
                        break
                if matched_bucket is None:
                    matched_bucket = ensure_bucket("cicd", proj_slug, k8s_ctx)

                top_pl = failed_pipelines[0]
                add_evidence(
                    matched_bucket,
                    source="cicd",
                    title=f"Failed CI/CD Pipeline #{top_pl.get('id')} ({target_project})",
                    detail=(
                        f"ref={top_pl.get('ref')}, sha={str(top_pl.get('sha', ''))[:10]}, "
                        f"failed_runs={insights.get('failed_pipelines', len(failed_pipelines))}/{insights.get('total_pipelines', len(recent))}"
                    ),
                    severity="high",
                    timestamp=top_pl.get("updated_at") or top_pl.get("created_at"),
                )
        except (httpx.HTTPError, ValueError) as exc:
            warnings.append(f"CI/CD failure lookup skipped ({type(exc).__name__}).")

    candidates: list[DetectedIncidentCandidate] = []
    for bucket in buckets.values():
        evidence: list[IncidentEvidenceItem] = bucket["evidence"]
        if not evidence:
            continue

        svc = bucket["service"]
        ns = bucket["namespace"]
        group_key = bucket["group_key"]
        fp_seed = f"{k8s_ctx or 'global'}|{group_key}"
        fingerprint = hashlib.sha256(fp_seed.encode("utf-8")).hexdigest()[:16]

        primary_title = evidence[0].title
        if len(evidence) > 1:
            title = f"{ns}/{svc}: {primary_title} (+{len(evidence) - 1} correlated)"
        else:
            title = f"{ns}/{svc}: {primary_title}"

        sources_sorted = sorted(bucket["source_types"])
        summary = (
            f"Grouped {len(evidence)} signal(s) across {', '.join(sources_sorted)} "
            f"affecting '{svc}' in namespace '{ns}'."
        )

        candidates.append(
            DetectedIncidentCandidate(
                fingerprint=fingerprint,
                group_key=group_key,
                title=title[:200],
                summary=summary,
                severity=bucket["severity"],
                service=svc,
                namespace=ns,
                kubernetes_context=bucket["kubernetes_context"],
                source_types=sources_sorted,
                evidence=evidence[:20],
                hypotheses=_build_starter_hypotheses(svc, ns, evidence),
            )
        )

    candidates.sort(key=lambda c: (_SEVERITY_RANK[c.severity], c.group_key))
    return k8s_ctx, candidates, warnings
