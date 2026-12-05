import asyncio
from dataclasses import asdict

from fastapi import APIRouter, Depends, HTTPException, Query, status

from app.core.security import require_role
from app.rag.store import RepositoryRecord, repository_store
from app.schemas.repo import (
    IngestRepoRequest,
    RepoFileResponse,
    RepoFilesListResponse,
    RepoSearchHitResponse,
    RepoSearchRequest,
    RepoSearchResponse,
    RepoSummaryResponse,
)

router = APIRouter(
    prefix="/repos",
    tags=["Repository Intelligence"],
)


def _to_summary(record: RepositoryRecord) -> RepoSummaryResponse:
    return RepoSummaryResponse(
        repo_id=record.repo_id,
        name=record.name,
        path=record.path,
        source_url=record.source_url,
        is_remote=record.is_remote,
        git_branch=record.git_branch,
        git_commit=record.git_commit,
        file_count=record.file_count,
        chunk_count=record.chunk_count,
        file_type_counts=record.file_type_counts,
        embedding_provider=record.embedding_provider,
        indexed_at=record.indexed_at,
    )


@router.get("", response_model=list[RepoSummaryResponse], dependencies=[Depends(require_role("viewer"))])
async def list_repositories():
    records = await asyncio.to_thread(repository_store.list_repositories)
    return [_to_summary(rec) for rec in records]


@router.post("/ingest", response_model=RepoSummaryResponse, dependencies=[Depends(require_role("admin"))])
async def ingest_repository(request: IngestRepoRequest):
    try:
        record = await asyncio.to_thread(
            repository_store.ingest_repository,
            request.path,
            request.name,
            request.branch,
        )
        return _to_summary(record)
    except ValueError as exc:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=str(exc),
        )


@router.get("/{repo_id}/files", response_model=RepoFilesListResponse)
async def list_repository_files(
    repo_id: str,
    file_type: str | None = Query(default=None),
):
    record = await asyncio.to_thread(repository_store.get_repository, repo_id)
    if record is None:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Repository '{repo_id}' was not found.",
        )

    files = record.files
    if file_type:
        files = [f for f in files if f.file_type == file_type]

    return RepoFilesListResponse(
        repo_id=record.repo_id,
        name=record.name,
        files=[RepoFileResponse(**asdict(f)) for f in files],
    )


@router.post("/search", response_model=RepoSearchResponse, dependencies=[Depends(require_role("viewer"))])
async def search_repositories(request: RepoSearchRequest):
    hits = await asyncio.to_thread(
        repository_store.search,
        request.query,
        repo_id=request.repo_id,
        file_type=request.file_type,
        top_k=request.top_k,
    )
    return RepoSearchResponse(
        query=request.query,
        hits=[RepoSearchHitResponse(**asdict(hit)) for hit in hits],
    )


@router.delete("/{repo_id}", dependencies=[Depends(require_role("admin"))])
async def delete_repository(repo_id: str):
    deleted = await asyncio.to_thread(
        repository_store.delete_repository, repo_id
    )
    if not deleted:
        raise HTTPException(
            status_code=status.HTTP_404_NOT_FOUND,
            detail=f"Repository '{repo_id}' was not found.",
        )
    return {"deleted": True, "repo_id": repo_id}
