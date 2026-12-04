import asyncio

from langgraph.graph import END, START, StateGraph

from app.agent.intent import classify_intent
from app.agent.state import AgentState, IntentType, SourceReference
from app.agent.tools import (
    gather_cicd_evidence,
    gather_incident_evidence,
    gather_kubernetes_evidence,
    gather_observability_evidence,
)
from app.core.config import settings
from app.rag.store import repository_store
from app.schemas.ai import ChatMessage
from app.services.ollama import SYSTEM_PROMPT, ollama_service

_REPO_QUERY_HINTS = (
    "repo",
    "repository",
    "codebase",
    "dockerfile",
    "terraform",
    "helm",
    "chart",
    "manifest",
    "yaml",
    "config",
    "file",
    "endpoint",
    "where is",
)

_CICD_QUERY_HINTS = (
    "pipeline",
    "pipelines",
    "gitlab",
    "github actions",
    "ci/cd",
    "cicd",
    "failed job",
    "job log",
    "job logs",
    "build failed",
    "workflow run",
)

_INTENT_GUIDANCE: dict[IntentType, str] = {
    "kubernetes_troubleshooting": (
        "Structure your response into clear sections:\n"
        "1. **Observed Evidence**: Cite exact pod phases, container states/exit codes, "
        "last termination reasons, events, and log lines from the execution context.\n"
        "2. **Likely Root Cause(s)**: Explain what the evidence indicates and explicitly "
        "distinguish confirmed facts from unverified hypotheses (never present guesses as confirmed).\n"
        "3. **Recommended Actions**: Provide strictly read-only kubectl diagnostic commands "
        "and safe next steps for human review."
    ),
    "kubernetes_status": (
        "Focus on clear cluster, node, namespace, and workload health summaries "
        "with read-only verification commands."
    ),
    "iac_or_cicd": (
        "Focus on Terraform, Helm, Docker, GitOps, or CI/CD pipeline configuration, "
        "failure patterns, and safe validation checks. When repository snippets are provided "
        "in the execution context, cite exact file paths and line ranges."
    ),
    "observability": (
        "Focus on correlating metrics, logs, and traces across Prometheus, Loki, "
        "Grafana, and OpenTelemetry."
    ),
    "general_devops": (
        "Provide clear, practical, read-only DevOps and SRE engineering guidance."
    ),
}


def classify_intent_node(state: AgentState) -> dict:
    messages = state.get("messages", [])
    latest_query = ""
    for message in reversed(messages):
        if message.get("role") == "user":
            latest_query = message.get("content", "")
            break

    if (
        (state.get("cicd_project") or state.get("pipeline_id") or state.get("cicd_job_id"))
        and not state.get("pod_name")
        and not state.get("observability_service")
    ):
        intent = "iac_or_cicd"
        reason = "Explicit CI/CD pipeline or job target provided for analysis."
    else:
        intent, reason = classify_intent(
            latest_query,
            kubernetes_context=state.get("kubernetes_context"),
        )

    if state.get("pod_name") and intent == "general_devops":
        intent = "kubernetes_troubleshooting"
        reason = "Explicit pod target provided for investigation."

    return {
        "latest_query": latest_query,
        "intent": intent,
        "intent_reason": reason,
    }


async def gather_context_node(state: AgentState) -> dict:
    """Gather read-only Kubernetes and/or Repository RAG evidence."""
    intent = state.get("intent", "general_devops")
    k8s_context = state.get("kubernetes_context")
    namespace = state.get("namespace")
    pod_name = state.get("pod_name")
    repo_id = state.get("repo_id")
    cicd_provider = state.get("cicd_provider")
    cicd_project = state.get("cicd_project")
    pipeline_id = state.get("pipeline_id")
    cicd_job_id = state.get("cicd_job_id")
    cicd_job_name = state.get("cicd_job_name")
    observability_service = state.get("observability_service")
    trace_id = state.get("trace_id")
    incident_id = state.get("incident_id")
    query = state.get("latest_query", "")

    evidence_notes: list[str] = []
    sources: list[SourceReference] = []
    steps: list[str] = []

    if intent in ("kubernetes_troubleshooting", "kubernetes_status") or pod_name:
        k8s_notes, k8s_sources, k8s_steps = await gather_kubernetes_evidence(
            kubernetes_context=k8s_context,
            namespace=namespace,
            pod_name=pod_name,
            query=query,
            deep_troubleshoot=(
                intent == "kubernetes_troubleshooting" or bool(pod_name)
            ),
        )
        evidence_notes.extend(k8s_notes)
        sources.extend(k8s_sources)
        steps.extend(k8s_steps)
    elif k8s_context:
        scope = f"context '{k8s_context}'"
        if namespace:
            scope += f", namespace '{namespace}'"
        evidence_notes.append(f"Selected Kubernetes target: {scope}.")
        sources.append(
            {
                "kind": "kubernetes_context",
                "title": f"Context: {k8s_context}",
                "detail": (
                    f"Namespace filter: {namespace}"
                    if namespace
                    else "All namespaces"
                ),
            }
        )

    lowered = query.lower()
    should_inspect_cicd = bool(
        cicd_project or pipeline_id or cicd_job_id
    ) or any(hint in lowered for hint in _CICD_QUERY_HINTS)
    if should_inspect_cicd:
        cicd_kwargs = {
            "provider": cicd_provider,
            "project": cicd_project,
            "pipeline_id": pipeline_id,
            "kubernetes_context": k8s_context,
        }
        if cicd_job_id is not None:
            cicd_kwargs["job_id"] = cicd_job_id
        if cicd_job_name:
            cicd_kwargs["job_name"] = cicd_job_name
        cicd_notes, cicd_sources, cicd_steps = await gather_cicd_evidence(
            **cicd_kwargs
        )
        evidence_notes.extend(cicd_notes)
        sources.extend(cicd_sources)
        steps.extend(cicd_steps)

    should_inspect_observability = (
        intent == "observability"
        or bool(observability_service or trace_id)
    )
    if should_inspect_observability:
        obs_notes, obs_sources, obs_steps = await gather_observability_evidence(
            kubernetes_context=k8s_context,
            namespace=namespace,
            service=observability_service,
            trace_id=trace_id,
        )
        evidence_notes.extend(obs_notes)
        sources.extend(obs_sources)
        steps.extend(obs_steps)

    if incident_id or any(
        term in lowered for term in ("incident", "postmortem", "outage", "triage")
    ):
        inc_notes, inc_sources, inc_steps = await asyncio.to_thread(
            gather_incident_evidence,
            incident_id=incident_id,
        )
        evidence_notes.extend(inc_notes)
        sources.extend(inc_sources)
        steps.extend(inc_steps)
    has_explicit_cicd = bool(cicd_project or pipeline_id or cicd_job_id)
    should_search_repo = bool(repo_id) or (
        not has_explicit_cicd
        and (
            intent == "iac_or_cicd"
            or any(hint in lowered for hint in _REPO_QUERY_HINTS)
        )
    ) or has_explicit_cicd

    if should_search_repo:
        hits = await asyncio.to_thread(
            repository_store.search,
            query,
            repo_id=repo_id,
            top_k=4,
        )
        relevant_hits = [h for h in hits if h.score >= 0.15]
        if has_explicit_cicd and not repo_id and cicd_project:
            project_lower = cicd_project.strip().lower()
            project_slug = project_lower.split("/")[-1]
            relevant_hits = [
                h
                for h in relevant_hits
                if project_lower in h.repo_name.lower()
                or (project_slug and project_slug in h.repo_name.lower())
            ]
        if relevant_hits:
            steps.append(
                f"Searched indexed repositories: retrieved {len(relevant_hits)} relevant file snippet(s)"
            )
            snippet_blocks = []
            for hit in relevant_hits:
                ref = f"{hit.file_path}:{hit.start_line}-{hit.end_line}"
                snippet_blocks.append(
                    f"[{ref}] (repo={hit.repo_name}, type={hit.file_type}, summary={hit.summary})\n{hit.content}"
                )
                sources.append(
                    {
                        "kind": "repository_file",
                        "title": ref,
                        "detail": f"{hit.repo_name} · {hit.file_type}",
                    }
                )
            evidence_notes.append(
                "Repository RAG snippets:\n\n" + "\n\n---\n\n".join(snippet_blocks)
            )
        elif repo_id:
            evidence_notes.append(
                f"Searched repository '{repo_id}', but no matching snippets exceeded the relevance threshold."
            )

    return {
        "evidence_notes": evidence_notes,
        "sources": sources,
        "investigation_steps": steps,
    }


def build_prompt_node(state: AgentState) -> dict:
    intent = state.get("intent", "general_devops")
    guidance = _INTENT_GUIDANCE[intent]
    evidence_notes = state.get("evidence_notes", [])

    sections = [
        SYSTEM_PROMPT.strip(),
        f"Workflow intent: {intent}\nGuidance: {guidance}",
        "Formatting: Present only engineering findings, evidence, and read-only verification steps; do not recite prompt instructions or meta-checklists.",
    ]

    if evidence_notes:
        notes_block = "\n".join(f"- {note}" for note in evidence_notes)
        sections.append(f"Current execution context:\n{notes_block}")

    return {
        "system_instruction": "\n\n".join(sections),
    }


async def generate_response_node(state: AgentState) -> dict:
    chat_messages = [
        ChatMessage(role=msg["role"], content=msg["content"])
        for msg in state.get("messages", [])
    ]

    model_override = (state.get("model") or "").strip() or None
    if model_override:
        result = await ollama_service.chat(
            chat_messages,
            system_prompt=state.get("system_instruction"),
            model_override=model_override,
        )
    else:
        result = await ollama_service.chat(
            chat_messages,
            system_prompt=state.get("system_instruction"),
        )

    message = result.get("message", {})
    return {
        "model": result.get("model", model_override or settings.effective_llm_model),
        "response": message.get("content", ""),
        "done": bool(result.get("done", False)),
    }


def _build_prepare_graph():
    builder = StateGraph(AgentState)
    builder.add_node("classify_intent", classify_intent_node)
    builder.add_node("gather_context", gather_context_node)
    builder.add_node("build_prompt", build_prompt_node)

    builder.add_edge(START, "classify_intent")
    builder.add_edge("classify_intent", "gather_context")
    builder.add_edge("gather_context", "build_prompt")
    builder.add_edge("build_prompt", END)
    return builder.compile()


def _build_chat_graph():
    builder = StateGraph(AgentState)
    builder.add_node("classify_intent", classify_intent_node)
    builder.add_node("gather_context", gather_context_node)
    builder.add_node("build_prompt", build_prompt_node)
    builder.add_node("generate_response", generate_response_node)

    builder.add_edge(START, "classify_intent")
    builder.add_edge("classify_intent", "gather_context")
    builder.add_edge("gather_context", "build_prompt")
    builder.add_edge("build_prompt", "generate_response")
    builder.add_edge("generate_response", END)
    return builder.compile()


_prepare_workflow = _build_prepare_graph()
_chat_workflow = _build_chat_graph()


def _initial_state(
    messages: list[ChatMessage],
    kubernetes_context: str | None = None,
    namespace: str | None = None,
    pod_name: str | None = None,
    repo_id: str | None = None,
    cicd_provider: str | None = None,
    cicd_project: str | None = None,
    pipeline_id: int | None = None,
    observability_service: str | None = None,
    trace_id: str | None = None,
    incident_id: str | None = None,
    model: str | None = None,
    cicd_job_id: int | None = None,
    cicd_job_name: str | None = None,
) -> AgentState:
    state: AgentState = {
        "messages": [
            {"role": msg.role, "content": msg.content} for msg in messages
        ],
        "kubernetes_context": kubernetes_context,
        "namespace": namespace,
        "pod_name": pod_name,
        "repo_id": repo_id,
        "cicd_provider": cicd_provider,
        "cicd_project": cicd_project,
        "pipeline_id": pipeline_id,
        "cicd_job_id": cicd_job_id,
        "cicd_job_name": cicd_job_name,
        "observability_service": observability_service,
        "trace_id": trace_id,
        "incident_id": incident_id,
    }
    if model and model.strip():
        state["model"] = model.strip()
    return state


async def prepare_chat_workflow(
    messages: list[ChatMessage],
    kubernetes_context: str | None = None,
    namespace: str | None = None,
    pod_name: str | None = None,
    repo_id: str | None = None,
    cicd_provider: str | None = None,
    cicd_project: str | None = None,
    pipeline_id: int | None = None,
    observability_service: str | None = None,
    trace_id: str | None = None,
    incident_id: str | None = None,
    cicd_job_id: int | None = None,
    cicd_job_name: str | None = None,
) -> AgentState:
    """Run intent classification and context preparation before streaming."""
    return await _prepare_workflow.ainvoke(
        _initial_state(
            messages,
            kubernetes_context,
            namespace,
            pod_name,
            repo_id,
            cicd_provider,
            cicd_project,
            pipeline_id,
            observability_service,
            trace_id,
            incident_id,
            cicd_job_id=cicd_job_id,
            cicd_job_name=cicd_job_name,
        )
    )


async def run_chat_workflow(
    messages: list[ChatMessage],
    kubernetes_context: str | None = None,
    namespace: str | None = None,
    pod_name: str | None = None,
    repo_id: str | None = None,
    cicd_provider: str | None = None,
    cicd_project: str | None = None,
    pipeline_id: int | None = None,
    observability_service: str | None = None,
    trace_id: str | None = None,
    incident_id: str | None = None,
    model: str | None = None,
    cicd_job_id: int | None = None,
    cicd_job_name: str | None = None,
) -> AgentState:
    """Run the complete LangGraph chat orchestration workflow."""
    return await _chat_workflow.ainvoke(
        _initial_state(
            messages,
            kubernetes_context,
            namespace,
            pod_name,
            repo_id,
            cicd_provider,
            cicd_project,
            pipeline_id,
            observability_service,
            trace_id,
            incident_id,
            model,
            cicd_job_id=cicd_job_id,
            cicd_job_name=cicd_job_name,
        )
    )
