from dataclasses import dataclass, field
from pathlib import Path
import re
import subprocess
from typing import Literal

import yaml

RepoFileType = Literal[
    "dockerfile",
    "kubernetes",
    "helm",
    "terraform",
    "code",
    "config",
    "docs",
]

_EXCLUDED_DIRS = {
    ".git",
    ".hg",
    ".svn",
    ".venv",
    "venv",
    "env",
    "node_modules",
    "__pycache__",
    ".pytest_cache",
    ".mypy_cache",
    ".terraform",
    ".chroma",
    "dist",
    "build",
    "coverage",
    ".next",
    ".idea",
    ".vscode",
}

_EXCLUDED_FILENAMES = {
    ".env",
    ".env.local",
    ".env.production",
    ".env.development",
    "kubeconfig",
    "id_rsa",
    "id_ed25519",
    "id_ecdsa",
    "secrets.yaml",
    "secrets.yml",
    "secrets.json",
    "package-lock.json",
    "pnpm-lock.yaml",
    "yarn.lock",
    "go.sum",
}

_EXCLUDED_EXTENSIONS = {
    ".pem",
    ".key",
    ".p12",
    ".pfx",
    ".crt",
    ".cer",
    ".der",
    ".tfstate",
    ".backup",
    ".png",
    ".jpg",
    ".jpeg",
    ".gif",
    ".svg",
    ".ico",
    ".webp",
    ".woff",
    ".woff2",
    ".ttf",
    ".eot",
    ".pdf",
    ".zip",
    ".tar",
    ".gz",
    ".exe",
    ".bin",
    ".so",
    ".dylib",
    ".pyc",
}

_CODE_EXTENSIONS = {
    ".py",
    ".go",
    ".ts",
    ".tsx",
    ".js",
    ".jsx",
    ".sh",
    ".bash",
    ".zsh",
    ".sql",
    ".rs",
    ".java",
    ".rb",
}

_CONFIG_EXTENSIONS = {".json", ".toml", ".ini", ".cfg", ".conf", ".yaml", ".yml"}
_DOC_EXTENSIONS = {".md", ".rst", ".txt"}

_MAX_FILE_BYTES = 512 * 1024  # 512 KiB per file
_MAX_FILES_PER_REPO = 500

_TF_BLOCK_RE = re.compile(
    r'^\s*(resource|data|module|variable|output|provider)\s+"([^"]+)"(?:\s+"([^"]+)")?',
    re.MULTILINE,
)
_DOCKER_FROM_RE = re.compile(r"^\s*FROM\s+([^\s]+)", re.IGNORECASE | re.MULTILINE)
_DOCKER_EXPOSE_RE = re.compile(r"^\s*EXPOSE\s+(.+)$", re.IGNORECASE | re.MULTILINE)
_DOCKER_ENV_RE = re.compile(
    r"^\s*ENV\s+([A-Za-z_][A-Za-z0-9_]*)", re.IGNORECASE | re.MULTILINE
)


@dataclass
class ParsedFile:
    relative_path: str
    file_type: RepoFileType
    summary: str
    line_count: int
    metadata: dict[str, str] = field(default_factory=dict)
    chunks: list["DocumentChunk"] = field(default_factory=list)


@dataclass
class DocumentChunk:
    chunk_id: str
    file_path: str
    file_type: RepoFileType
    start_line: int
    end_line: int
    summary: str
    content: str


def is_excluded_file(path: Path) -> bool:
    name = path.name
    lower_name = name.lower()

    if lower_name in _EXCLUDED_FILENAMES:
        return True
    if lower_name.startswith(".env.") and lower_name != ".env.example":
        return True
    if "secret" in lower_name and path.suffix.lower() in {".yaml", ".yml", ".json", ".env"}:
        return True
    if path.suffix.lower() in _EXCLUDED_EXTENSIONS:
        return True
    return False


def get_git_metadata(repo_path: Path) -> tuple[str | None, str | None]:
    """Read current git branch and short commit hash safely."""
    if not (repo_path / ".git").exists():
        return None, None

    branch = _run_git_command(repo_path, ["rev-parse", "--abbrev-ref", "HEAD"])
    commit = _run_git_command(repo_path, ["rev-parse", "--short", "HEAD"])
    return branch, commit


def _run_git_command(repo_path: Path, args: list[str]) -> str | None:
    try:
        completed = subprocess.run(
            ["git", "-C", str(repo_path), *args],
            capture_output=True,
            text=True,
            timeout=3,
            check=False,
        )
        if completed.returncode == 0:
            value = completed.stdout.strip()
            return value or None
    except (OSError, subprocess.SubprocessError):
        pass
    return None


def classify_and_parse_file(
    rel_path: str, raw_content: str
) -> tuple[RepoFileType, str, str, dict[str, str]]:
    """Classify a file and extract structured DevOps metadata.

    Returns (file_type, summary, safe_content_for_indexing, metadata).
    """
    path = Path(rel_path)
    lower_name = path.name.lower()
    lower_path = rel_path.lower().replace("\\", "/")
    suffix = path.suffix.lower()

    from app.agent.tools import redact_sensitive_text

    safe_content = redact_sensitive_text(raw_content)

    # 1. Dockerfile
    if (
        lower_name == "dockerfile"
        or lower_name.startswith("dockerfile.")
        or suffix == ".dockerfile"
    ):
        froms = _DOCKER_FROM_RE.findall(safe_content)
        exposes = [m.strip() for m in _DOCKER_EXPOSE_RE.findall(safe_content)]
        env_keys = _DOCKER_ENV_RE.findall(safe_content)
        parts = []
        if froms:
            parts.append(f"FROM {', '.join(froms[:4])}")
        if exposes:
            parts.append(f"EXPOSE {', '.join(exposes[:4])}")
        if env_keys:
            parts.append(f"ENV keys: {', '.join(env_keys[:6])}")
        summary = "; ".join(parts) if parts else "Dockerfile build definition"
        return "dockerfile", summary, safe_content, {"base_images": ", ".join(froms[:4])}

    # 2. Terraform
    if suffix == ".tf" or lower_name.endswith(".tfvars.example"):
        blocks = _TF_BLOCK_RE.findall(safe_content)
        block_labels = [
            f"{b_type}:{b_name}" + (f".{b_label}" if b_label else "")
            for b_type, b_name, b_label in blocks[:10]
        ]
        summary = (
            f"Terraform blocks: {', '.join(block_labels)}"
            if block_labels
            else "Terraform configuration"
        )
        return "terraform", summary, safe_content, {"blocks": str(len(blocks))}

    # 3. Helm charts & values
    if lower_name == "chart.yaml" or lower_name == "chart.yml":
        return _parse_helm_chart_yaml(safe_content)
    if lower_name in {"values.yaml", "values.yml"} or "/templates/" in f"/{lower_path}":
        return _parse_helm_file(lower_name, safe_content)

    # 4. Kubernetes YAML manifests
    if suffix in {".yaml", ".yml"}:
        k8s_result = _try_parse_kubernetes_yaml(safe_content)
        if k8s_result is not None:
            return k8s_result
        return "config", f"YAML configuration ({path.name})", safe_content, {}

    # 5. Docs
    if suffix in _DOC_EXTENSIONS:
        first_heading = _extract_first_heading(safe_content)
        summary = first_heading or f"Documentation ({path.name})"
        return "docs", summary, safe_content, {}

    # 6. Source code
    if suffix in _CODE_EXTENSIONS or lower_name == "makefile":
        return "code", f"Source code ({path.name})", safe_content, {"language": suffix.lstrip(".") or "makefile"}

    # 7. Other config
    if suffix in _CONFIG_EXTENSIONS or lower_name == ".env.example":
        return "config", f"Configuration ({path.name})", safe_content, {}

    return "code", f"Text file ({path.name})", safe_content, {}


def _parse_helm_chart_yaml(content: str) -> tuple[RepoFileType, str, str, dict[str, str]]:
    try:
        doc = yaml.safe_load(content)
    except yaml.YAMLError:
        doc = None
    if isinstance(doc, dict):
        name = str(doc.get("name", "unknown"))
        version = str(doc.get("version", ""))
        app_version = str(doc.get("appVersion", ""))
        summary = f"Helm Chart '{name}'"
        if version:
            summary += f" v{version}"
        if app_version:
            summary += f" (app {app_version})"
        return "helm", summary, content, {"chart": name}
    return "helm", "Helm Chart.yaml", content, {}


def _parse_helm_file(
    lower_name: str, content: str
) -> tuple[RepoFileType, str, str, dict[str, str]]:
    if lower_name in {"values.yaml", "values.yml"}:
        try:
            doc = yaml.safe_load(content)
        except yaml.YAMLError:
            doc = None
        if isinstance(doc, dict):
            keys = [str(k) for k in list(doc.keys())[:8]]
            return (
                "helm",
                f"Helm values keys: {', '.join(keys)}" if keys else "Helm values.yaml",
                content,
                {},
            )
        return "helm", "Helm values.yaml", content, {}

    kind_match = re.search(r"^\s*kind:\s*([A-Za-z0-9]+)", content, re.MULTILINE)
    if kind_match:
        return "helm", f"Helm template ({kind_match.group(1)})", content, {"kind": kind_match.group(1)}
    return "helm", "Helm template", content, {}


def _try_parse_kubernetes_yaml(
    content: str,
) -> tuple[RepoFileType, str, str, dict[str, str]] | None:
    try:
        docs = [d for d in yaml.safe_load_all(content) if isinstance(d, dict)]
    except yaml.YAMLError:
        return None

    k8s_docs = [d for d in docs if "apiVersion" in d and "kind" in d]
    if not k8s_docs:
        return None

    descriptors: list[str] = []
    images: list[str] = []
    sanitized_content = content
    has_secret = False

    for doc in k8s_docs:
        kind = str(doc.get("kind", ""))
        meta = doc.get("metadata") or {}
        name = str(meta.get("name", "unnamed")) if isinstance(meta, dict) else "unnamed"
        descriptors.append(f"{kind}/{name}")

        if kind == "Secret":
            has_secret = True

        spec = doc.get("spec")
        if isinstance(spec, dict):
            _collect_container_images(spec, images)

    if has_secret:
        # Never index Kubernetes Secret data/stringData values.
        sanitized_docs = []
        for doc in docs:
            cleaned = dict(doc)
            if cleaned.get("kind") == "Secret":
                for field_name in ("data", "stringData"):
                    if isinstance(cleaned.get(field_name), dict):
                        cleaned[field_name] = {
                            k: "[REDACTED]" for k in cleaned[field_name].keys()
                        }
            sanitized_docs.append(cleaned)
        sanitized_content = yaml.safe_dump_all(sanitized_docs, sort_keys=False)

    summary = f"Kubernetes manifests: {', '.join(descriptors[:6])}"
    if images:
        summary += f" · images: {', '.join(images[:4])}"
    return "kubernetes", summary, sanitized_content, {"resources": ", ".join(descriptors[:6])}


def _collect_container_images(spec: dict, images: list[str]):
    containers = spec.get("containers")
    if isinstance(containers, list):
        for c in containers:
            if isinstance(c, dict) and c.get("image"):
                images.append(str(c["image"]))
    template = spec.get("template")
    if isinstance(template, dict) and isinstance(template.get("spec"), dict):
        _collect_container_images(template["spec"], images)


def _extract_first_heading(content: str) -> str | None:
    for line in content.splitlines()[:25]:
        stripped = line.strip()
        if stripped.startswith("#"):
            return stripped.lstrip("#").strip()
    return None


def chunk_document(
    *,
    repo_id: str,
    file_path: str,
    file_type: RepoFileType,
    summary: str,
    content: str,
    max_chars: int = 1400,
    overlap_lines: int = 4,
) -> list[DocumentChunk]:
    """Split file content into line-bounded chunks preserving exact line numbers."""
    lines = content.splitlines()
    if not lines:
        return []

    chunks: list[DocumentChunk] = []
    index = 0
    total = len(lines)

    while index < total:
        start_idx = index
        char_count = 0
        end_idx = start_idx

        while end_idx < total:
            line_len = len(lines[end_idx]) + 1
            if end_idx > start_idx and char_count + line_len > max_chars:
                break
            char_count += line_len
            end_idx += 1

        chunk_body = "\n".join(lines[start_idx:end_idx]).strip()
        if chunk_body:
            start_line = start_idx + 1
            end_line = end_idx
            chunks.append(
                DocumentChunk(
                    chunk_id=f"{repo_id}:{file_path}:{start_line}-{end_line}",
                    file_path=file_path,
                    file_type=file_type,
                    start_line=start_line,
                    end_line=end_line,
                    summary=summary,
                    content=chunk_body,
                )
            )

        if end_idx >= total:
            break

        next_idx = max(start_idx + 1, end_idx - overlap_lines)
        index = next_idx

    return chunks


def _is_supported_text_file(path: Path) -> bool:
    lower_name = path.name.lower()
    if (
        lower_name == "dockerfile"
        or lower_name.startswith("dockerfile.")
        or lower_name == "makefile"
        or lower_name == ".env.example"
        or lower_name.endswith(".tfvars.example")
    ):
        return True
    suffix = path.suffix.lower()
    return (
        suffix in _CODE_EXTENSIONS
        or suffix in _CONFIG_EXTENSIONS
        or suffix in _DOC_EXTENSIONS
        or suffix in {".tf", ".dockerfile"}
    )


def scan_and_parse_repository(
    repo_id: str, repo_root: Path
) -> tuple[list[ParsedFile], dict[str, int]]:
    """Walk a local repository, parse supported files, and produce chunks."""
    parsed_files: list[ParsedFile] = []
    type_counts: dict[str, int] = {}

    for current_root, dir_names, file_names in sorted(
        _walk_sorted(repo_root), key=lambda entry: entry[0]
    ):
        dir_names[:] = sorted(
            d for d in dir_names if d not in _EXCLUDED_DIRS and not d.startswith(".")
        )

        for filename in sorted(file_names):
            if len(parsed_files) >= _MAX_FILES_PER_REPO:
                return parsed_files, type_counts

            full_path = Path(current_root) / filename
            if is_excluded_file(full_path) or not _is_supported_text_file(full_path):
                continue

            try:
                if full_path.stat().st_size > _MAX_FILE_BYTES:
                    continue
                raw_content = full_path.read_text(encoding="utf-8")
            except (OSError, UnicodeDecodeError):
                continue

            rel_path = str(full_path.relative_to(repo_root)).replace("\\", "/")
            file_type, summary, safe_content, metadata = classify_and_parse_file(
                rel_path, raw_content
            )
            chunks = chunk_document(
                repo_id=repo_id,
                file_path=rel_path,
                file_type=file_type,
                summary=summary,
                content=safe_content,
            )
            if not chunks:
                continue

            parsed_files.append(
                ParsedFile(
                    relative_path=rel_path,
                    file_type=file_type,
                    summary=summary,
                    line_count=len(safe_content.splitlines()),
                    metadata=metadata,
                    chunks=chunks,
                )
            )
            type_counts[file_type] = type_counts.get(file_type, 0) + 1

    return parsed_files, type_counts


def _walk_sorted(root: Path):
    import os

    return os.walk(root)
