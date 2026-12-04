import asyncio
import re
import shutil

from app.core.config import settings
from app.schemas.advanced import RemediationActionType, RemediationRecord, RiskLevel

_SAFE_K8S_IDENTIFIER_RE = re.compile(r"^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,251}$")


def _validate_identifier(value: str, label: str) -> str:
    cleaned = (value or "").strip()
    if not cleaned or ".." in cleaned or not _SAFE_K8S_IDENTIFIER_RE.match(cleaned):
        raise ValueError(f"Invalid {label}: {value!r}")
    return cleaned


def build_remediation_plan(
    *,
    action_type: RemediationActionType,
    target_name: str,
    namespace: str,
    kubernetes_context: str,
    replicas: int | None = None,
) -> tuple[list[str], str, str, RiskLevel]:
    """Construct an allowlisted kubectl argv plan, preview string, rollback hint, and risk."""
    ctx = _validate_identifier(kubernetes_context, "kubernetes_context")
    target = _validate_identifier(target_name, "target_name")
    ns = _validate_identifier(namespace or "default", "namespace")

    if action_type == "rollout_restart_deployment":
        argv = [
            "kubectl",
            "--context",
            ctx,
            "rollout",
            "restart",
            f"deployment/{target}",
            "-n",
            ns,
        ]
        rollback = f"kubectl --context {ctx} rollout undo deployment/{target} -n {ns}"
        risk: RiskLevel = "medium"
    elif action_type == "scale_deployment":
        rep = 1 if replicas is None else max(0, min(int(replicas), 20))
        argv = [
            "kubectl",
            "--context",
            ctx,
            "scale",
            f"deployment/{target}",
            "-n",
            ns,
            f"--replicas={rep}",
        ]
        rollback = f"kubectl --context {ctx} scale deployment/{target} -n {ns} --replicas=<previous>"
        risk = "high" if rep == 0 else "medium"
    elif action_type == "cordon_node":
        argv = ["kubectl", "--context", ctx, "cordon", target]
        rollback = f"kubectl --context {ctx} uncordon {target}"
        risk = "high"
    elif action_type == "uncordon_node":
        argv = ["kubectl", "--context", ctx, "uncordon", target]
        rollback = f"kubectl --context {ctx} cordon {target}"
        risk = "medium"
    elif action_type == "capture_pod_diagnostics":
        argv = ["kubectl", "--context", ctx, "describe", f"pod/{target}", "-n", ns]
        rollback = "Read-only diagnostic command; no state change to roll back."
        risk = "low"
    else:
        raise ValueError(f"Unsupported remediation action: {action_type}")

    return argv, " ".join(argv), rollback, risk


async def execute_approved_remediation(
    record: RemediationRecord,
    *,
    dry_run: bool = True,
) -> tuple[bool, str, str]:
    """Execute a pre-approved allowlisted remediation action safely without shell=True."""
    if record.status != "approved":
        raise PermissionError(
            f"Remediation '{record.id}' is in state '{record.status}' and requires explicit human approval before execution."
        )

    argv, _, _, _ = build_remediation_plan(
        action_type=record.action_type,
        target_name=record.target_name,
        namespace=record.namespace,
        kubernetes_context=record.kubernetes_context,
        replicas=record.replicas,
    )

    if dry_run:
        return (
            True,
            "dry_run",
            f"[DRY RUN] Verified human approval from '{record.reviewed_by or 'operator'}'. "
            f"Allowlisted command ready: `{record.command_preview}`",
        )

    if not settings.remediation_execution_enabled:
        raise PermissionError(
            "Live remediation execution is disabled (REMEDIATION_EXECUTION_ENABLED=false). "
            "Run in dry_run=true mode or enable REMEDIATION_EXECUTION_ENABLED=true on the server."
        )

    if shutil.which("kubectl") is None:
        return False, "live", "kubectl binary not found in server PATH."

    proc = await asyncio.create_subprocess_exec(
        *argv,
        stdout=asyncio.subprocess.PIPE,
        stderr=asyncio.subprocess.PIPE,
    )
    try:
        stdout_b, stderr_b = await asyncio.wait_for(proc.communicate(), timeout=20.0)
    except asyncio.TimeoutError:
        proc.kill()
        return False, "live", "Remediation command timed out after 20 seconds."

    output = (stdout_b.decode("utf-8", errors="replace") + "\n" + stderr_b.decode("utf-8", errors="replace")).strip()
    return proc.returncode == 0, "live", output or f"Exited with code {proc.returncode}"
