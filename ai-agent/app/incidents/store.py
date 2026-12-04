from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import sqlite3
import threading
import uuid

from app.core.config import settings
from app.incidents.correlator import DetectedIncidentCandidate
from app.schemas.incident import (
    IncidentCreateRequest,
    IncidentEvidenceItem,
    IncidentHypothesis,
    IncidentRecord,
    IncidentSeverity,
    IncidentStatus,
    IncidentSummaryStats,
    IncidentTimelineEvent,
)


def _utc_now() -> str:
    return datetime.now(timezone.utc).isoformat().replace("+00:00", "Z")


class IncidentStore:
    """Thread-safe SQLite store for grouped incidents, timelines, and hypotheses."""

    def __init__(self, db_path: str | None = None):
        resolved = Path(db_path or settings.incidents_db_path)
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
                PRAGMA foreign_keys = ON;

                CREATE TABLE IF NOT EXISTS incidents (
                    id TEXT PRIMARY KEY,
                    fingerprint TEXT NOT NULL UNIQUE,
                    group_key TEXT NOT NULL,
                    title TEXT NOT NULL,
                    summary TEXT NOT NULL,
                    severity TEXT NOT NULL,
                    status TEXT NOT NULL,
                    service TEXT NOT NULL,
                    namespace TEXT NOT NULL,
                    kubernetes_context TEXT,
                    source_types_json TEXT NOT NULL,
                    occurrence_count INTEGER NOT NULL DEFAULT 1,
                    first_seen TEXT NOT NULL,
                    last_seen TEXT NOT NULL,
                    resolved_at TEXT,
                    evidence_json TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    updated_at TEXT NOT NULL
                );

                CREATE TABLE IF NOT EXISTS incident_timeline (
                    id TEXT PRIMARY KEY,
                    incident_id TEXT NOT NULL,
                    timestamp TEXT NOT NULL,
                    event_type TEXT NOT NULL,
                    actor TEXT NOT NULL,
                    summary TEXT NOT NULL,
                    detail TEXT,
                    FOREIGN KEY (incident_id) REFERENCES incidents(id) ON DELETE CASCADE
                );

                CREATE TABLE IF NOT EXISTS incident_hypotheses (
                    id TEXT PRIMARY KEY,
                    incident_id TEXT NOT NULL,
                    title TEXT NOT NULL,
                    confidence TEXT NOT NULL,
                    reasoning TEXT NOT NULL,
                    supporting_evidence_json TEXT NOT NULL,
                    recommended_checks_json TEXT NOT NULL,
                    generated_by TEXT NOT NULL,
                    created_at TEXT NOT NULL,
                    FOREIGN KEY (incident_id) REFERENCES incidents(id) ON DELETE CASCADE
                );

                CREATE INDEX IF NOT EXISTS idx_incidents_status ON incidents(status);
                CREATE INDEX IF NOT EXISTS idx_timeline_incident ON incident_timeline(incident_id, timestamp);
                CREATE INDEX IF NOT EXISTS idx_hypotheses_incident ON incident_hypotheses(incident_id, created_at);
                """
            )

    def _append_timeline(
        self,
        incident_id: str,
        *,
        event_type: str,
        actor: str,
        summary: str,
        detail: str | None = None,
        timestamp: str | None = None,
    ) -> None:
        self._conn.execute(
            """
            INSERT INTO incident_timeline (id, incident_id, timestamp, event_type, actor, summary, detail)
            VALUES (?, ?, ?, ?, ?, ?, ?)
            """,
            (
                str(uuid.uuid4()),
                incident_id,
                timestamp or _utc_now(),
                event_type,
                actor,
                summary,
                detail,
            ),
        )

    def _insert_hypothesis(
        self,
        incident_id: str,
        *,
        title: str,
        confidence: str,
        reasoning: str,
        supporting_evidence: list[str],
        recommended_checks: list[str],
        generated_by: str,
        created_at: str | None = None,
    ) -> IncidentHypothesis:
        hyp_id = str(uuid.uuid4())
        ts = created_at or _utc_now()
        self._conn.execute(
            """
            INSERT INTO incident_hypotheses (
                id, incident_id, title, confidence, reasoning,
                supporting_evidence_json, recommended_checks_json, generated_by, created_at
            ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
            """,
            (
                hyp_id,
                incident_id,
                title,
                confidence,
                reasoning,
                json.dumps(supporting_evidence),
                json.dumps(recommended_checks),
                generated_by,
                ts,
            ),
        )
        return IncidentHypothesis(
            id=hyp_id,
            incident_id=incident_id,
            title=title,
            confidence=confidence,  # type: ignore[arg-type]
            reasoning=reasoning,
            supporting_evidence=supporting_evidence,
            recommended_checks=recommended_checks,
            generated_by=generated_by,  # type: ignore[arg-type]
            created_at=ts,
        )

    def _hydrate_incident(self, row: sqlite3.Row) -> IncidentRecord:
        incident_id = row["id"]
        timeline_rows = self._conn.execute(
            """
            SELECT * FROM incident_timeline
            WHERE incident_id = ?
            ORDER BY timestamp ASC, rowid ASC
            """,
            (incident_id,),
        ).fetchall()
        hyp_rows = self._conn.execute(
            """
            SELECT * FROM incident_hypotheses
            WHERE incident_id = ?
            ORDER BY created_at DESC, rowid DESC
            """,
            (incident_id,),
        ).fetchall()

        raw_evidence = json.loads(row["evidence_json"] or "[]")
        evidence = [IncidentEvidenceItem(**item) for item in raw_evidence]
        timeline = [
            IncidentTimelineEvent(
                id=t["id"],
                incident_id=t["incident_id"],
                timestamp=t["timestamp"],
                event_type=t["event_type"],
                actor=t["actor"],
                summary=t["summary"],
                detail=t["detail"],
            )
            for t in timeline_rows
        ]
        hypotheses = [
            IncidentHypothesis(
                id=h["id"],
                incident_id=h["incident_id"],
                title=h["title"],
                confidence=h["confidence"],
                reasoning=h["reasoning"],
                supporting_evidence=json.loads(h["supporting_evidence_json"] or "[]"),
                recommended_checks=json.loads(h["recommended_checks_json"] or "[]"),
                generated_by=h["generated_by"],
                created_at=h["created_at"],
            )
            for h in hyp_rows
        ]

        return IncidentRecord(
            id=incident_id,
            fingerprint=row["fingerprint"],
            group_key=row["group_key"],
            title=row["title"],
            summary=row["summary"],
            severity=row["severity"],
            status=row["status"],
            service=row["service"],
            namespace=row["namespace"],
            kubernetes_context=row["kubernetes_context"],
            source_types=json.loads(row["source_types_json"] or "[]"),
            occurrence_count=int(row["occurrence_count"]),
            first_seen=row["first_seen"],
            last_seen=row["last_seen"],
            resolved_at=row["resolved_at"],
            evidence=evidence,
            timeline=timeline,
            hypotheses=hypotheses,
        )

    def get_incident(self, incident_id: str) -> IncidentRecord | None:
        with self._lock:
            row = self._conn.execute(
                "SELECT * FROM incidents WHERE id = ?",
                (incident_id,),
            ).fetchone()
            if not row:
                return None
            return self._hydrate_incident(row)

    def list_incidents(
        self,
        *,
        status: IncidentStatus | None = None,
        severity: IncidentSeverity | None = None,
        service: str | None = None,
        search: str | None = None,
        limit: int = 100,
    ) -> tuple[IncidentSummaryStats, list[IncidentRecord]]:
        with self._lock:
            all_rows = self._conn.execute(
                """
                SELECT * FROM incidents
                ORDER BY
                    CASE status
                        WHEN 'open' THEN 0
                        WHEN 'investigating' THEN 1
                        WHEN 'mitigated' THEN 2
                        ELSE 3
                    END,
                    CASE severity
                        WHEN 'critical' THEN 0
                        WHEN 'high' THEN 1
                        WHEN 'medium' THEN 2
                        ELSE 3
                    END,
                    last_seen DESC
                """
            ).fetchall()

            all_records = [self._hydrate_incident(r) for r in all_rows]
            stats = self._compute_stats(all_records)

            filtered = all_records
            if status:
                filtered = [r for r in filtered if r.status == status]
            if severity:
                filtered = [r for r in filtered if r.severity == severity]
            if service:
                svc_q = service.strip().lower()
                filtered = [r for r in filtered if svc_q in r.service.lower()]
            if search and search.strip():
                q = search.strip().lower()
                filtered = [
                    r
                    for r in filtered
                    if q
                    in " ".join(
                        [
                            r.title,
                            r.summary,
                            r.service,
                            r.namespace,
                            r.group_key,
                            " ".join(e.title + " " + e.detail for e in r.evidence),
                        ]
                    ).lower()
                ]

            return stats, filtered[: max(1, min(limit, 500))]

    def _compute_stats(self, records: list[IncidentRecord]) -> IncidentSummaryStats:
        open_c = sum(1 for r in records if r.status == "open")
        inv_c = sum(1 for r in records if r.status == "investigating")
        mit_c = sum(1 for r in records if r.status == "mitigated")
        res_c = sum(1 for r in records if r.status == "resolved")
        crit_active = sum(
            1 for r in records if r.status != "resolved" and r.severity == "critical"
        )
        high_active = sum(
            1 for r in records if r.status != "resolved" and r.severity == "high"
        )
        services = {r.group_key for r in records if r.status != "resolved"}

        return IncidentSummaryStats(
            total=len(records),
            open_count=open_c,
            investigating_count=inv_c,
            mitigated_count=mit_c,
            resolved_count=res_c,
            critical_active_count=crit_active,
            high_active_count=high_active,
            grouped_services_count=len(services),
        )

    def create_manual_incident(self, payload: IncidentCreateRequest) -> IncidentRecord:
        now = _utc_now()
        inc_id = f"inc-{uuid.uuid4().hex[:10]}"
        group_key = f"{payload.namespace}/{payload.service.lower()}"
        fp = hashlib.sha256(f"manual|{inc_id}".encode("utf-8")).hexdigest()[:16]

        evidence_dicts = [e.model_dump() for e in payload.evidence]
        sources = sorted({e.source for e in payload.evidence} | {"manual"})

        with self._lock, self._conn:
            self._conn.execute(
                """
                INSERT INTO incidents (
                    id, fingerprint, group_key, title, summary, severity, status,
                    service, namespace, kubernetes_context, source_types_json,
                    occurrence_count, first_seen, last_seen, resolved_at,
                    evidence_json, created_at, updated_at
                ) VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, 1, ?, ?, NULL, ?, ?, ?)
                """,
                (
                    inc_id,
                    fp,
                    group_key,
                    payload.title.strip(),
                    payload.summary.strip(),
                    payload.severity,
                    payload.service.strip(),
                    payload.namespace.strip() or "default",
                    payload.kubernetes_context,
                    json.dumps(sources),
                    now,
                    now,
                    json.dumps(evidence_dicts),
                    now,
                    now,
                ),
            )
            self._append_timeline(
                inc_id,
                event_type="created",
                actor="operator",
                summary=f"Manual incident logged ({payload.severity}): {payload.title.strip()}",
                detail=payload.summary.strip(),
                timestamp=now,
            )

        record = self.get_incident(inc_id)
        assert record is not None
        return record

    def sync_detected_incidents(
        self, candidates: list[DetectedIncidentCandidate]
    ) -> tuple[int, int, int]:
        """Upsert grouped incidents, returning (created, updated, reopened)."""
        now = _utc_now()
        created = 0
        updated = 0
        reopened = 0

        with self._lock, self._conn:
            for cand in candidates:
                existing = self._conn.execute(
                    "SELECT * FROM incidents WHERE fingerprint = ?",
                    (cand.fingerprint,),
                ).fetchone()

                evidence_dicts = [e.model_dump() for e in cand.evidence]

                if not existing:
                    inc_id = f"inc-{uuid.uuid4().hex[:10]}"
                    self._conn.execute(
                        """
                        INSERT INTO incidents (
                            id, fingerprint, group_key, title, summary, severity, status,
                            service, namespace, kubernetes_context, source_types_json,
                            occurrence_count, first_seen, last_seen, resolved_at,
                            evidence_json, created_at, updated_at
                        ) VALUES (?, ?, ?, ?, ?, ?, 'open', ?, ?, ?, ?, 1, ?, ?, NULL, ?, ?, ?)
                        """,
                        (
                            inc_id,
                            cand.fingerprint,
                            cand.group_key,
                            cand.title,
                            cand.summary,
                            cand.severity,
                            cand.service,
                            cand.namespace,
                            cand.kubernetes_context,
                            json.dumps(cand.source_types),
                            now,
                            now,
                            json.dumps(evidence_dicts),
                            now,
                            now,
                        ),
                    )
                    self._append_timeline(
                        inc_id,
                        event_type="detected",
                        actor="correlator",
                        summary=f"Detected and grouped {len(cand.evidence)} failure signal(s) across {', '.join(cand.source_types)}",
                        detail=cand.summary,
                        timestamp=now,
                    )
                    for hyp in cand.hypotheses:
                        self._insert_hypothesis(
                            inc_id,
                            title=hyp["title"],
                            confidence=hyp["confidence"],
                            reasoning=hyp["reasoning"],
                            supporting_evidence=hyp["supporting_evidence"],
                            recommended_checks=hyp["recommended_checks"],
                            generated_by="rule_engine",
                            created_at=now,
                        )
                    created += 1
                    continue

                inc_id = existing["id"]
                prev_status = existing["status"]
                new_status = prev_status
                prev_evidence_count = len(json.loads(existing["evidence_json"] or "[]"))
                new_count = int(existing["occurrence_count"]) + 1

                merged_sources = sorted(
                    set(json.loads(existing["source_types_json"] or "[]"))
                    | set(cand.source_types)
                )

                resolved_at = existing["resolved_at"]
                if prev_status == "resolved":
                    new_status = "open"
                    resolved_at = None
                    reopened += 1
                    self._append_timeline(
                        inc_id,
                        event_type="reopened",
                        actor="correlator",
                        summary="Incident reopened after matching failure signals reappeared",
                        detail=cand.summary,
                        timestamp=now,
                    )
                else:
                    updated += 1
                    if len(cand.evidence) > prev_evidence_count or existing["severity"] != cand.severity:
                        self._append_timeline(
                            inc_id,
                            event_type="correlated",
                            actor="correlator",
                            summary=(
                                f"Correlated {len(cand.evidence)} live signal(s) "
                                f"(severity={cand.severity}, occurrences={new_count})"
                            ),
                            detail=cand.summary,
                            timestamp=now,
                        )

                self._conn.execute(
                    """
                    UPDATE incidents
                    SET title = ?, summary = ?, severity = ?, status = ?,
                        kubernetes_context = COALESCE(?, kubernetes_context),
                        source_types_json = ?, occurrence_count = ?, last_seen = ?,
                        resolved_at = ?, evidence_json = ?, updated_at = ?
                    WHERE id = ?
                    """,
                    (
                        cand.title,
                        cand.summary,
                        cand.severity,
                        new_status,
                        cand.kubernetes_context,
                        json.dumps(merged_sources),
                        new_count,
                        now,
                        resolved_at,
                        json.dumps(evidence_dicts),
                        now,
                        inc_id,
                    ),
                )

        return created, updated, reopened

    def update_status(
        self,
        incident_id: str,
        *,
        status: IncidentStatus,
        note: str | None = None,
        actor: str = "operator",
    ) -> IncidentRecord | None:
        now = _utc_now()
        with self._lock, self._conn:
            row = self._conn.execute(
                "SELECT * FROM incidents WHERE id = ?",
                (incident_id,),
            ).fetchone()
            if not row:
                return None

            prev_status = row["status"]
            resolved_at = now if status == "resolved" else None
            self._conn.execute(
                """
                UPDATE incidents
                SET status = ?, resolved_at = ?, updated_at = ?
                WHERE id = ?
                """,
                (status, resolved_at, now, incident_id),
            )
            summary = f"Status transitioned from '{prev_status}' to '{status}'"
            self._append_timeline(
                incident_id,
                event_type="status_change",
                actor=actor,
                summary=summary,
                detail=note.strip() if note and note.strip() else None,
                timestamp=now,
            )

        return self.get_incident(incident_id)

    def add_note(
        self,
        incident_id: str,
        *,
        note: str,
        actor: str = "operator",
    ) -> IncidentRecord | None:
        now = _utc_now()
        with self._lock, self._conn:
            row = self._conn.execute(
                "SELECT id FROM incidents WHERE id = ?",
                (incident_id,),
            ).fetchone()
            if not row:
                return None

            self._conn.execute(
                "UPDATE incidents SET updated_at = ? WHERE id = ?",
                (now, incident_id),
            )
            self._append_timeline(
                incident_id,
                event_type="note",
                actor=actor,
                summary=note.strip(),
                timestamp=now,
            )

        return self.get_incident(incident_id)

    def save_ai_hypothesis(
        self,
        incident_id: str,
        *,
        title: str,
        confidence: str,
        reasoning: str,
        supporting_evidence: list[str],
        recommended_checks: list[str],
    ) -> tuple[IncidentRecord, IncidentHypothesis] | None:
        now = _utc_now()
        with self._lock, self._conn:
            row = self._conn.execute(
                "SELECT id FROM incidents WHERE id = ?",
                (incident_id,),
            ).fetchone()
            if not row:
                return None

            hyp = self._insert_hypothesis(
                incident_id,
                title=title,
                confidence=confidence,
                reasoning=reasoning,
                supporting_evidence=supporting_evidence,
                recommended_checks=recommended_checks,
                generated_by="ai_agent",
                created_at=now,
            )
            self._conn.execute(
                "UPDATE incidents SET updated_at = ? WHERE id = ?",
                (now, incident_id),
            )
            self._append_timeline(
                incident_id,
                event_type="hypothesis_generated",
                actor="ai-agent",
                summary=f"Generated AI hypothesis ({confidence} confidence): {title}",
                detail=reasoning,
                timestamp=now,
            )

        record = self.get_incident(incident_id)
        assert record is not None
        return record, hyp


incident_store = IncidentStore()
