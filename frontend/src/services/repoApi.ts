import { aiRequest } from "./aiApi";

export interface RepoSummary {
    repo_id: string;
    name: string;
    path: string;
    source_url?: string;
    is_remote?: boolean;
    git_branch?: string | null;
    git_commit?: string | null;
    file_count: number;
    chunk_count: number;
    file_type_counts: Record<string, number>;
    embedding_provider: string;
    indexed_at: string;
}

export interface RepoFileRecord {
    relative_path: string;
    file_type: string;
    summary: string;
    line_count: number;
    chunk_count: number;
    metadata: Record<string, string>;
}

export interface RepoFilesResponse {
    repo_id: string;
    name: string;
    files: RepoFileRecord[];
}

export interface RepoSearchHit {
    repo_id: string;
    repo_name: string;
    file_path: string;
    file_type: string;
    start_line: number;
    end_line: number;
    score: number;
    summary: string;
    content: string;
}

export interface RepoSearchResponse {
    query: string;
    hits: RepoSearchHit[];
}

export function listRepositories(): Promise<RepoSummary[]> {
    return aiRequest<RepoSummary[]>("/api/v1/repos");
}

export function ingestRepository(
    path: string,
    name?: string,
    branch?: string,
): Promise<RepoSummary> {
    return aiRequest<RepoSummary>("/api/v1/repos/ingest", {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
        },
        body: JSON.stringify({
            path,
            name: name?.trim() || undefined,
            branch: branch?.trim() || undefined,
        }),
    });
}

export function listRepositoryFiles(
    repoId: string,
    fileType?: string,
): Promise<RepoFilesResponse> {
    const query = fileType
        ? `?file_type=${encodeURIComponent(fileType)}`
        : "";
    return aiRequest<RepoFilesResponse>(
        `/api/v1/repos/${encodeURIComponent(repoId)}/files${query}`,
    );
}

export function searchRepositories(
    query: string,
    options?: { repoId?: string; fileType?: string; topK?: number },
): Promise<RepoSearchResponse> {
    return aiRequest<RepoSearchResponse>("/api/v1/repos/search", {
        method: "POST",
        headers: {
            "Content-Type": "application/json",
        },
        body: JSON.stringify({
            query,
            repo_id: options?.repoId || undefined,
            file_type: options?.fileType || undefined,
            top_k: options?.topK ?? 8,
        }),
    });
}

export function deleteRepository(
    repoId: string,
): Promise<{ deleted: boolean; repo_id: string }> {
    return aiRequest<{ deleted: boolean; repo_id: string }>(
        `/api/v1/repos/${encodeURIComponent(repoId)}`,
        {
            method: "DELETE",
        },
    );
}
