const AI_API_BASE_URL = import.meta.env.VITE_API_BASE_URL || "/ai-api";

export interface AiModelInfo {
    name: string;
    size?: number | null;
    parameter_size?: string | null;
    quantization_level?: string | null;
}

export interface AiModelsResponse {
    models: AiModelInfo[];
    configured_model: string;
    configured_model_available: boolean;
    provider?: string;
}

export interface AiModelSwitchResponse {
    model: string;
    provider: string;
    persisted: boolean;
    persisted_to?: string | null;
    available_models: string[];
}

export interface AiHealthResponse {
    status: "ready" | "degraded";
    provider?: string;
    ollama_reachable: boolean;
    ollama_base_url: string;
    configured_model: string;
    configured_model_available: boolean;
    available_models: string[];
    devops_engine_reachable?: boolean;
    devops_engine_url?: string;
    error?: string | null;
}

export interface AiChatMessage {
    role: "user" | "assistant";
    content: string;
}

export interface AiSourceReference {
    kind: string;
    title: string;
    detail?: string | null;
}

export interface AiChatResponse {
    model: string;
    response: string;
    done: boolean;
    intent?: string | null;
    sources?: AiSourceReference[];
    investigation_steps?: string[];
}

export interface AiStreamMetadata {
    intent?: string | null;
    sources?: AiSourceReference[];
    investigation_steps?: string[];
}

export interface AiStreamChunk {
    model: string;
    delta: string;
    done: boolean;
}

export interface StreamAiChatOptions {
    signal?: AbortSignal;
    kubernetesContext?: string;
    namespace?: string;
    podName?: string;
    repoId?: string;
    cicdProvider?: string;
    cicdProject?: string;
    pipelineId?: number;
    cicdJobId?: number;
    cicdJobName?: string;
    observabilityService?: string;
    traceId?: string;
    incidentId?: string;
    onMetadata?: (metadata: AiStreamMetadata) => void;
    onThinking?: (chunk: AiStreamChunk) => void;
    onChunk: (chunk: AiStreamChunk) => void;
    onDone?: (payload: {
        model: string;
        done: boolean;
        intent?: string | null;
        sources?: AiSourceReference[];
        investigation_steps?: string[];
    }) => void;
}

export async function aiRequest<T>(
    endpoint: string,
    init?: RequestInit,
): Promise<T> {
    const response = await fetch(`${AI_API_BASE_URL}${endpoint}`, init);

    if (!response.ok) {
        throw new Error(await parseApiError(response));
    }

    return response.json() as Promise<T>;
}

export function getAiHealth(): Promise<AiHealthResponse> {
    return aiRequest<AiHealthResponse>("/api/v1/ai/health");
}

export function getAiModels(): Promise<AiModelsResponse> {
    return aiRequest<AiModelsResponse>("/api/v1/ai/models");
}

export function switchAiModel(
    model: string,
    persist = true,
): Promise<AiModelSwitchResponse> {
    return aiRequest<AiModelSwitchResponse>("/api/v1/ai/model", {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
        },
        body: JSON.stringify({ model, persist }),
    });
}

export function sendAiChat(
    messages: AiChatMessage[],
    options?: {
        kubernetesContext?: string;
        namespace?: string;
        podName?: string;
        repoId?: string;
        cicdProvider?: string;
        cicdProject?: string;
        pipelineId?: number;
        cicdJobId?: number;
        cicdJobName?: string;
        observabilityService?: string;
        traceId?: string;
        incidentId?: string;
    },
): Promise<AiChatResponse> {
    return aiRequest<AiChatResponse>("/api/v1/ai/chat", {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
        },
        body: JSON.stringify({
            messages,
            kubernetes_context: options?.kubernetesContext || undefined,
            namespace: options?.namespace || undefined,
            pod_name: options?.podName || undefined,
            repo_id: options?.repoId || undefined,
            cicd_provider: options?.cicdProvider || undefined,
            cicd_project: options?.cicdProject || undefined,
            pipeline_id: options?.pipelineId || undefined,
            cicd_job_id: options?.cicdJobId || undefined,
            cicd_job_name: options?.cicdJobName || undefined,
            observability_service: options?.observabilityService || undefined,
            trace_id: options?.traceId || undefined,
            incident_id: options?.incidentId || undefined,
        }),
    });
}

async function parseApiError(response: Response): Promise<string> {
    let message = `Request failed with status ${response.status}`;

    try {
        const errorData = (await response.json()) as { detail?: string };
        if (errorData.detail) {
            message = errorData.detail;
        }
    } catch {
        // Keep HTTP status message if response isn't JSON.
    }

    return message;
}

export async function streamAiChat(
    messages: AiChatMessage[],
    options: StreamAiChatOptions,
): Promise<void> {
    const response = await fetch(`${AI_API_BASE_URL}/api/v1/ai/chat/stream`, {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
            Accept: "text/event-stream",
        },
        body: JSON.stringify({
            messages,
            kubernetes_context: options.kubernetesContext || undefined,
            namespace: options.namespace || undefined,
            pod_name: options.podName || undefined,
            repo_id: options.repoId || undefined,
            cicd_provider: options.cicdProvider || undefined,
            cicd_project: options.cicdProject || undefined,
            pipeline_id: options.pipelineId || undefined,
            cicd_job_id: options.cicdJobId || undefined,
            cicd_job_name: options.cicdJobName || undefined,
            observability_service: options.observabilityService || undefined,
            trace_id: options.traceId || undefined,
            incident_id: options.incidentId || undefined,
        }),
        signal: options.signal,
    });

    if (!response.ok) {
        throw new Error(await parseApiError(response));
    }

    if (!response.body) {
        throw new Error("Streaming response body is unavailable.");
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";

    const processEventBlock = (block: string) => {
        const lines = block.split(/\r?\n/);
        let eventName = "message";
        const dataLines: string[] = [];

        for (const line of lines) {
            if (line.startsWith("event:")) {
                eventName = line.slice(6).trim();
            } else if (line.startsWith("data:")) {
                dataLines.push(line.slice(5).trimStart());
            }
        }

        if (dataLines.length === 0) return;
        const payload = JSON.parse(dataLines.join("\n")) as Record<
            string,
            unknown
        >;

        if (eventName === "metadata") {
            options.onMetadata?.({
                intent: (payload.intent as string | null | undefined) ?? null,
                sources:
                    (payload.sources as AiSourceReference[] | undefined) ?? [],
                investigation_steps:
                    (payload.investigation_steps as string[] | undefined) ?? [],
            });
        } else if (eventName === "thinking") {
            options.onThinking?.({
                model: String(payload.model ?? ""),
                delta: String(payload.delta ?? ""),
                done: false,
            });
        } else if (eventName === "chunk") {
            options.onChunk({
                model: String(payload.model ?? ""),
                delta: String(payload.delta ?? ""),
                done: Boolean(payload.done),
            });
        } else if (eventName === "done") {
            options.onDone?.({
                model: String(payload.model ?? ""),
                done: true,
                intent: (payload.intent as string | null | undefined) ?? null,
                sources:
                    (payload.sources as AiSourceReference[] | undefined) ?? [],
                investigation_steps:
                    (payload.investigation_steps as string[] | undefined) ?? [],
            });
        } else if (eventName === "error") {
            throw new Error(
                String(
                    payload.detail ??
                        "Streaming response from Ollama was interrupted.",
                ),
            );
        }
    };

    try {
        while (true) {
            const { value, done } = await reader.read();
            if (done) break;

            buffer += decoder.decode(value, { stream: true });

            const blocks = buffer.split(/\r?\n\r?\n/);
            buffer = blocks.pop() ?? "";

            for (const block of blocks) {
                if (block.trim()) {
                    processEventBlock(block);
                }
            }
        }

        buffer += decoder.decode();
        if (buffer.trim()) {
            processEventBlock(buffer);
        }
    } finally {
        reader.releaseLock();
    }
}
