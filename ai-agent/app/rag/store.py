from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
import hashlib
import json
from pathlib import Path
import re
import shutil
from typing import Callable

import chromadb

from app.core.config import settings
from app.core.credentials import git_credential_store
from app.rag.embeddings import (
    embed_texts_with_ollama,
    generate_embeddings,
    hash_embed_text,
)
from app.rag.git_remote import (
    clone_or_refresh_remote_repo,
    infer_provider_and_base_url,
    is_remote_git_url,
    sanitize_git_url,
)
from app.rag.parser import DocumentChunk, ParsedFile, get_git_metadata, scan_and_parse_repository

_SLUG_RE = re.compile(r"[^a-z0-9]+")


@dataclass
class RepositoryFileRecord:
    relative_path: str
    file_type: str
    summary: str
    line_count: int
    chunk_count: int
    metadata: dict[str, str] = field(default_factory=dict)


@dataclass
class RepositoryRecord:
    repo_id: str
    name: str
    path: str
    git_branch: str | None
    git_commit: str | None
    file_count: int
    chunk_count: int
    file_type_counts: dict[str, int]
    embedding_provider: str
    indexed_at: str
    source_url: str | None = None
    is_remote: bool = False
    local_clone_path: str | None = None
    files: list[RepositoryFileRecord] = field(default_factory=list)


@dataclass
class SearchHit:
    repo_id: str
    repo_name: str
    file_path: str
    file_type: str
    start_line: int
    end_line: int
    score: float
    summary: str
    content: str


def _make_repo_id(resolved_path: Path) -> str:
    slug = _SLUG_RE.sub("-", resolved_path.name.lower()).strip("-") or "repo"
    digest = hashlib.sha1(str(resolved_path).encode("utf-8")).hexdigest()[:8]
    return f"{slug[:32]}-{digest}"


def _make_remote_repo_id(clean_url: str, default_name: str) -> str:
    slug = _SLUG_RE.sub("-", default_name.lower()).strip("-") or "repo"
    digest = hashlib.sha1(clean_url.encode("utf-8")).hexdigest()[:8]
    return f"{slug[:32]}-{digest}"


def _collection_name(repo_id: str) -> str:
    # Chroma collection names must be 3-63 chars of [a-zA-Z0-9_-].
    safe = re.sub(r"[^a-zA-Z0-9_-]", "-", repo_id)
    return f"repo_{safe}"[:63]


class RepositoryVectorStore:
    """Persistent ChromaDB-backed repository index and semantic search service."""

    def __init__(
        self,
        persist_dir: str | Path | None = None,
        embed_fn: Callable[[list[str]], tuple[list[list[float]], str]] | None = None,
        repos_dir: str | Path | None = None,
        credential_store=None,
    ):
        base_dir = Path(persist_dir or settings.chroma_persist_dir)
        if not base_dir.is_absolute():
            base_dir = Path(__file__).resolve().parents[2] / base_dir
        self.persist_dir = base_dir
        self.manifest_path = self.persist_dir / "repositories.json"

        clone_base = Path(repos_dir or settings.git_repos_dir)
        if not clone_base.is_absolute():
            clone_base = Path(__file__).resolve().parents[2] / clone_base
        self.repos_dir = clone_base

        self._embed_fn = embed_fn or generate_embeddings
        self._credential_store = credential_store or git_credential_store
        self._client: chromadb.ClientAPI | None = None

    def _get_client(self) -> chromadb.ClientAPI:
        if self._client is None:
            self.persist_dir.mkdir(parents=True, exist_ok=True)
            self._client = chromadb.PersistentClient(path=str(self.persist_dir))
        return self._client

    def _load_manifest(self) -> dict[str, RepositoryRecord]:
        if not self.manifest_path.exists():
            return {}
        try:
            raw = json.loads(self.manifest_path.read_text(encoding="utf-8"))
        except (OSError, json.JSONDecodeError):
            return {}

        records: dict[str, RepositoryRecord] = {}
        for repo_id, entry in raw.items():
            files = [
                RepositoryFileRecord(**f) for f in entry.get("files", [])
            ]
            records[repo_id] = RepositoryRecord(
                repo_id=entry["repo_id"],
                name=entry["name"],
                path=entry["path"],
                source_url=entry.get("source_url"),
                is_remote=bool(entry.get("is_remote", False)),
                local_clone_path=entry.get("local_clone_path"),
                git_branch=entry.get("git_branch"),
                git_commit=entry.get("git_commit"),
                file_count=entry.get("file_count", len(files)),
                chunk_count=entry.get("chunk_count", 0),
                file_type_counts=entry.get("file_type_counts", {}),
                embedding_provider=entry.get("embedding_provider", "local:hash-384"),
                indexed_at=entry.get("indexed_at", ""),
                files=files,
            )
        return records

    def _save_manifest(self, records: dict[str, RepositoryRecord]) -> None:
        self.persist_dir.mkdir(parents=True, exist_ok=True)
        payload = {repo_id: asdict(rec) for repo_id, rec in records.items()}
        self.manifest_path.write_text(
            json.dumps(payload, indent=2),
            encoding="utf-8",
        )

    def ingest_repository(
        self, repo_path: str, name: str | None = None, branch: str | None = None
    ) -> RepositoryRecord:
        is_remote = is_remote_git_url(repo_path)
        source_url: str | None = None
        local_clone_path: str | None = None

        if is_remote:
            clean_url = sanitize_git_url(repo_path)
            _, _, inferred_name = infer_provider_and_base_url(clean_url)
            repo_id = _make_remote_repo_id(clean_url, inferred_name)
            repo_name = (name or "").strip() or inferred_name
            target_dir = self.repos_dir / repo_id
            resolved = clone_or_refresh_remote_repo(
                clean_url,
                target_dir,
                branch=branch,
                credential_store=self._credential_store,
            )
            source_url = clean_url
            local_clone_path = str(resolved)
        else:
            resolved = Path(repo_path).expanduser().resolve()
            if not resolved.exists() or not resolved.is_dir():
                raise ValueError(f"Repository directory does not exist: {repo_path}")
            repo_id = _make_repo_id(resolved)
            repo_name = (name or "").strip() or resolved.name

        detected_branch, commit = get_git_metadata(resolved)
        effective_branch = detected_branch or (branch.strip() if branch else None)

        parsed_files, type_counts = scan_and_parse_repository(repo_id, resolved)
        if not parsed_files:
            raise ValueError(
                f"No supported source or configuration files were found in {resolved}"
            )

        all_chunks: list[DocumentChunk] = []
        file_records: list[RepositoryFileRecord] = []
        for pf in parsed_files:
            all_chunks.extend(pf.chunks)
            file_records.append(
                RepositoryFileRecord(
                    relative_path=pf.relative_path,
                    file_type=pf.file_type,
                    summary=pf.summary,
                    line_count=pf.line_count,
                    chunk_count=len(pf.chunks),
                    metadata=pf.metadata,
                )
            )

        texts_to_embed = [
            f"File: {c.file_path}\nType: {c.file_type}\nSummary: {c.summary}\n\n{c.content}"
            for c in all_chunks
        ]
        vectors, provider = self._embed_fn(texts_to_embed)

        client = self._get_client()
        col_name = _collection_name(repo_id)
        try:
            client.delete_collection(name=col_name)
        except Exception:
            pass

        collection = client.create_collection(
            name=col_name,
            metadata={"hnsw:space": "cosine", "embedding_provider": provider},
        )

        # Upsert in batches for large repositories.
        for start in range(0, len(all_chunks), 100):
            batch_chunks = all_chunks[start : start + 100]
            batch_vecs = vectors[start : start + 100]
            collection.add(
                ids=[c.chunk_id for c in batch_chunks],
                embeddings=batch_vecs,
                documents=[c.content for c in batch_chunks],
                metadatas=[
                    {
                        "repo_id": repo_id,
                        "repo_name": repo_name,
                        "file_path": c.file_path,
                        "file_type": c.file_type,
                        "start_line": c.start_line,
                        "end_line": c.end_line,
                        "summary": c.summary,
                    }
                    for c in batch_chunks
                ],
            )

        record = RepositoryRecord(
            repo_id=repo_id,
            name=repo_name,
            path=source_url or str(resolved),
            source_url=source_url,
            is_remote=is_remote,
            local_clone_path=local_clone_path,
            git_branch=effective_branch,
            git_commit=commit,
            file_count=len(file_records),
            chunk_count=len(all_chunks),
            file_type_counts=type_counts,
            embedding_provider=provider,
            indexed_at=datetime.now(timezone.utc).isoformat(),
            files=file_records,
        )

        manifest = self._load_manifest()
        manifest[repo_id] = record
        self._save_manifest(manifest)

        return record

    def list_repositories(self) -> list[RepositoryRecord]:
        manifest = self._load_manifest()
        return sorted(
            manifest.values(),
            key=lambda r: r.indexed_at,
            reverse=True,
        )

    def get_repository(self, repo_id: str) -> RepositoryRecord | None:
        return self._load_manifest().get(repo_id)

    def delete_repository(self, repo_id: str) -> bool:
        manifest = self._load_manifest()
        if repo_id not in manifest:
            return False

        record = manifest[repo_id]
        client = self._get_client()
        try:
            client.delete_collection(name=_collection_name(repo_id))
        except Exception:
            pass

        if record.is_remote and record.local_clone_path:
            clone_path = Path(record.local_clone_path).resolve()
            try:
                if clone_path.is_relative_to(self.repos_dir.resolve()):
                    shutil.rmtree(clone_path, ignore_errors=True)
            except OSError:
                pass

        del manifest[repo_id]
        self._save_manifest(manifest)
        return True

    def search(
        self,
        query: str,
        *,
        repo_id: str | None = None,
        file_type: str | None = None,
        top_k: int = 6,
    ) -> list[SearchHit]:
        cleaned_query = query.strip()
        if not cleaned_query:
            return []

        manifest = self._load_manifest()
        if not manifest:
            return []

        if repo_id:
            target_repos = [manifest[repo_id]] if repo_id in manifest else []
        else:
            target_repos = list(manifest.values())

        if not target_repos:
            return []

        client = self._get_client()
        hits: list[SearchHit] = []
        query_terms = [
            t for t in re.findall(r"[a-z0-9_./:-]+", cleaned_query.lower()) if len(t) >= 2
        ]

        for repo in target_repos:
            try:
                collection = client.get_collection(name=_collection_name(repo.repo_id))
            except Exception:
                continue

            total_in_col = collection.count()
            if total_in_col == 0:
                continue

            query_vec = self._embed_query_for_provider(
                cleaned_query, repo.embedding_provider
            )
            where_filter = {"file_type": file_type} if file_type else None
            n_results = min(max(top_k * 2, top_k), total_in_col)

            result = collection.query(
                query_embeddings=[query_vec],
                n_results=n_results,
                where=where_filter,
                include=["documents", "metadatas", "distances"],
            )

            docs = (result.get("documents") or [[]])[0]
            metas = (result.get("metadatas") or [[]])[0]
            dists = (result.get("distances") or [[]])[0]

            for doc, meta, dist in zip(docs, metas, dists):
                cosine_sim = max(0.0, 1.0 - float(dist))
                file_path = str(meta.get("file_path", ""))
                summary = str(meta.get("summary", ""))
                haystack = f"{file_path} {summary} {doc}".lower()

                # Small lexical boost for exact DevOps symbol/path matches.
                lexical_hits = sum(1 for term in query_terms if term in haystack)
                lexical_boost = (
                    0.18 * (lexical_hits / len(query_terms)) if query_terms else 0.0
                )
                score = round(min(1.0, cosine_sim + lexical_boost), 4)

                hits.append(
                    SearchHit(
                        repo_id=repo.repo_id,
                        repo_name=repo.name,
                        file_path=file_path,
                        file_type=str(meta.get("file_type", "code")),
                        start_line=int(meta.get("start_line", 1)),
                        end_line=int(meta.get("end_line", 1)),
                        score=score,
                        summary=summary,
                        content=doc,
                    )
                )

        hits.sort(key=lambda h: h.score, reverse=True)
        return hits[:top_k]

    def _embed_query_for_provider(
        self, query: str, provider: str
    ) -> list[float]:
        if provider.startswith("ollama:"):
            model = provider.split(":", 1)[1]
            try:
                vectors = embed_texts_with_ollama(
                    [query], model, settings.ollama_base_url
                )
                if vectors:
                    return vectors[0]
            except Exception:
                pass
        if self._embed_fn is not generate_embeddings:
            vectors, _ = self._embed_fn([query])
            return vectors[0]
        return hash_embed_text(query)


repository_store = RepositoryVectorStore()
