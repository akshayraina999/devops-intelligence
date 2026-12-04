from urllib.parse import quote

import httpx

from app.core.config import settings


def _encode_segment(value: str, label: str) -> str:
    cleaned = value.strip()
    if not cleaned or "/" in cleaned or "\\" in cleaned or cleaned in (".", ".."):
        raise ValueError(f"Invalid Kubernetes {label}: {value!r}")
    return quote(cleaned, safe="")


class DevOpsEngineService:
    """Read-only HTTP client for the Go DevOps Engine API."""

    def __init__(self):
        self.base_url = settings.devops_engine_url.rstrip("/")
        self.timeout = httpx.Timeout(15.0, connect=3.0)

    async def _get(
        self, path: str, params: dict[str, str | int | bool] | None = None
    ):
        headers = {}
        if settings.devops_engine_api_token:
            headers["Authorization"] = f"Bearer {settings.devops_engine_api_token}"
        async with httpx.AsyncClient(timeout=self.timeout) as client:
            response = await client.get(
                f"{self.base_url}{path}",
                params=params,
                headers=headers or None,
            )
            response.raise_for_status()
            return response.json()

    async def check_health(self) -> dict:
        return await self._get("/health")

    async def list_contexts(self) -> dict:
        return await self._get("/api/v1/clusters/contexts")

    async def get_cluster_statuses(self) -> dict:
        return await self._get("/api/v1/clusters/status")

    async def check_connection(self, context: str) -> dict:
        ctx = _encode_segment(context, "context")
        return await self._get(f"/api/v1/clusters/{ctx}/connection")

    async def list_nodes(self, context: str) -> list[dict]:
        ctx = _encode_segment(context, "context")
        return await self._get(f"/api/v1/clusters/{ctx}/nodes")

    async def list_namespaces(self, context: str) -> list[dict]:
        ctx = _encode_segment(context, "context")
        return await self._get(f"/api/v1/clusters/{ctx}/namespaces")

    async def list_pods(
        self, context: str, namespace: str | None = None
    ) -> list[dict]:
        ctx = _encode_segment(context, "context")
        params = {"namespace": namespace} if namespace else None
        return await self._get(f"/api/v1/clusters/{ctx}/pods", params=params)

    async def list_events(
        self, context: str, namespace: str | None = None
    ) -> list[dict]:
        ctx = _encode_segment(context, "context")
        params = {"namespace": namespace} if namespace else None
        return await self._get(f"/api/v1/clusters/{ctx}/events", params=params)

    async def get_pod_detail(
        self, context: str, namespace: str, pod: str
    ) -> dict:
        ctx = _encode_segment(context, "context")
        ns = _encode_segment(namespace, "namespace")
        pod_name = _encode_segment(pod, "pod")
        return await self._get(
            f"/api/v1/clusters/{ctx}/namespaces/{ns}/pods/{pod_name}"
        )

    async def get_pod_logs(
        self,
        context: str,
        namespace: str,
        pod: str,
        *,
        container: str | None = None,
        tail_lines: int = 100,
        previous: bool = False,
        timestamps: bool = False,
    ) -> dict:
        ctx = _encode_segment(context, "context")
        ns = _encode_segment(namespace, "namespace")
        pod_name = _encode_segment(pod, "pod")
        params: dict[str, str | int | bool] = {
            "tail_lines": tail_lines,
            "previous": previous,
            "timestamps": timestamps,
        }
        if container:
            params["container"] = container
        return await self._get(
            f"/api/v1/clusters/{ctx}/namespaces/{ns}/pods/{pod_name}/logs",
            params=params,
        )

    async def list_workloads(
        self, context: str, namespace: str | None = None
    ) -> list[dict]:
        ctx = _encode_segment(context, "context")
        params = {"namespace": namespace} if namespace else None
        return await self._get(
            f"/api/v1/clusters/{ctx}/workloads", params=params
        )

    async def get_cicd_config(self) -> dict:
        return await self._get("/api/v1/cicd/config")

    async def list_cicd_pipelines(
        self,
        *,
        provider: str | None = None,
        project: str | None = None,
        limit: int = 15,
    ) -> list[dict]:
        params: dict[str, str | int] = {"limit": limit}
        if provider:
            params["provider"] = provider
        if project:
            params["project"] = project
        return await self._get("/api/v1/cicd/pipelines", params=params)

    async def get_cicd_pipeline_detail(
        self,
        pipeline_id: int,
        *,
        provider: str | None = None,
        project: str | None = None,
    ) -> dict:
        params: dict[str, str] = {}
        if provider:
            params["provider"] = provider
        if project:
            params["project"] = project
        return await self._get(
            f"/api/v1/cicd/pipelines/{pipeline_id}", params=params or None
        )

    async def get_cicd_job_logs(
        self,
        job_id: int,
        *,
        provider: str | None = None,
        project: str | None = None,
        tail_lines: int = 80,
    ) -> dict:
        params: dict[str, str | int] = {"tail_lines": tail_lines}
        if provider:
            params["provider"] = provider
        if project:
            params["project"] = project
        return await self._get(
            f"/api/v1/cicd/jobs/{job_id}/logs", params=params
        )

    async def get_cicd_insights(
        self,
        *,
        provider: str | None = None,
        project: str | None = None,
        limit: int = 10,
    ) -> dict:
        params: dict[str, str | int] = {"limit": limit}
        if provider:
            params["provider"] = provider
        if project:
            params["project"] = project
        return await self._get("/api/v1/cicd/insights", params=params)

    async def get_observability_config(self) -> dict:
        return await self._get("/api/v1/observability/config")

    async def get_observability_overview(
        self,
        *,
        context: str | None = None,
        namespace: str | None = None,
        service: str | None = None,
        window_minutes: int = 60,
    ) -> dict:
        params: dict[str, str | int] = {"window_minutes": window_minutes}
        if context:
            params["context"] = context
        if namespace:
            params["namespace"] = namespace
        if service:
            params["service"] = service
        return await self._get("/api/v1/observability/overview", params=params)

    async def query_observability_metrics(
        self,
        promql: str,
        *,
        use_range: bool = False,
        window_minutes: int = 60,
        step_seconds: int = 0,
    ) -> dict:
        params: dict[str, str | int] = {
            "query": promql,
            "range": "true" if use_range else "false",
            "window_minutes": window_minutes,
        }
        if step_seconds > 0:
            params["step_seconds"] = step_seconds
        return await self._get(
            "/api/v1/observability/metrics/query", params=params
        )

    async def query_observability_logs(
        self,
        *,
        query: str | None = None,
        namespace: str | None = None,
        service: str | None = None,
        limit: int = 50,
        since_minutes: int = 60,
    ) -> dict:
        params: dict[str, str | int] = {
            "limit": limit,
            "since_minutes": since_minutes,
        }
        if query:
            params["query"] = query
        if namespace:
            params["namespace"] = namespace
        if service:
            params["service"] = service
        return await self._get("/api/v1/observability/logs", params=params)

    @staticmethod
    def _unwrap_items(data) -> list[dict]:
        if isinstance(data, list):
            return data
        if isinstance(data, dict) and isinstance(data.get("items"), list):
            return data["items"]
        return []

    async def search_observability_traces(
        self,
        *,
        service: str | None = None,
        trace_id: str | None = None,
        limit: int = 20,
        since_minutes: int = 60,
    ) -> list[dict]:
        params: dict[str, str | int] = {
            "limit": limit,
            "since_minutes": since_minutes,
        }
        if service:
            params["service"] = service
        if trace_id:
            params["trace_id"] = trace_id
        data = await self._get("/api/v1/observability/traces", params=params)
        return self._unwrap_items(data)

    async def get_topology(
        self,
        context: str,
        namespace: str | None = None,
    ) -> dict:
        ctx = _encode_segment(context, "context")
        params = {"namespace": namespace} if namespace else None
        return await self._get(
            f"/api/v1/clusters/{ctx}/topology", params=params
        )


devops_engine_service = DevOpsEngineService()
