import asyncio
import re

import httpx

from app.agent.state import SourceReference
from app.core.config import settings
from app.services.devops_engine import devops_engine_service

_MAX_TROUBLESHOOT_PODS = 3
_MAX_LOG_CHARS = 2500
_LOG_TAIL_LINES = 40

_IMAGE_PULL_REASONS = {
    "ImagePullBackOff",
    "ErrImagePull",
    "InvalidImageName",
    "CreateContainerConfigError",
}

_SENSITIVE_PATTERNS = (
    re.compile(r"(?i)(authorization\s*:\s*bearer\s+)[^\s\"']+"),
    re.compile(r"(?i)((?:api[_-]?key|token|secret|password|passwd|pwd)\s*[=:]\s*)[^\s,;\"']+"),
    re.compile(r"-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z ]*PRIVATE KEY-----"),
)


def is_pod_unhealthy(pod: dict) -> bool:
    phase = pod.get("phase", "")
    if phase == "Succeeded":
        return False
    if phase != "Running":
        return True
    if pod.get("ready_containers", 0) < pod.get("total_containers", 0):
        return True
    return bool(pod.get("issues"))


def redact_sensitive_text(text: str) -> str:
    """Redact common credential/token patterns before sending logs to the LLM."""
    sanitized = text
    for pattern in _SENSITIVE_PATTERNS:
        if pattern.groups:
            sanitized = pattern.sub(r"\1[REDACTED]", sanitized)
        else:
            sanitized = pattern.sub("[REDACTED PRIVATE KEY]", sanitized)
    return sanitized


def _truncate_logs(text: str, limit: int = _MAX_LOG_CHARS) -> str:
    cleaned = redact_sensitive_text(text).strip()
    if len(cleaned) <= limit:
        return cleaned
    return "...[earlier log lines truncated]\n" + cleaned[-limit:]


def _format_pod_line(pod: dict) -> str:
    ns = pod.get("namespace", "default")
    name = pod.get("name", "unknown")
    phase = pod.get("phase", "Unknown")
    ready = pod.get("ready_containers", 0)
    total = pod.get("total_containers", 0)
    restarts = pod.get("restarts", 0)
    issues = pod.get("issues") or []
    reason = pod.get("reason") or ""

    details = f"{ns}/{name} [phase={phase}, ready={ready}/{total}, restarts={restarts}]"
    if issues:
        details += f" issues={'; '.join(issues)}"
    elif reason:
        details += f" reason={reason}"
    return details


def _format_event_line(event: dict) -> str:
    ev_type = event.get("type", "Normal")
    ns = event.get("namespace", "default")
    kind = event.get("object_kind", "")
    obj = event.get("object_name", "")
    reason = event.get("reason", "")
    count = event.get("count", 1)
    message = event.get("message", "")
    return f"[{ev_type}] {ns}/{kind}/{obj} {reason} (x{count}): {message}"


def _pod_severity_key(pod: dict) -> tuple[int, int, str]:
    issues_text = " ".join(pod.get("issues") or []).lower()
    urgent = 0
    if any(
        term in issues_text
        for term in ("crashloopbackoff", "oomkilled", "imagepullbackoff", "errimagepull")
    ):
        urgent = 2
    elif pod.get("phase") == "Failed":
        urgent = 2
    elif is_pod_unhealthy(pod):
        urgent = 1
    return (urgent, int(pod.get("restarts", 0)), pod.get("name", ""))


def _select_target_pods(
    pods: list[dict],
    *,
    pod_name: str | None,
    namespace: str | None,
    query: str,
    deep_troubleshoot: bool,
) -> list[dict]:
    selected: list[dict] = []
    seen: set[tuple[str, str]] = set()

    def add_pod(p: dict):
        key = (p.get("namespace", ""), p.get("name", ""))
        if key not in seen:
            seen.add(key)
            selected.append(p)

    if pod_name:
        for p in pods:
            if p.get("name") == pod_name and (
                not namespace or p.get("namespace") == namespace
            ):
                add_pod(p)

    lowered_query = query.lower()
    if lowered_query:
        for p in pods:
            name = p.get("name", "")
            if name and name.lower() in lowered_query:
                add_pod(p)

    if deep_troubleshoot and len(selected) < _MAX_TROUBLESHOOT_PODS:
        unhealthy = sorted(
            (p for p in pods if is_pod_unhealthy(p)),
            key=_pod_severity_key,
            reverse=True,
        )
        for p in unhealthy:
            add_pod(p)
            if len(selected) >= _MAX_TROUBLESHOOT_PODS:
                break

    return selected[:_MAX_TROUBLESHOOT_PODS]


def _select_containers_to_inspect(detail: dict) -> list[dict]:
    all_containers = list(detail.get("containers") or []) + list(
        detail.get("init_containers") or []
    )
    if not all_containers:
        return []

    failing = [
        c
        for c in all_containers
        if not c.get("ready", False)
        or c.get("state") != "running"
        or int(c.get("restart_count", 0)) > 0
        or bool(c.get("last_termination_reason"))
    ]
    if failing:
        return failing[:2]
    return all_containers[:1]


def _correlate_pod_signals(detail: dict) -> list[str]:
    correlations: list[str] = []
    containers = list(detail.get("containers") or []) + list(
        detail.get("init_containers") or []
    )
    events = detail.get("events") or []
    warning_reasons = {
        e.get("reason", ""): e.get("message", "")
        for e in events
        if str(e.get("type", "")).lower() == "warning"
    }

    for c in containers:
        cname = c.get("name", "unknown")
        state = c.get("state", "unknown")
        state_reason = c.get("state_reason", "")
        restarts = int(c.get("restart_count", 0))
        last_reason = c.get("last_termination_reason", "")
        last_exit = c.get("last_termination_exit_code")
        exit_code = c.get("exit_code")

        if last_reason == "OOMKilled" or last_exit == 137 or exit_code == 137:
            mem_limit = c.get("memory_limit") or "unset"
            correlations.append(
                f"Container '{cname}' shows OOMKilled / exit code 137 "
                f"(memory_limit={mem_limit}, restarts={restarts})."
            )
        elif state_reason == "CrashLoopBackOff":
            correlations.append(
                f"Container '{cname}' is in CrashLoopBackOff with {restarts} restarts"
                + (
                    f" (last termination: {last_reason}, exit_code={last_exit})."
                    if last_reason or last_exit is not None
                    else "."
                )
            )
        elif state == "terminated" and exit_code not in (None, 0):
            correlations.append(
                f"Container '{cname}' terminated with non-zero exit_code={exit_code} "
                f"(reason={state_reason or 'unknown'})."
            )
        elif state_reason in _IMAGE_PULL_REASONS:
            correlations.append(
                f"Container '{cname}' cannot start due to {state_reason}: "
                f"{c.get('state_message') or 'image pull/config error'}."
            )

    for cond in detail.get("conditions") or []:
        if cond.get("status") != "True":
            correlations.append(
                f"Pod condition {cond.get('type')}={cond.get('status')} "
                f"(reason={cond.get('reason') or 'none'}: {cond.get('message') or ''})."
            )

    if "Unhealthy" in warning_reasons:
        correlations.append(
            f"Probe failure event observed: {warning_reasons['Unhealthy']}"
        )
    if "FailedScheduling" in warning_reasons:
        correlations.append(
            f"Scheduling failure event observed: {warning_reasons['FailedScheduling']}"
        )
    if "BackOff" in warning_reasons and not any(
        "CrashLoopBackOff" in item for item in correlations
    ):
        correlations.append(
            f"BackOff event observed: {warning_reasons['BackOff']}"
        )

    return correlations


async def _fetch_container_logs_safe(
    context: str,
    namespace: str,
    pod_name: str,
    container: dict,
) -> tuple[str | None, str | None]:
    """Fetch previous/current logs when applicable without failing the workflow."""
    cname = container.get("name", "")
    if not cname:
        return None, None

    state_reason = container.get("state_reason", "")
    restarts = int(container.get("restart_count", 0))
    if state_reason in _IMAGE_PULL_REASONS and restarts == 0:
        return (
            f"Container '{cname}' is in {state_reason} with 0 restarts; no container logs exist yet.",
            None,
        )

    log_snippets: list[str] = []
    source_detail: str | None = None

    if restarts > 0 or state_reason == "CrashLoopBackOff":
        try:
            prev_res = await devops_engine_service.get_pod_logs(
                context,
                namespace,
                pod_name,
                container=cname,
                tail_lines=_LOG_TAIL_LINES,
                previous=True,
                timestamps=True,
            )
            prev_text = prev_res.get("logs", "")
            if prev_text:
                log_snippets.append(
                    f"Previous terminated logs ({cname}, last {prev_res.get('line_count', 0)} lines):\n"
                    + _truncate_logs(prev_text)
                )
                source_detail = f"previous ({prev_res.get('line_count', 0)} lines)"
        except (httpx.HTTPError, ValueError):
            pass

    try:
        curr_res = await devops_engine_service.get_pod_logs(
            context,
            namespace,
            pod_name,
            container=cname,
            tail_lines=_LOG_TAIL_LINES,
            previous=False,
            timestamps=True,
        )
        curr_text = curr_res.get("logs", "")
        if curr_text:
            log_snippets.append(
                f"Current logs ({cname}, last {curr_res.get('line_count', 0)} lines):\n"
                + _truncate_logs(curr_text)
            )
            curr_detail = f"current ({curr_res.get('line_count', 0)} lines)"
            source_detail = (
                f"{source_detail}, {curr_detail}" if source_detail else curr_detail
            )
    except (httpx.HTTPError, ValueError):
        pass

    if not log_snippets:
        return (
            f"No log output was available for container '{cname}'.",
            source_detail,
        )

    return "\n\n".join(log_snippets), source_detail


async def _investigate_single_pod(
    context: str,
    pod: dict,
    *,
    fetch_logs: bool,
) -> tuple[list[str], list[SourceReference], list[str]]:
    pod_ns = pod.get("namespace") or "default"
    pod_name = pod.get("name") or ""
    if not pod_name:
        return [], [], []

    notes: list[str] = []
    sources: list[SourceReference] = []
    steps: list[str] = []

    try:
        detail = await devops_engine_service.get_pod_detail(
            context, pod_ns, pod_name
        )
    except (httpx.HTTPError, ValueError) as exc:
        notes.append(
            f"Could not retrieve pod detail for {pod_ns}/{pod_name} ({type(exc).__name__})."
        )
        return notes, sources, steps

    steps.append(f"Inspected pod detail and scoped events for {pod_ns}/{pod_name}")
    sources.append(
        {
            "kind": "kubernetes_pod_detail",
            "title": f"Pod: {pod_ns}/{pod_name}",
            "detail": detail.get("phase", ""),
        }
    )

    container_lines: list[str] = []
    for c in list(detail.get("containers") or []) + list(
        detail.get("init_containers") or []
    ):
        line = (
            f"{c.get('name')} [state={c.get('state')}, ready={c.get('ready')}, "
            f"restarts={c.get('restart_count', 0)}"
        )
        if c.get("state_reason"):
            line += f", reason={c['state_reason']}"
        if c.get("exit_code") is not None:
            line += f", exit_code={c['exit_code']}"
        if c.get("last_termination_reason"):
            line += f", last_termination={c['last_termination_reason']}"
            if c.get("last_termination_exit_code") is not None:
                line += f"(exit={c['last_termination_exit_code']})"
        if c.get("memory_request") or c.get("memory_limit"):
            line += (
                f", mem={c.get('memory_request') or '--'}/{c.get('memory_limit') or '--'}"
            )
        line += "]"
        if c.get("state_message"):
            line += f" msg={c['state_message']}"
        container_lines.append(line)

    notes.append(
        f"Pod detail for {pod_ns}/{pod_name}: phase={detail.get('phase')}, "
        f"node={detail.get('node_name') or 'unscheduled'}, "
        f"ready={detail.get('ready_containers', 0)}/{detail.get('total_containers', 0)}, "
        f"restarts={detail.get('restarts', 0)}\n  Containers:\n    - "
        + "\n    - ".join(container_lines)
    )

    correlations = _correlate_pod_signals(detail)
    if correlations:
        notes.append(
            f"Correlated signals for {pod_ns}/{pod_name}:\n  - "
            + "\n  - ".join(correlations)
        )

    pod_events = detail.get("events") or []
    if pod_events:
        event_lines = [_format_event_line(e) for e in pod_events[:10]]
        notes.append(
            f"Pod events for {pod_ns}/{pod_name} ({len(pod_events)} total, showing {len(event_lines)}):\n  - "
            + "\n  - ".join(event_lines)
        )

    if fetch_logs:
        target_containers = _select_containers_to_inspect(detail)
        for container in target_containers:
            log_note, log_detail = await _fetch_container_logs_safe(
                context, pod_ns, pod_name, container
            )
            cname = container.get("name", "container")
            if log_note:
                notes.append(f"Logs for {pod_ns}/{pod_name} ({cname}):\n{log_note}")
            if log_detail:
                steps.append(
                    f"Retrieved {log_detail} from container '{cname}' in {pod_ns}/{pod_name}"
                )
                sources.append(
                    {
                        "kind": "kubernetes_pod_logs",
                        "title": f"Logs: {pod_ns}/{pod_name}/{cname}",
                        "detail": log_detail,
                    }
                )

    return notes, sources, steps


async def gather_kubernetes_evidence(
    *,
    kubernetes_context: str | None = None,
    namespace: str | None = None,
    pod_name: str | None = None,
    query: str = "",
    deep_troubleshoot: bool = False,
) -> tuple[list[str], list[SourceReference], list[str]]:
    """Collect read-only Kubernetes evidence and pod diagnostics from the Go DevOps Engine."""
    evidence_notes: list[str] = []
    sources: list[SourceReference] = []
    investigation_steps: list[str] = []

    try:
        statuses_payload = await devops_engine_service.get_cluster_statuses()
    except (httpx.ConnectError, httpx.TimeoutException, httpx.HTTPStatusError, ValueError) as exc:
        evidence_notes.append(
            f"Go DevOps Engine ({settings.devops_engine_url}) could not be reached "
            f"({type(exc).__name__}). Live cluster data is unavailable; do not fabricate cluster state."
        )
        return evidence_notes, sources, investigation_steps

    clusters = statuses_payload.get("clusters") or []
    target_context = (kubernetes_context or "").strip() or (
        statuses_payload.get("current_context") or ""
    )

    if not target_context and clusters:
        connected = next((c for c in clusters if c.get("connected")), clusters[0])
        target_context = connected.get("context", "")

    if not target_context:
        evidence_notes.append(
            "Go DevOps Engine is reachable, but no Kubernetes contexts were discovered."
        )
        return evidence_notes, sources, investigation_steps

    investigation_steps.append(f"Identified target Kubernetes context '{target_context}'")

    cluster_summary = next(
        (c for c in clusters if c.get("context") == target_context), None
    )

    if cluster_summary:
        evidence_notes.append(
            f"Cluster '{target_context}': status={cluster_summary.get('status', 'unknown')}, "
            f"connected={cluster_summary.get('connected', False)}, "
            f"k8s_version={cluster_summary.get('kubernetes_version', 'unknown')}, "
            f"nodes={cluster_summary.get('ready_nodes', 0)}/{cluster_summary.get('node_count', 0)}, "
            f"pods={cluster_summary.get('running_pods', 0)}/{cluster_summary.get('pod_count', 0)} running, "
            f"unhealthy_pods={cluster_summary.get('unhealthy_pods', 0)}, "
            f"restarts={cluster_summary.get('restart_count', 0)}."
        )
        sources.append(
            {
                "kind": "kubernetes_cluster",
                "title": f"Cluster: {target_context}",
                "detail": (
                    f"{cluster_summary.get('status', 'unknown')} · "
                    f"{cluster_summary.get('ready_nodes', 0)}/{cluster_summary.get('node_count', 0)} nodes"
                ),
            }
        )
        if not cluster_summary.get("connected", False):
            err_msg = cluster_summary.get("error") or "Cluster is unreachable"
            evidence_notes.append(f"Cluster connection error: {err_msg}")
            return evidence_notes, sources, investigation_steps
    else:
        evidence_notes.append(f"Target Kubernetes context: '{target_context}'.")

    nodes_res, pods_res, events_res = await asyncio.gather(
        devops_engine_service.list_nodes(target_context),
        devops_engine_service.list_pods(target_context, namespace=namespace),
        devops_engine_service.list_events(target_context, namespace=namespace),
        return_exceptions=True,
    )

    if isinstance(nodes_res, list):
        node_summaries = [
            f"{n.get('name')} ({n.get('status')}, roles={','.join(n.get('roles') or ['worker'])}, {n.get('version', '')})"
            for n in nodes_res[:10]
        ]
        if node_summaries:
            evidence_notes.append("Nodes: " + "; ".join(node_summaries))
        investigation_steps.append(f"Inspected {len(nodes_res)} cluster node(s)")
    elif isinstance(nodes_res, Exception):
        evidence_notes.append(f"Node inspection error: {type(nodes_res).__name__}")

    target_pods: list[dict] = []
    if isinstance(pods_res, list):
        unhealthy = [p for p in pods_res if is_pod_unhealthy(p)]
        healthy_count = len(pods_res) - len(unhealthy)

        investigation_steps.append(
            f"Listed {len(pods_res)} pod(s) ({len(unhealthy)} unhealthy)"
            + (f" in namespace '{namespace}'" if namespace else "")
        )
        sources.append(
            {
                "kind": "kubernetes_pods",
                "title": f"Pods ({len(pods_res)})",
                "detail": (
                    f"{len(unhealthy)} unhealthy"
                    + (f" in {namespace}" if namespace else "")
                ),
            }
        )

        if unhealthy:
            lines = [_format_pod_line(p) for p in unhealthy[:15]]
            evidence_notes.append(
                f"Unhealthy pods ({len(unhealthy)} total, showing up to 15):\n  - "
                + "\n  - ".join(lines)
            )
        else:
            evidence_notes.append(
                f"All {healthy_count} inspected pods are healthy."
            )

        target_pods = _select_target_pods(
            pods_res,
            pod_name=pod_name,
            namespace=namespace,
            query=query,
            deep_troubleshoot=deep_troubleshoot,
        )
    elif isinstance(pods_res, Exception):
        evidence_notes.append(f"Pod inspection error: {type(pods_res).__name__}")

    if isinstance(events_res, list):
        warnings = [
            e for e in events_res if str(e.get("type", "")).lower() == "warning"
        ]
        investigation_steps.append(
            f"Reviewed {len(events_res)} event(s) ({len(warnings)} warning)"
        )
        sources.append(
            {
                "kind": "kubernetes_events",
                "title": f"Events ({len(events_res)})",
                "detail": f"{len(warnings)} warnings",
            }
        )

        selected_events = warnings[:12] if warnings else events_res[:6]
        if selected_events:
            label = "Warning events" if warnings else "Recent events"
            lines = [_format_event_line(e) for e in selected_events]
            evidence_notes.append(
                f"{label} (showing {len(lines)}):\n  - " + "\n  - ".join(lines)
            )
    elif isinstance(events_res, Exception):
        evidence_notes.append(
            f"Event inspection error: {type(events_res).__name__}"
        )

    if target_pods:
        pod_results = await asyncio.gather(
            *(
                _investigate_single_pod(
                    target_context,
                    pod,
                    fetch_logs=deep_troubleshoot or bool(pod_name),
                )
                for pod in target_pods
            )
        )
        for pod_notes, pod_sources, pod_steps in pod_results:
            evidence_notes.extend(pod_notes)
            sources.extend(pod_sources)
            investigation_steps.extend(pod_steps)

    return evidence_notes, sources, investigation_steps


_ERROR_LOG_LINE_RE = re.compile(
    r"(?i)\b(error|failed|failure|exception|traceback|fatal|panic|assertionerror|"
    r"exit\s*code\s*[1-9]|non-zero|permission denied|not found|timed?\s*out|oom)\b"
)


def _extract_failure_lines(log_text: str, max_lines: int = 12) -> list[str]:
    """Extract probable failure lines deterministically so small models cite real errors."""
    cleaned = redact_sensitive_text(log_text)
    matches: list[str] = []
    seen: set[str] = set()
    for raw_line in cleaned.splitlines():
        line = raw_line.strip()
        if not line or line in seen:
            continue
        if _ERROR_LOG_LINE_RE.search(line):
            seen.add(line)
            matches.append(line[:240])
    return matches[-max_lines:]


async def gather_cicd_evidence(
    *,
    provider: str | None = None,
    project: str | None = None,
    pipeline_id: int | None = None,
    job_id: int | None = None,
    job_name: str | None = None,
    kubernetes_context: str | None = None,
) -> tuple[list[str], list[SourceReference], list[str]]:
    """Collect read-only CI/CD pipeline, job log, and Kubernetes deployment correlation evidence."""
    evidence_notes: list[str] = []
    sources: list[SourceReference] = []
    steps: list[str] = []

    target_provider = (provider or "").strip().lower() or None
    target_project = (project or "").strip() or None

    try:
        config = await devops_engine_service.get_cicd_config()
    except (httpx.ConnectError, httpx.TimeoutException, httpx.HTTPStatusError, ValueError) as exc:
        evidence_notes.append(
            f"Go DevOps Engine CI/CD API could not be reached ({type(exc).__name__}). "
            "Do not fabricate pipeline or job log data."
        )
        return evidence_notes, sources, steps

    if not target_project:
        if target_provider == "github" and config.get("github_default_repo"):
            target_project = config["github_default_repo"]
        elif target_provider in (None, "gitlab") and config.get("gitlab_default_project"):
            target_provider = target_provider or "gitlab"
            target_project = config["gitlab_default_project"]
        elif target_provider is None and config.get("github_default_repo"):
            target_provider = "github"
            target_project = config["github_default_repo"]

    if not target_project:
        evidence_notes.append(
            "No CI/CD project or repository is configured or selected. "
            "Specify a GitLab project (e.g. group/project) or GitHub repository (owner/repo) in CI/CD Pipelines."
        )
        return evidence_notes, sources, steps

    effective_provider = target_provider or "gitlab"
    steps.append(f"Inspected {effective_provider} CI/CD pipelines for '{target_project}'")

    try:
        insights = await devops_engine_service.get_cicd_insights(
            provider=effective_provider,
            project=target_project,
            limit=10,
        )
    except (httpx.HTTPError, ValueError) as exc:
        evidence_notes.append(
            f"Unable to retrieve {effective_provider} insights for '{target_project}' ({type(exc).__name__})."
        )
        return evidence_notes, sources, steps

    total = insights.get("total_pipelines", 0)
    failed = insights.get("failed_pipelines", 0)
    success_rate = insights.get("success_rate", 0.0)
    recent_pipelines = insights.get("recent_pipelines") or []
    recurring = insights.get("recurring_failures") or []

    evidence_notes.append(
        f"CI/CD overview ({effective_provider} '{target_project}'): "
        f"{total} recent pipelines, {failed} failed, success_rate={success_rate:.1f}%."
    )
    sources.append(
        {
            "kind": "cicd_project",
            "title": f"{effective_provider}: {target_project}",
            "detail": f"{failed}/{total} failed ({success_rate:.0f}% success)",
        }
    )

    if recurring:
        rec_lines = [
            f"{r.get('job_name')} (stage={r.get('stage') or '--'}, failures={r.get('failure_count')}, reason={r.get('sample_reason') or 'unknown'})"
            for r in recurring[:6]
        ]
        evidence_notes.append(
            "Recurring pipeline job failures:\n  - " + "\n  - ".join(rec_lines)
        )
        steps.append(f"Identified {len(recurring)} recurring failing job pattern(s)")

    target_pipeline_id = pipeline_id
    if target_pipeline_id is None and recent_pipelines:
        first_failed = next(
            (p for p in recent_pipelines if str(p.get("status", "")).lower() in ("failed", "failure")),
            recent_pipelines[0],
        )
        target_pipeline_id = first_failed.get("id")

    target_sha = ""
    target_ref = ""
    if target_pipeline_id:
        try:
            detail = await devops_engine_service.get_cicd_pipeline_detail(
                int(target_pipeline_id),
                provider=effective_provider,
                project=target_project,
            )
            pl = detail.get("pipeline") or {}
            failed_jobs = detail.get("failed_jobs") or []
            all_jobs = detail.get("jobs") or []
            target_sha = str(pl.get("sha") or "")[:8]
            target_ref = str(pl.get("ref") or "")

            steps.append(
                f"Inspected pipeline #{target_pipeline_id} (status={pl.get('status')}, {len(failed_jobs)} failed job(s))"
            )
            sources.append(
                {
                    "kind": "cicd_pipeline",
                    "title": f"Pipeline #{target_pipeline_id}",
                    "detail": f"{pl.get('status', '')} · ref={target_ref}",
                }
            )
            evidence_notes.append(
                f"Pipeline #{target_pipeline_id}: status={pl.get('status')}, ref={target_ref}, "
                f"sha={pl.get('sha', '')}, total_jobs={len(all_jobs)}, failed_jobs={len(failed_jobs)}."
            )

            jobs_to_inspect: list[dict] = []
            if job_id is not None:
                matched_job = next(
                    (j for j in all_jobs if j.get("id") == job_id),
                    {"id": job_id, "name": job_name or f"job-{job_id}"},
                )
                jobs_to_inspect.append(matched_job)
            for job in failed_jobs:
                if len(jobs_to_inspect) >= 2:
                    break
                if all(existing.get("id") != job.get("id") for existing in jobs_to_inspect):
                    jobs_to_inspect.append(job)

            for job in jobs_to_inspect:
                cur_job_id = job.get("id")
                cur_job_name = job.get("name", "unknown")
                if not cur_job_id:
                    continue
                try:
                    logs_res = await devops_engine_service.get_cicd_job_logs(
                        int(cur_job_id),
                        provider=effective_provider,
                        project=target_project,
                        tail_lines=80,
                    )
                    log_text = logs_res.get("logs", "")
                    if log_text:
                        extracted = _extract_failure_lines(log_text)
                        extracted_section = (
                            "Extracted failure lines:\n  - "
                            + "\n  - ".join(extracted)
                            + "\n\n"
                            if extracted
                            else ""
                        )
                        evidence_notes.append(
                            f"Job '{cur_job_name}' (id={cur_job_id}, stage={job.get('stage') or '--'}, "
                            f"status={job.get('status') or '--'}, reason={job.get('failure_reason') or 'unknown'}):\n"
                            + extracted_section
                            + "Raw log tail:\n"
                            + _truncate_logs(log_text)
                        )
                        steps.append(
                            f"Retrieved {logs_res.get('line_count', 0)} log lines for job '{cur_job_name}'"
                        )
                        sources.append(
                            {
                                "kind": "cicd_job_logs",
                                "title": f"Job logs: {cur_job_name}",
                                "detail": f"{logs_res.get('line_count', 0)} lines",
                            }
                        )
                    else:
                        evidence_notes.append(
                            f"Job '{cur_job_name}' (#{cur_job_id}) returned empty log output. "
                            "Do not invent log contents."
                        )
                except httpx.HTTPStatusError as exc:
                    status_code = exc.response.status_code
                    reason_note = (
                        "provider rejected unauthenticated log access or token lacks scope"
                        if status_code in (401, 403)
                        else f"HTTP {status_code}"
                    )
                    evidence_notes.append(
                        f"Logs for job '{cur_job_name}' (#{cur_job_id}) are unavailable ({reason_note}). "
                        "Explicitly inform the user that raw job logs were not accessible instead of guessing the failure inside the script."
                    )
                    steps.append(
                        f"Attempted log fetch for '{cur_job_name}' (#{cur_job_id}): unavailable (HTTP {status_code})"
                    )
                except (httpx.HTTPError, ValueError) as exc:
                    evidence_notes.append(
                        f"Logs for job '{cur_job_name}' (#{cur_job_id}) could not be fetched ({type(exc).__name__}). "
                        "Explicitly state that job logs were unavailable."
                    )
        except (httpx.HTTPError, ValueError):
            pass

    # Correlate deployments strictly against Kubernetes workloads/images matching this repository or commit SHA.
    k8s_ctx = (kubernetes_context or "").strip()
    if not k8s_ctx:
        try:
            statuses = await devops_engine_service.get_cluster_statuses()
            k8s_ctx = statuses.get("current_context") or ""
        except (httpx.HTTPError, ValueError):
            k8s_ctx = ""

    if k8s_ctx:
        workloads_res, events_res = await asyncio.gather(
            devops_engine_service.list_workloads(k8s_ctx),
            devops_engine_service.list_events(k8s_ctx),
            return_exceptions=True,
        )
        if isinstance(workloads_res, list) and workloads_res:
            project_slug = target_project.split("/")[-1].lower()
            matched_workloads = [
                w
                for w in workloads_res
                if (project_slug and project_slug in str(w.get("name", "")).lower())
                or any(
                    (target_sha and target_sha.lower() in img.lower())
                    or (project_slug and project_slug in img.lower())
                    for img in (w.get("images") or [])
                )
            ]

            steps.append(
                f"Checked {len(workloads_res)} Kubernetes workload(s) in '{k8s_ctx}' for '{target_project}' ({len(matched_workloads)} direct match(es))"
            )

            if matched_workloads:
                workload_lines = [
                    f"{w.get('kind')}/{w.get('namespace')}/{w.get('name')} status={w.get('status')} "
                    f"ready={w.get('ready_replicas')}/{w.get('desired_replicas')} "
                    f"images={','.join(w.get('images') or [])}"
                    for w in matched_workloads[:6]
                ]
                evidence_notes.append(
                    f"Matched Kubernetes workloads for '{target_project}' in '{k8s_ctx}':\n  - "
                    + "\n  - ".join(workload_lines)
                )
                sources.append(
                    {
                        "kind": "kubernetes_workloads",
                        "title": f"Matched workloads ({k8s_ctx})",
                        "detail": f"{len(matched_workloads)} matching",
                    }
                )
                if isinstance(events_res, list):
                    matched_names = {
                        str(w.get("name", "")).lower() for w in matched_workloads
                    }
                    matched_warnings = [
                        e
                        for e in events_res
                        if str(e.get("type", "")).lower() == "warning"
                        and any(
                            name and name in str(e.get("object_name", "")).lower()
                            for name in matched_names
                        )
                    ][:5]
                    if matched_warnings:
                        evidence_notes.append(
                            "Warning events for matched workloads:\n  - "
                            + "\n  - ".join(_format_event_line(e) for e in matched_warnings)
                        )
            else:
                evidence_notes.append(
                    f"Kubernetes correlation check (context='{k8s_ctx}'): inspected {len(workloads_res)} workloads, "
                    f"but NO workload names or container images matched repository '{target_project}' "
                    f"(slug='{project_slug}'"
                    + (f", sha='{target_sha}'" if target_sha else "")
                    + "). Unrelated failing or test pods in local Kubernetes did NOT cause this pipeline failure — do not blame them."
                )

    return evidence_notes, sources, steps


async def gather_observability_evidence(
    *,
    kubernetes_context: str | None = None,
    namespace: str | None = None,
    service: str | None = None,
    trace_id: str | None = None,
) -> tuple[list[str], list[SourceReference], list[str]]:
    """Gather read-only Prometheus, Loki, Grafana, OpenTelemetry, and K8s health correlation."""
    notes: list[str] = []
    sources: list[SourceReference] = []
    steps: list[str] = []

    k8s_ctx = (kubernetes_context or "").strip()
    if not k8s_ctx:
        try:
            statuses = await devops_engine_service.get_cluster_statuses()
            k8s_ctx = statuses.get("current_context") or ""
        except (httpx.HTTPError, ValueError):
            k8s_ctx = ""

    target_service = (service or "").strip() or None
    target_trace = (trace_id or "").strip() or None

    try:
        overview = await devops_engine_service.get_observability_overview(
            context=k8s_ctx or None,
            namespace=namespace,
            service=target_service,
            window_minutes=60,
        )
    except (httpx.HTTPError, ValueError) as exc:
        notes.append(
            f"Observability overview endpoint unavailable ({type(exc).__name__}); "
            "verify the Go DevOps Engine is running."
        )
        return notes, sources, steps

    steps.append(
        f"Collected unified observability overview (context={k8s_ctx or 'none'}, "
        f"namespace={namespace or 'all'}, service={target_service or 'all'})"
    )

    integrations = overview.get("integrations") or []
    active_names = [
        i.get("name", "unknown")
        for i in integrations
        if i.get("configured") and i.get("reachable")
    ]
    unconfigured_names = [
        i.get("name", "unknown")
        for i in integrations
        if not i.get("configured")
    ]
    unreachable_items = [
        f"{i.get('name', 'unknown')} ({i.get('error') or 'unreachable'})"
        for i in integrations
        if i.get("configured") and not i.get("reachable")
    ]

    status_parts = [
        f"connected=[{', '.join(active_names) or 'none'}]",
        f"unconfigured=[{', '.join(unconfigured_names) or 'none'}]",
    ]
    if unreachable_items:
        status_parts.append(f"unreachable=[{', '.join(unreachable_items)}]")
    notes.append("Observability integration status: " + "; ".join(status_parts))
    sources.append(
        {
            "kind": "observability_overview",
            "title": "Service Health & Telemetry Correlation",
            "detail": f"{len(active_names)} active source(s)",
        }
    )

    services = overview.get("services") or []
    if services:
        priority = [s for s in services if s.get("status") != "healthy"] or services
        service_lines = []
        for row in priority[:8]:
            parts = [
                f"{row.get('namespace')}/{row.get('service')} status={row.get('status')}",
                f"ready={row.get('ready_replicas', 0)}/{row.get('desired_replicas', 0)}",
                f"restarts={row.get('pod_restarts', 0)}",
                f"alerts={row.get('active_alerts', 0)}",
                f"log_errors={row.get('log_errors', 0)}",
                f"error_traces={row.get('error_traces', 0)}",
            ]
            if row.get("avg_latency_ms") is not None:
                parts.append(f"p95_latency={row['avg_latency_ms']:.1f}ms")
            if row.get("signals"):
                parts.append("signals=" + "; ".join(row["signals"][:3]))
            service_lines.append(" | ".join(parts))

        notes.append(
            "Correlated service health summary:\n  - "
            + "\n  - ".join(service_lines)
        )

    alerts = overview.get("alerts") or []
    if alerts:
        alert_lines = [
            f"{a.get('name')} [{a.get('state')}/{a.get('severity')}] "
            f"ns={a.get('namespace') or '--'} svc={a.get('service') or '--'} "
            f"{redact_sensitive_text(a.get('summary') or a.get('description') or '')}"
            for a in alerts[:8]
        ]
        notes.append("Prometheus alerts:\n  - " + "\n  - ".join(alert_lines))
        sources.append(
            {
                "kind": "prometheus_alerts",
                "title": "Prometheus Alerts",
                "detail": f"{len(alerts)} alert(s)",
            }
        )
        steps.append(f"Inspected {len(alerts)} Prometheus alert(s)")

    error_logs = overview.get("recent_error_logs") or []
    if error_logs:
        log_lines = [
            f"[{e.get('timestamp', '')}] {e.get('namespace') or '--'}/{e.get('service') or e.get('pod') or '--'}: "
            f"{redact_sensitive_text(e.get('line', ''))}"
            for e in error_logs[:10]
        ]
        notes.append("Recent Loki error logs (redacted):\n  - " + "\n  - ".join(log_lines))
        sources.append(
            {
                "kind": "loki_logs",
                "title": "Loki Error Logs",
                "detail": f"{len(error_logs)} entries",
            }
        )
        steps.append(f"Correlated {len(error_logs)} Loki error log entry/entries")

    traces = overview.get("recent_traces") or []
    if target_trace:
        try:
            detailed = await devops_engine_service.search_observability_traces(
                trace_id=target_trace,
                limit=1,
            )
            if detailed:
                traces = detailed + [
                    t for t in traces if t.get("trace_id") != target_trace
                ]
        except (httpx.HTTPError, ValueError):
            pass

    if traces:
        trace_lines = []
        for tr in traces[:6]:
            line = (
                f"trace={tr.get('trace_id')} service={tr.get('root_service')} "
                f"op={tr.get('root_operation')} duration={tr.get('duration_ms', 0):.1f}ms "
                f"error={bool(tr.get('has_error'))} spans={tr.get('span_count', 0)}"
            )
            spans = tr.get("spans") or []
            if spans:
                err_spans = [
                    f"{sp.get('service_name')}:{sp.get('operation_name')} ({sp.get('duration_ms', 0):.1f}ms, {sp.get('status_code')})"
                    for sp in spans[:4]
                ]
                line += " | spans=[" + "; ".join(err_spans) + "]"
            trace_lines.append(line)

        notes.append("OpenTelemetry traces:\n  - " + "\n  - ".join(trace_lines))
        sources.append(
            {
                "kind": "otel_traces",
                "title": "OpenTelemetry Traces",
                "detail": f"{len(traces)} trace(s)",
            }
        )
        steps.append(f"Analyzed {len(traces)} OpenTelemetry trace(s)")

    dashboards = overview.get("dashboards") or []
    if dashboards:
        dash_lines = [
            f"{d.get('title')} (uid={d.get('uid')}, folder={d.get('folder_title') or 'General'})"
            for d in dashboards[:6]
        ]
        notes.append("Grafana dashboards:\n  - " + "\n  - ".join(dash_lines))
        sources.append(
            {
                "kind": "grafana_dashboards",
                "title": "Grafana Dashboards",
                "detail": f"{len(dashboards)} dashboard(s)",
            }
        )

    return notes, sources, steps


def gather_incident_evidence(
    *,
    incident_id: str | None = None,
) -> tuple[list[str], list[SourceReference], list[str]]:
    """Load persisted Incident Center records, grouped evidence, timeline, and hypotheses."""
    from app.incidents.store import incident_store

    notes: list[str] = []
    sources: list[SourceReference] = []
    steps: list[str] = []

    if incident_id:
        record = incident_store.get_incident(incident_id)
        if not record:
            notes.append(f"Incident '{incident_id}' was not found in the local Incident Center.")
            return notes, sources, steps

        ev_lines = [
            f"[{e.source}/{e.severity}] {e.title}: {redact_sensitive_text(e.detail)}"
            for e in record.evidence[:10]
        ]
        hyp_lines = [
            f"{h.title} ({h.confidence} confidence, {h.generated_by}): {h.reasoning}"
            for h in record.hypotheses[:4]
        ]
        tl_lines = [
            f"{t.timestamp} [{t.event_type}/{t.actor}] {t.summary}"
            for t in record.timeline[-6:]
        ]

        block = (
            f"Incident {record.id}: {record.title}\n"
            f"  Status={record.status}, Severity={record.severity}, Group={record.group_key}, Occurrences={record.occurrence_count}\n"
            f"  Summary: {record.summary}\n"
            + ("  Evidence:\n    - " + "\n    - ".join(ev_lines) + "\n" if ev_lines else "")
            + ("  Hypotheses:\n    - " + "\n    - ".join(hyp_lines) + "\n" if hyp_lines else "")
            + ("  Recent Timeline:\n    - " + "\n    - ".join(tl_lines) if tl_lines else "")
        )
        notes.append(block.strip())
        sources.append(
            {
                "kind": "incident_record",
                "title": f"Incident: {record.title}",
                "detail": f"{record.severity} · {record.status}",
            }
        )
        steps.append(f"Loaded incident '{record.id}' ({record.group_key}) with {len(record.evidence)} signal(s)")
        return notes, sources, steps

    stats, active = incident_store.list_incidents(limit=8)
    open_items = [r for r in active if r.status != "resolved"][:5]
    if open_items:
        lines = [
            f"{r.id} [{r.severity}/{r.status}] {r.title} (occurrences={r.occurrence_count}, sources={','.join(r.source_types)})"
            for r in open_items
        ]
        notes.append(
            f"Active Incident Center summary (open={stats.open_count}, investigating={stats.investigating_count}, critical={stats.critical_active_count}):\n  - "
            + "\n  - ".join(lines)
        )
        sources.append(
            {
                "kind": "incident_center",
                "title": "Active Incident Center",
                "detail": f"{len(open_items)} active group(s)",
            }
        )
        steps.append(f"Reviewed {len(open_items)} active grouped incident(s) from Incident Center")

    return notes, sources, steps
