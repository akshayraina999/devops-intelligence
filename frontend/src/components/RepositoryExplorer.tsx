import { useCallback, useEffect, useMemo, useState } from "react";
import type { FormEvent } from "react";
import {
  Bot,
  FileCode2,
  FolderGit2,
  LoaderCircle,
  RefreshCw,
  Search,
  Trash2,
} from "lucide-react";

import {
  deleteRepository,
  ingestRepository,
  listRepositories,
  listRepositoryFiles,
  searchRepositories,
  type RepoFileRecord,
  type RepoSearchHit,
  type RepoSummary,
} from "../services/repoApi";
import {
  InlineAiAnalysis,
  type InlineAnalysisTarget,
} from "./InlineAiAnalysis";
import { StateNotice } from "./ui";

type RepoTab = "search" | "files";

const FILE_TYPES = [
  "all",
  "dockerfile",
  "kubernetes",
  "helm",
  "terraform",
  "code",
  "config",
  "docs",
] as const;

interface RepositoryExplorerProps {
  onAskRepoQuestion?: (params: { repoId?: string; question: string }) => void;
  onOpenSettings?: () => void;
}

function isAuthRelatedRepoError(message: string): boolean {
  const lower = message.toLowerCase();
  return (
    lower.includes("settings") ||
    lower.includes("authentication") ||
    lower.includes("credentials") ||
    lower.includes("token") ||
    lower.includes("permission") ||
    lower.includes("401") ||
    lower.includes("403")
  );
}

const iconProps = { size: 16, strokeWidth: 1.5 } as const;

export function RepositoryExplorer({
  onAskRepoQuestion,
  onOpenSettings,
}: RepositoryExplorerProps) {
  const [repos, setRepos] = useState<RepoSummary[]>([]);
  const [selectedRepoId, setSelectedRepoId] = useState<string>("");
  const [activeTab, setActiveTab] = useState<RepoTab>("search");

  const [repoPathInput, setRepoPathInput] = useState(
    "/Users/akshayraina/Workspace/devops-intelligence",
  );
  const [repoNameInput, setRepoNameInput] = useState("");
  const [repoBranchInput, setRepoBranchInput] = useState("");
  const [ingesting, setIngesting] = useState(false);

  const [loadingRepos, setLoadingRepos] = useState(true);
  const [error, setError] = useState("");

  const [files, setFiles] = useState<RepoFileRecord[]>([]);
  const [loadingFiles, setLoadingFiles] = useState(false);
  const [fileTypeFilter, setFileTypeFilter] = useState<string>("all");
  const [fileSearch, setFileSearch] = useState("");

  const [searchQuery, setSearchQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const [searchHits, setSearchHits] = useState<RepoSearchHit[] | null>(null);
  const [inlineTarget, setInlineTarget] = useState<InlineAnalysisTarget | null>(
    null,
  );

  const loadRepos = useCallback(async () => {
    setLoadingRepos(true);
    try {
      const data = await listRepositories();
      setRepos(data);
      setSelectedRepoId((current) => {
        if (current && data.some((r) => r.repo_id === current)) {
          return current;
        }
        return data[0]?.repo_id ?? "";
      });
      setError("");
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Unable to load ingested repositories",
      );
    } finally {
      setLoadingRepos(false);
    }
  }, []);

  useEffect(() => {
    loadRepos();
  }, [loadRepos]);

  const loadFilesForRepo = useCallback(async (repoId: string) => {
    if (!repoId) {
      setFiles([]);
      return;
    }
    setLoadingFiles(true);
    try {
      const data = await listRepositoryFiles(repoId);
      setFiles(data.files);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Unable to load repository files",
      );
    } finally {
      setLoadingFiles(false);
    }
  }, []);

  useEffect(() => {
    loadFilesForRepo(selectedRepoId);
  }, [selectedRepoId, loadFilesForRepo]);

  async function handleIngest(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const trimmedPath = repoPathInput.trim();
    if (!trimmedPath || ingesting) return;

    setIngesting(true);
    setError("");
    try {
      const summary = await ingestRepository(
        trimmedPath,
        repoNameInput,
        repoBranchInput,
      );
      await loadRepos();
      setSelectedRepoId(summary.repo_id);
      await loadFilesForRepo(summary.repo_id);
      setRepoNameInput("");
      setRepoBranchInput("");
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Repository ingestion failed",
      );
    } finally {
      setIngesting(false);
    }
  }

  async function handleReindex(repo: RepoSummary) {
    if (ingesting) return;
    setIngesting(true);
    setError("");
    try {
      await ingestRepository(
        repo.source_url || repo.path,
        repo.name,
        repo.git_branch || undefined,
      );
      await loadRepos();
      if (selectedRepoId === repo.repo_id) {
        await loadFilesForRepo(repo.repo_id);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : "Re-indexing failed");
    } finally {
      setIngesting(false);
    }
  }

  async function handleDelete(repoId: string) {
    setError("");
    try {
      await deleteRepository(repoId);
      setSearchHits(null);
      await loadRepos();
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : "Failed to remove repository from index",
      );
    }
  }

  async function handleSearch(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const cleaned = searchQuery.trim();
    if (!cleaned || searching) return;

    setSearching(true);
    setError("");
    try {
      const data = await searchRepositories(cleaned, {
        repoId: selectedRepoId || undefined,
        fileType: fileTypeFilter !== "all" ? fileTypeFilter : undefined,
        topK: 10,
      });
      setSearchHits(data.hits);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Semantic search failed",
      );
    } finally {
      setSearching(false);
    }
  }

  const selectedRepo = useMemo(
    () => repos.find((r) => r.repo_id === selectedRepoId) ?? null,
    [repos, selectedRepoId],
  );

  const filteredFiles = useMemo(() => {
    const q = fileSearch.trim().toLowerCase();
    return files.filter((file) => {
      if (fileTypeFilter !== "all" && file.file_type !== fileTypeFilter) {
        return false;
      }
      if (!q) return true;
      return (
        file.relative_path.toLowerCase().includes(q) ||
        file.summary.toLowerCase().includes(q)
      );
    });
  }, [files, fileTypeFilter, fileSearch]);

  return (
    <div className="explorer">
      <div className="page-head">
        <div>
          <h1>Repository Explorer</h1>
          <p>
            Ingest local repositories or remote Git URLs (public or private),
            parse Dockerfiles, Kubernetes YAML, Helm charts, and Terraform, and
            run semantic RAG search.
          </p>
        </div>

        <div className="page-head-actions">
          <button
            type="button"
            className="secondary"
            onClick={loadRepos}
            disabled={loadingRepos || ingesting}
          >
            <RefreshCw {...iconProps} />
            Refresh
          </button>
        </div>
      </div>

      {error && (
        <StateNotice
          variant="error"
          action={
            onOpenSettings && isAuthRelatedRepoError(error) ? (
              <button
                type="button"
                className="table-action"
                onClick={onOpenSettings}
              >
                Open Settings
              </button>
            ) : undefined
          }
        >
          {error}
        </StateNotice>
      )}

      <section className="panel repo-ingest-panel">
        <h2>Ingest local or remote Git repository</h2>
        <form className="repo-ingest-form" onSubmit={handleIngest}>
          <input
            type="text"
            value={repoPathInput}
            onChange={(event) => setRepoPathInput(event.target.value)}
            placeholder="/path/to/repo or https://github.com/org/repo.git"
            aria-label="Repository path or Git URL"
            disabled={ingesting}
          />
          <input
            type="text"
            value={repoNameInput}
            onChange={(event) => setRepoNameInput(event.target.value)}
            placeholder="Optional display name"
            aria-label="Repository display name"
            disabled={ingesting}
          />
          <input
            type="text"
            value={repoBranchInput}
            onChange={(event) => setRepoBranchInput(event.target.value)}
            placeholder="Optional branch"
            aria-label="Repository branch"
            disabled={ingesting}
          />
          <button
            type="submit"
            className="primary"
            disabled={!repoPathInput.trim() || ingesting}
          >
            {ingesting ? (
              <LoaderCircle {...iconProps} className="spin" />
            ) : (
              <FolderGit2 {...iconProps} />
            )}
            {ingesting ? "Indexing..." : "Index repository"}
          </button>
        </form>
      </section>

      {loadingRepos ? (
        <StateNotice variant="loading">
          Loading indexed repositories...
        </StateNotice>
      ) : repos.length === 0 ? (
        <StateNotice variant="empty" icon={<FolderGit2 {...iconProps} />}>
          <p>
            No repositories have been indexed yet. Enter a local repository path
            above (such as this workspace) to parse infrastructure files and
            build the ChromaDB vector index.
          </p>
        </StateNotice>
      ) : (
        <div className="repo-workspace">
          <aside className="panel repo-list-panel" aria-label="Indexed repositories">
            <div className="repo-list-head">
              <h2>Indexed repositories ({repos.length})</h2>
            </div>

            <div className="repo-cards">
              {repos.map((repo) => {
                const isSelected = repo.repo_id === selectedRepoId;
                return (
                  <div
                    key={repo.repo_id}
                    className={`repo-card ${isSelected ? "selected" : ""}`}
                    onClick={() => setSelectedRepoId(repo.repo_id)}
                    role="button"
                    tabIndex={0}
                    onKeyDown={(event) => {
                      if (event.key === "Enter" || event.key === " ") {
                        event.preventDefault();
                        setSelectedRepoId(repo.repo_id);
                      }
                    }}
                  >
                    <div className="repo-card-top">
                      <strong>{repo.name}</strong>
                      <span className="meta">
                        {repo.file_count} files · {repo.chunk_count} chunks
                      </span>
                    </div>
                    <span className="repo-card-path mono">
                      {repo.source_url || repo.path}
                    </span>
                    {(repo.is_remote || repo.git_branch || repo.git_commit) && (
                      <span className="meta">
                        {repo.is_remote ? "remote · " : ""}
                        git: {repo.git_branch || "HEAD"}
                        {repo.git_commit ? ` (${repo.git_commit})` : ""}
                      </span>
                    )}

                    <div className="repo-type-pills">
                      {Object.entries(repo.file_type_counts).map(
                        ([ftype, count]) => (
                          <span key={ftype} className="label-chip mono">
                            {ftype}: {count}
                          </span>
                        ),
                      )}
                    </div>

                    <div
                      className="repo-card-actions"
                      onClick={(event) => event.stopPropagation()}
                    >
                      <button
                        type="button"
                        className="table-action"
                        onClick={() => handleReindex(repo)}
                        disabled={ingesting}
                      >
                        <RefreshCw size={12} strokeWidth={1.75} />
                        Re-index
                      </button>
                      <button
                        type="button"
                        className="table-action"
                        onClick={() => handleDelete(repo.repo_id)}
                        disabled={ingesting}
                      >
                        <Trash2 size={12} strokeWidth={1.75} />
                        Remove
                      </button>
                      <button
                        type="button"
                        className="table-action"
                        onClick={() => {
                          setSelectedRepoId(repo.repo_id);
                          setInlineTarget({
                            key: `repo:${repo.repo_id}`,
                            title: `AI Analysis · ${repo.name}`,
                            subtitle: `${repo.file_count} files · ${repo.chunk_count} chunks`,
                            prompt: `Summarize the infrastructure and architecture of repository ${repo.name}.`,
                            options: { repoId: repo.repo_id },
                          });
                        }}
                      >
                        <Bot size={14} strokeWidth={1.5} />
                        Ask AI
                      </button>
                    </div>
                  </div>
                );
              })}
            </div>
          </aside>

          <section className="repo-main-panel">
            {inlineTarget && (
              <InlineAiAnalysis
                target={inlineTarget}
                onClose={() => setInlineTarget(null)}
                onOpenInCopilot={
                  onAskRepoQuestion
                    ? () =>
                        onAskRepoQuestion({
                          repoId: inlineTarget.options.repoId,
                          question: inlineTarget.prompt,
                        })
                    : undefined
                }
              />
            )}

            <div className="explorer-toolbar">
              <div className="explorer-tabs" role="tablist">
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === "search"}
                  className={`explorer-tab ${activeTab === "search" ? "active" : ""}`}
                  onClick={() => setActiveTab("search")}
                >
                  Semantic Search
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeTab === "files"}
                  className={`explorer-tab ${activeTab === "files" ? "active" : ""}`}
                  onClick={() => setActiveTab("files")}
                >
                  Parsed Files
                  <span className="tab-count">{files.length}</span>
                </button>
              </div>

              <div className="filter-pills" role="group" aria-label="File type filter">
                {FILE_TYPES.map((type) => (
                  <button
                    key={type}
                    type="button"
                    className={`filter-pill ${fileTypeFilter === type ? "active" : ""}`}
                    onClick={() => setFileTypeFilter(type)}
                  >
                    {type === "all" ? "All" : type}
                  </button>
                ))}
              </div>
            </div>

            {activeTab === "search" ? (
              <div className="repo-search-section">
                <form className="repo-search-form" onSubmit={handleSearch}>
                  <div className="explorer-search repo-search-input">
                    <Search {...iconProps} />
                    <input
                      type="search"
                      value={searchQuery}
                      onChange={(event) => setSearchQuery(event.target.value)}
                      placeholder={
                        selectedRepo
                          ? `Semantic search in ${selectedRepo.name} (e.g. Kubernetes client timeout, Dockerfile, Terraform)...`
                          : "Semantic search across indexed repositories..."
                      }
                      aria-label="Semantic search query"
                    />
                  </div>
                  <button
                    type="submit"
                    className="primary"
                    disabled={!searchQuery.trim() || searching}
                  >
                    {searching ? (
                      <LoaderCircle {...iconProps} className="spin" />
                    ) : (
                      <Search {...iconProps} />
                    )}
                    Search
                  </button>
                </form>

                {searchHits === null ? (
                  <div className="panel table-empty">
                    <p>
                      Run a semantic query to retrieve relevant source files,
                      Dockerfiles, Kubernetes manifests, Helm charts, or
                      Terraform blocks with exact line references.
                    </p>
                  </div>
                ) : searchHits.length === 0 ? (
                  <div className="panel table-empty">
                    <p>No matching snippets found for "{searchQuery}".</p>
                  </div>
                ) : (
                  <div className="repo-hits-list">
                    {searchHits.map((hit, index) => (
                      <div
                        key={`${hit.repo_id}-${hit.file_path}-${hit.start_line}-${index}`}
                        className="panel repo-hit-card"
                      >
                        <div className="repo-hit-head">
                          <div>
                            <strong className="mono">
                              {hit.file_path}:{hit.start_line}-{hit.end_line}
                            </strong>
                            <span className="cell-sub">{hit.summary}</span>
                          </div>
                          <div className="repo-hit-badges">
                            <span className="badge badge-neutral">
                              {hit.file_type}
                            </span>
                            <span className="badge badge-good">
                              {Math.round(hit.score * 100)}%
                            </span>
                            <button
                              type="button"
                              className="table-action"
                              onClick={() => {
                                setSelectedRepoId(hit.repo_id);
                                setInlineTarget({
                                  key: `hit:${hit.repo_id}:${hit.file_path}:${hit.start_line}-${hit.end_line}:${searchQuery}`,
                                  title: `AI Analysis · ${hit.file_path}:${hit.start_line}-${hit.end_line}`,
                                  subtitle: `${hit.repo_name} · ${hit.file_type}`,
                                  prompt: `Explain ${hit.file_path} (lines ${hit.start_line}-${hit.end_line}) regarding "${searchQuery}".`,
                                  options: { repoId: hit.repo_id },
                                });
                              }}
                            >
                              <Bot size={14} strokeWidth={1.5} />
                              Ask AI
                            </button>
                          </div>
                        </div>
                        <pre className="repo-hit-code mono">{hit.content}</pre>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ) : (
              <section className="panel table-panel">
                <div className="repo-files-filter-bar">
                  <div className="explorer-search">
                    <Search {...iconProps} />
                    <input
                      type="search"
                      value={fileSearch}
                      onChange={(event) => setFileSearch(event.target.value)}
                      placeholder="Filter parsed files..."
                      aria-label="Filter parsed files"
                    />
                  </div>
                </div>

                {loadingFiles ? (
                  <div className="explorer-loading">
                    <LoaderCircle {...iconProps} className="spin" />
                    <span>Loading parsed files...</span>
                  </div>
                ) : filteredFiles.length === 0 ? (
                  <div className="table-empty">
                    <p>No parsed files match the current filter.</p>
                  </div>
                ) : (
                  <div className="table-wrap">
                    <table className="data-table">
                      <thead>
                        <tr>
                          <th>File</th>
                          <th>Type</th>
                          <th>Extracted Summary</th>
                          <th>Lines</th>
                          <th>Chunks</th>
                        </tr>
                      </thead>
                      <tbody>
                        {filteredFiles.map((file) => (
                          <tr key={file.relative_path}>
                            <td>
                              <div className="node-name-cell">
                                <FileCode2 {...iconProps} />
                                <strong className="cell-primary mono">
                                  {file.relative_path}
                                </strong>
                              </div>
                            </td>
                            <td>
                              <span className="badge badge-neutral">
                                {file.file_type}
                              </span>
                            </td>
                            <td className="cell-muted">{file.summary}</td>
                            <td className="mono">{file.line_count}</td>
                            <td className="mono">{file.chunk_count}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            )}
          </section>
        </div>
      )}
    </div>
  );
}
