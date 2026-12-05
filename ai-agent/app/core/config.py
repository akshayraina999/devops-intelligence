from functools import lru_cache
from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict

AI_AGENT_DIR = Path(__file__).resolve().parents[2]
REPO_ROOT_DIR = Path(__file__).resolve().parents[3]
LOCAL_ENV_FILE = AI_AGENT_DIR / ".env"
ROOT_ENV_FILE = REPO_ROOT_DIR / ".env"


class Settings(BaseSettings):
    app_name: str = "DevOps Intelligence AI Agent"
    app_version: str = "0.1.0"

    ollama_base_url: str = "http://localhost:11434"
    ollama_model: str = "qwen3:4b"
    ollama_embed_model: str = ""

    # Provider-agnostic LLM runtime settings (supports 'ollama' and 'llamacpp' / 'openai_compat')
    llm_provider: str = "ollama"
    llm_base_url: str = ""
    llm_model: str = ""
    llm_api_key: str = ""

    devops_engine_url: str = "http://127.0.0.1:8080"
    devops_engine_api_token: str = ""
    chroma_persist_dir: str = ".chroma"
    git_repos_dir: str = ".data/repos"
    incidents_db_path: str = ".data/incidents.db"
    advanced_db_path: str = ".data/governance.db"
    credentials_master_key: str = ""
    remediation_execution_enabled: bool = False

    # Git provider .env fallbacks
    gitlab_base_url: str = "https://gitlab.com"
    gitlab_token: str = ""
    github_base_url: str = "https://github.com"
    github_token: str = ""

    # Production Security & Governance controls
    auth_enabled: bool = False
    auth_tokens: str = ""  # Format: "token1:admin,token2:operator,token3:viewer"
    rate_limit_rpm: int = 120
    max_request_bytes: int = 1048576

    frontend_origin: str = "http://localhost:5175"

    @property
    def effective_llm_provider(self) -> str:
        raw = (self.llm_provider or "ollama").strip().lower()
        if raw in ("llama.cpp", "llamacpp", "llama-server", "openai", "openai_compat", "openai-compatible"):
            return "llamacpp"
        return "ollama"

    @property
    def effective_llm_base_url(self) -> str:
        if (self.llm_base_url or "").strip():
            return self.llm_base_url.strip().rstrip("/")
        if self.effective_llm_provider == "llamacpp" and self.ollama_base_url == "http://localhost:11434":
            return "http://127.0.0.1:8081"
        return self.ollama_base_url.strip().rstrip("/")

    @property
    def effective_llm_model(self) -> str:
        if (self.llm_model or "").strip():
            return self.llm_model.strip()
        return self.ollama_model.strip()

    @property
    def cors_origins(self) -> list[str]:
        origins = [
            origin.strip()
            for origin in self.frontend_origin.split(",")
            if origin.strip()
        ]
        # Allow 127.0.0.1 equivalent when localhost is configured for local dev.
        if "http://localhost:5175" in origins and "http://127.0.0.1:5175" not in origins:
            origins.append("http://127.0.0.1:5175")
        return origins

    model_config = SettingsConfigDict(
        env_file=(str(ROOT_ENV_FILE), str(LOCAL_ENV_FILE)),
        env_file_encoding="utf-8",
        extra="ignore",
    )


def _upsert_env_keys(env_path: Path, updates: dict[str, str]) -> None:
    lines = env_path.read_text(encoding="utf-8").splitlines() if env_path.exists() else []
    remaining = dict(updates)
    new_lines: list[str] = []

    for line in lines:
        stripped = line.lstrip()
        if not stripped or stripped.startswith("#") or "=" not in stripped:
            new_lines.append(line)
            continue
        key = stripped.split("=", 1)[0].strip()
        if key in remaining:
            new_lines.append(f"{key}={remaining.pop(key)}")
        else:
            new_lines.append(line)

    for key, val in remaining.items():
        new_lines.append(f"{key}={val}")

    env_path.write_text("\n".join(new_lines) + "\n", encoding="utf-8")


def persist_active_model(
    model_name: str,
    provider: str = "ollama",
    env_path: Path | None = None,
) -> Path | None:
    """Persist the selected model to the single root .env (or given env file)."""
    target = env_path or (ROOT_ENV_FILE if ROOT_ENV_FILE.parent.exists() else LOCAL_ENV_FILE)
    if not target.parent.exists():
        return None
    if provider == "llamacpp":
        _upsert_env_keys(target, {"LLM_MODEL": model_name})
    else:
        _upsert_env_keys(target, {"OLLAMA_MODEL": model_name, "LLM_MODEL": ""})
    return target


@lru_cache
def get_settings() -> Settings:
    return Settings()


settings = get_settings()