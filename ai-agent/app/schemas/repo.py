from pydantic import BaseModel, Field


class IngestRepoRequest(BaseModel):
    path: str = Field(min_length=1, max_length=1024)
    name: str | None = Field(default=None, max_length=128)
    branch: str | None = Field(default=None, max_length=128)


class RepoSummaryResponse(BaseModel):
    repo_id: str
    name: str
    path: str
    source_url: str | None = None
    is_remote: bool = False
    git_branch: str | None = None
    git_commit: str | None = None
    file_count: int
    chunk_count: int
    file_type_counts: dict[str, int] = Field(default_factory=dict)
    embedding_provider: str
    indexed_at: str


class RepoFileResponse(BaseModel):
    relative_path: str
    file_type: str
    summary: str
    line_count: int
    chunk_count: int
    metadata: dict[str, str] = Field(default_factory=dict)


class RepoFilesListResponse(BaseModel):
    repo_id: str
    name: str
    files: list[RepoFileResponse]


class RepoSearchRequest(BaseModel):
    query: str = Field(min_length=1, max_length=1000)
    repo_id: str | None = Field(default=None, max_length=128)
    file_type: str | None = Field(default=None, max_length=32)
    top_k: int = Field(default=6, ge=1, le=25)


class RepoSearchHitResponse(BaseModel):
    repo_id: str
    repo_name: str
    file_path: str
    file_type: str
    start_line: int
    end_line: int
    score: float
    summary: str
    content: str


class RepoSearchResponse(BaseModel):
    query: str
    hits: list[RepoSearchHitResponse]
