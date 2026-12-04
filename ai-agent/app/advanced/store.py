from datetime import datetime, timezone
import json
from pathlib import Path
import sqlite3
import threading
import uuid

from app.core.config import settings
from app.schemas.advanced import (
    AuditLogEntry,
    RemediationActionType,
    RemediationRecord,
    RiskLevel,
    WorkflowRunRecord,
    WorkflowStepResult,
)


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


class GovernanceStore:
    """Thread-safe SQLite store for workflow runs, human-approved remediations, and audit logs."""

    def __init__(self, db_path: str | None = None):
        resolved = Path(db_path or settings.advanced_db_path)
        resolved.parent.mkdir(parents=True, exist_ok=True)
        self._db_path = str(resolved)
        self._lock = threading.RLock()
        self._conn = sqlite3.connect(self._db_path, check_same_thread=False)
        self._conn.row_factory = sqlite3.Row
        self._init_schema()

    def _init_schema(self) -> None:
        with self._lock, self._conn:
            self._conn.executescript(
                """
                CREATE TABLE IF NOT EXISTS workflow_runs (
                    id TEXT PRIMARY KEY,
                    goal TEXT NOT NULL,
                    kubernetes_context TEXT,
                    namespace TEXT,
                    service TEXT,
                    incident_id TEXT,
                    status TEXT NOT NULL,
                    steps_json TEXT NOT NULL,
                    blast_radius_json TEXT NOT NULL,
                    historical_notes_json TEXT NOT NULL,
                    synthesis TEXT NOT NULL,
                    proposed_remediation_ids_json TEXT NOT NULL,
                    used_llm INTEGER NOT NULL DEFAULT 0,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS remediation_actions (
                    id TEXT PRIMARY KEY,
                    action_type TEXT NOT NULL,
                    target_name TEXT NOT NULL,
                    namespace TEXT NOT NULL,
                    kubernetes_context TEXT NOT NULL,
                    command_preview TEXT NOT NULL,
                    rollback_hint TEXT NOT NULL,
                    risk_level TEXT NOT NULL,
                    reason TEXT NOT NULL,
                    status TEXT NOT NULL,
                    replicas INTEGER,
                    incident_id TEXT,
                    workflow_run_id TEXT,
                    proposed_by TEXT NOT NULL,
                    reviewed_by TEXT,
                    review_comment TEXT,
                    reviewed_at TEXT,
                    executed_at TEXT,
                    execution_mode TEXT,
                    execution_output TEXT,
                    created_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS audit_logs (
                    id TEXT PRIMARY KEY,
                    timestamp TEXT NOT NULL,
                    actor TEXT NOT NULL,
                    action TEXT NOT NULL,
                    resource TEXT NOT NULL,
                    outcome TEXT NOT NULL,
                    risk_level TEXT NOT NULL,
                    details_json TEXT NOT NULL
                );

                CREATE INDEX IF NOT EXISTS idx_audit_ts ON audit_logs(timestamp DESC);
                CREATE INDEX IF NOT EXISTS idx_rem_status ON remediation_actions(status, created_at DESC);
                """
            )

    def record_audit(
        self,
        *,
        actor: str,
        action: str,
        resource: str,
        outcome: str,
        risk_level: RiskLevel = "low",
        details: dict | None = None,
    ) -> AuditLogEntry:
        entry = AuditLogEntry(
            id=f"aud-{uuid.uuid4().hex[:10]}",
            timestamp=_utc_now(),
            actor=actor.strip() or "system",
            action=action,
            resource=resource,
            outcome=outcome,  # type: ignore[arg-type]
            risk_level=risk_level,
            details=details or {},
        )
        with self._lock, self._conn:
            self._conn.execute(
                """
                INSERT INTO audit_logs (id, timestamp, actor, action, resource, outcome, risk_level, details_json)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    entry.id,
                    entry.timestamp,
                    entry.actor,
                    entry.action,
                    entry.resource,
                    entry.outcome,
                    entry.risk_level,
                    json.dumps(entry.details),
                ),
            )
        return entry

    def list_audit_logs(
        self,
        *,
        action: str | None = None,
        actor: str | None = None,
        limit: int = 100,
    ) -> tuple[int, list[AuditLogEntry]]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM audit_logs ORDER BY timestamp DESC, rowid DESC"
            ).fetchall()
            items = [
                AuditLogEntry(
                    id=r["id"],
                    timestamp=r["timestamp"],
                    actor=r["actor"],
                    action=r["action"],
                    resource=r["resource"],
                    outcome=r["outcome"],
                    risk_level=r["risk_level"],
                    details=json.loads(r["details_json"] or "{}"),
                )
                for r in rows
            ]
            if action:
                q = action.strip().lower()
                items = [i for i in items if q in i.action.lower()]
            if actor:
                q = actor.strip().lower()
                items = [i for i in items if q in i.actor.lower()]
            return len(items), items[: max(1, min(limit, 500))]

    def create_remediation(
        self,
        *,
        action_type: RemediationActionType,
        target_name: str,
        namespace: str,
        kubernetes_context: str,
        command_preview: str,
        rollback_hint: str,
        risk_level: RiskLevel,
        reason: str,
        replicas: int | None = None,
        incident_id: str | None = None,
        workflow_run_id: str | None = None,
        proposed_by: str = "operator",
    ) -> RemediationRecord:
        now = _utc_now()
        rem_id = f"rem-{uuid.uuid4().hex[:10]}"
        with self._lock, self._conn:
            self._conn.execute(
                """
                INSERT INTO remediation_actions (
                    id, action_type, target_name, namespace, kubernetes_context,
                    command_preview, rollback_hint, risk_level, reason, status,
                    replicas, incident_id, workflow_run_id, proposed_by, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending_approval', ?, ?, ?, ?, ?)
                """,
                (
                    rem_id,
                    action_type,
                    target_name,
                    namespace,
                    kubernetes_context,
                    command_preview,
                    rollback_hint,
                    risk_level,
                    reason,
                    replicas,
                    incident_id,
                    workflow_run_id,
                    proposed_by,
                    now,
                ),
            )
            self.record_audit(
                actor=proposed_by,
                action="remediation.proposed",
                resource=f"{kubernetes_context}/{namespace}/{target_name}",
                outcome="success",
                risk_level=risk_level,
                details={
                    "remediation_id": rem_id,
                    "action_type": action_type,
                    "command_preview": command_preview,
                },
            )
        rec = self.get_remediation(rem_id)
        assert rec is not None
        return rec

    def _row_to_remediation(self, r: sqlite3.Row) -> RemediationRecord:
        return RemediationRecord(
            id=r["id"],
            action_type=r["action_type"],
            target_name=r["target_name"],
            namespace=r["namespace"],
            kubernetes_context=r["kubernetes_context"],
            command_preview=r["command_preview"],
            rollback_hint=r["rollback_hint"],
            risk_level=r["risk_level"],
            reason=r["reason"],
            status=r["status"],
            replicas=r["replicas"],
            incident_id=r["incident_id"],
            workflow_run_id=r["workflow_run_id"],
            proposed_by=r["proposed_by"],
            reviewed_by=r["reviewed_by"],
            review_comment=r["review_comment"],
            reviewed_at=r["reviewed_at"],
            executed_at=r["executed_at"],
            execution_mode=r["execution_mode"],
            execution_output=r["execution_output"],
            created_at=r["created_at"],
        )

    def get_remediation(self, rem_id: str) -> RemediationRecord | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM remediation_actions WHERE id = ?", (rem_id,)
            ).fetchone()
            return self._row_to_remediation(row) if row else None

    def list_remediations(self, limit: int = 100) -> list[RemediationRecord]:
        with self._lock:
            rows = self._conn.execute(
                """
                SELECT * FROM remediation_actions
                ORDER BY
                    CASE status
                        WHEN 'pending_approval' THEN 0
                        WHEN 'approved' THEN 1
                        WHEN 'executed' THEN 2
                        WHEN 'failed' THEN 3
                        ELSE 4
                    END,
                    created_at DESC
                LIMIT ?
                """,
                (max(1, min(limit, 500)),),
            ).fetchall()
            return [self._row_to_remediation(r) for r in rows]

    def decide_remediation(
        self,
        rem_id: str,
        *,
        approve: bool,
        reviewer: str,
        comment: str | None = None,
    ) -> RemediationRecord | None:
        now = _utc_now()
        next_status = "approved" if approve else "rejected"
        with self._lock, self._conn:
            existing = self.get_remediation(rem_id)
            if not existing:
                return None
            self._conn.execute(
                """
                UPDATE remediation_actions
                SET status = ?, reviewed_by = ?, review_comment = ?, reviewed_at = ?
                WHERE id = ?
                """,
                (next_status, reviewer, comment, now, rem_id),
            )
            self.record_audit(
                actor=reviewer,
                action="remediation.approved" if approve else "remediation.rejected",
                resource=f"{existing.kubernetes_context}/{existing.namespace}/{existing.target_name}",
                outcome="success",
                risk_level=existing.risk_level,
                details={
                    "remediation_id": rem_id,
                    "action_type": existing.action_type,
                    "comment": comment or "",
                },
            )
        return self.get_remediation(rem_id)

    def mark_remediation_executed(
        self,
        rem_id: str,
        *,
        success: bool,
        mode: str,
        output: str,
        executor: str,
    ) -> RemediationRecord | None:
        now = _utc_now()
        with self._lock, self._conn:
            existing = self.get_remediation(rem_id)
            if not existing:
                return None
            # Dry-run keeps status 'approved' if not yet executed live, OR marks executed when dry_run completes cleanly?
            # Recording 'executed' for dry_run makes workflow testing deterministic while recording execution_mode='dry_run'.
            next_status = "executed" if success else "failed"
            self._conn.execute(
                """
                UPDATE remediation_actions
                SET status = ?, executed_at = ?, execution_mode = ?, execution_output = ?
                WHERE id = ?
                """,
                (next_status, now, mode, output[:4000], rem_id),
            )
            self.record_audit(
                actor=executor,
                action=f"remediation.executed.{mode}",
                resource=f"{existing.kubernetes_context}/{existing.namespace}/{existing.target_name}",
                outcome="simulated" if mode == "dry_run" and success else ("success" if success else "failed"),
                risk_level=existing.risk_level,
                details={
                    "remediation_id": rem_id,
                    "command": existing.command_preview,
                    "output_preview": output[:300],
                },
            )
        return self.get_remediation(rem_id)

    def save_workflow_run(
        self,
        *,
        goal: str,
        kubernetes_context: str | None,
        namespace: str | None,
        service: str | None,
        incident_id: str | None,
        status: str,
        steps: list[WorkflowStepResult],
        blast_radius: list[str],
        historical_notes: list[str],
        synthesis: str,
        proposed_remediation_ids: list[str],
        used_llm: bool,
    ) -> WorkflowRunRecord:
        now = _utc_now()
        run_id = f"wf-{uuid.uuid4().hex[:10]}"
        with self._lock, self._conn:
            self._conn.execute(
                """
                INSERT INTO workflow_runs (
                    id, goal, kubernetes_context, namespace, service, incident_id,
                    status, steps_json, blast_radius_json, historical_notes_json,
                    synthesis, proposed_remediation_ids_json, used_llm, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    run_id,
                    goal,
                    kubernetes_context,
                    namespace,
                    service,
                    incident_id,
                    status,
                    json.dumps([s.model_dump() for s in steps]),
                    json.dumps(blast_radius),
                    json.dumps(historical_notes),
                    synthesis,
                    json.dumps(proposed_remediation_ids),
                    1 if used_llm else 0,
                    now,
                ),
            )
            self.record_audit(
                actor="langgraph-workflow",
                action="workflow.investigate.completed",
                resource=f"{kubernetes_context or 'global'}/{namespace or 'all'}/{service or 'all'}",
                outcome="success",
                risk_level="low",
                details={
                    "workflow_run_id": run_id,
                    "steps_count": len(steps),
                    "proposed_remediations": len(proposed_remediation_ids),
                },
            )
        rec = self.get_workflow_run(run_id)
        assert rec is not None
        return rec

    def _row_to_workflow_run(self, r: sqlite3.Row) -> WorkflowRunRecord:
        return WorkflowRunRecord(
            id=r["id"],
            goal=r["goal"],
            kubernetes_context=r["kubernetes_context"],
            namespace=r["namespace"],
            service=r["service"],
            incident_id=r["incident_id"],
            status=r["status"],
            steps=[WorkflowStepResult(**s) for s in json.loads(r["steps_json"] or "[]")],
            blast_radius=json.loads(r["blast_radius_json"] or "[]"),
            historical_notes=json.loads(r["historical_notes_json"] or "[]"),
            synthesis=r["synthesis"],
            proposed_remediation_ids=json.loads(r["proposed_remediation_ids_json"] or "[]"),
            used_llm=bool(r["used_llm"]),
            created_at=r["created_at"],
        )

    def get_workflow_run(self, run_id: str) -> WorkflowRunRecord | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM workflow_runs WHERE id = ?", (run_id,)
            ).fetchone()
            return self._row_to_workflow_run(row) if row else None

    def list_workflow_runs(
        self, *, service: str | None = None, limit: int = 50
    ) -> list[WorkflowRunRecord]:
        with self._lock:
            rows = self._conn.execute(
                "SELECT * FROM workflow_runs ORDER BY created_at DESC LIMIT ?",
                (max(1, min(limit, 200)),),
            ).fetchall()
            runs = [self._row_to_workflow_run(r) for r in rows]
            if service:
                q = service.strip().lower()
                runs = [r for r in runs if r.service and q in r.service.lower()]
            return runs


governance_store = GovernanceStore()
