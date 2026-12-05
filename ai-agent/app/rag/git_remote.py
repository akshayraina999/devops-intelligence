import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import tempfile
from urllib.parse import urlparse, urlunparse

from app.core.credentials import git_credential_store, normalize_base_url

_SSH_REMOTE_RE = re.compile(r"^(?:git@|ssh://)([A-Za-z0-9._-]+)[:/](.+)$")


def is_remote_git_url(raw: str) -> bool:
    cleaned = (raw or "").strip()
    if cleaned.startswith(("http://", "https://", "ssh://")):
        return True
    return bool(_SSH_REMOTE_RE.match(cleaned))


def sanitize_git_url(raw: str) -> str:
    """Strip any embedded user/token info from HTTPS Git URLs before storing or logging."""
    cleaned = (raw or "").strip()
    if not cleaned.startswith(("http://", "https://")):
        return cleaned
    parsed = urlparse(cleaned)
    netloc = parsed.hostname or ""
    if parsed.port:
        netloc = f"{netloc}:{parsed.port}"
    return urlunparse(
        (parsed.scheme, netloc, parsed.path, parsed.params, parsed.query, "")
    )


def infer_provider_and_base_url(raw_url: str) -> tuple[str | None, str | None, str]:
    """Return (provider_or_none, base_url_or_none, default_repo_name) from a Git URL."""
    cleaned = sanitize_git_url(raw_url)
    ssh_match = _SSH_REMOTE_RE.match(cleaned)
    if ssh_match:
        host = ssh_match.group(1).lower()
        repo_path = ssh_match.group(2).rstrip("/").removesuffix(".git")
        name = repo_path.split("/")[-1] or "repo"
        if "github" in host:
            return "github", f"https://{host}", name
        if "gitlab" in host:
            return "gitlab", f"https://{host}", name
        return None, None, name

    parsed = urlparse(cleaned)
    host = (parsed.hostname or "").lower()
    path_slug = parsed.path.strip("/").removesuffix(".git")
    name = path_slug.split("/")[-1] or host or "repo"
    if "github" in host:
        return "github", normalize_base_url("github", f"{parsed.scheme}://{parsed.netloc}"), name
    if "gitlab" in host:
        return "gitlab", normalize_base_url("gitlab", f"{parsed.scheme}://{parsed.netloc}"), name
    return None, None, name


def _create_askpass_script(temp_dir: str) -> Path:
    script_path = Path(temp_dir) / "git_askpass.sh"
    # Read secrets solely from environment variables inside askpass so no secret hits script source.
    script_path.write_text(
        "#!/bin/sh\n"
        'case "$1" in\n'
        '  *Username*|*username*) printf "%s\\n" "$DEVOPS_GIT_USERNAME" ;;\n'
        '  *) printf "%s\\n" "$DEVOPS_GIT_TOKEN" ;;\n'
        "esac\n",
        encoding="utf-8",
    )
    os.chmod(script_path, stat.S_IRWXU)
    return script_path


def _format_git_failure(stderr: str, provider: str | None, has_token: bool) -> str:
    from app.agent.tools import redact_sensitive_text

    safe_err = redact_sensitive_text(stderr or "").strip()
    lower = safe_err.lower()
    provider_label = "GitHub" if provider == "github" else "GitLab" if provider == "gitlab" else "Git"

    if (
        "authentication failed" in lower
        or "invalid username or token" in lower
        or "could not read username" in lower
        or "terminal prompts disabled" in lower
        or "401" in lower
    ):
        if has_token:
            return (
                f"{provider_label} rejected authentication for this repository. "
                "Verify or reconnect your read-only personal access token in Settings → Integrations."
            )
        return (
            f"Authentication required to scan this private {provider_label} repository. "
            "Connect a read-only personal access token in Settings → Integrations."
        )

    if "403" in lower or "permission denied" in lower or "publickey" in lower:
        return (
            f"Access denied by {provider_label} (insufficient token permissions, org SSO, or SSH key access)."
        )

    if "repository not found" in lower or "not found" in lower or "404" in lower:
        if not has_token:
            return (
                f"Repository not found or private on {provider_label}. "
                "If this is a private repository, connect a read-only token in Settings → Integrations."
            )
        return f"Repository not found on {provider_label}, or the connected token does not have access to it."

    return safe_err or f"Unable to clone repository from {provider_label}."


def clone_or_refresh_remote_repo(
    remote_url: str,
    target_dir: Path,
    *,
    branch: str | None = None,
    credential_store=git_credential_store,
) -> Path:
    """Shallow-clone or refresh a remote Git repository without storing credentials on disk."""
    clean_url = sanitize_git_url(remote_url)
    provider, base_url, _ = infer_provider_and_base_url(clean_url)
    token: str | None = None
    if provider:
        token, _ = credential_store.resolve_token(provider, base_url)

    env = os.environ.copy()
    env["GIT_TERMINAL_PROMPT"] = "0"

    target_dir.parent.mkdir(parents=True, exist_ok=True)

    with tempfile.TemporaryDirectory() as tmpdir:
        if token and clean_url.startswith(("http://", "https://")):
            username = "x-access-token" if provider == "github" else "oauth2"
            askpass_script = _create_askpass_script(tmpdir)
            env["GIT_ASKPASS"] = str(askpass_script)
            env["DEVOPS_GIT_USERNAME"] = username
            env["DEVOPS_GIT_TOKEN"] = token

        try:
            if (target_dir / ".git").exists():
                cmd = ["git", "-C", str(target_dir), "fetch", "--depth", "1", "origin"]
                if branch and branch.strip():
                    cmd.append(branch.strip())
                res = subprocess.run(
                    cmd,
                    env=env,
                    capture_output=True,
                    text=True,
                    timeout=90,
                    check=False,
                )
                if res.returncode == 0:
                    reset_target = (
                        f"origin/{branch.strip()}" if branch and branch.strip() else "FETCH_HEAD"
                    )
                    subprocess.run(
                        ["git", "-C", str(target_dir), "reset", "--hard", reset_target],
                        env=env,
                        capture_output=True,
                        text=True,
                        timeout=30,
                        check=False,
                    )
                    return target_dir
                # If remote fetch failed on a stale checkout, remove and fall through to fresh clone.
                shutil.rmtree(target_dir, ignore_errors=True)

            clone_cmd = ["git", "clone", "--depth", "1"]
            if branch and branch.strip():
                clone_cmd.extend(["--branch", branch.strip()])
            clone_cmd.extend([clean_url, str(target_dir)])

            clone_res = subprocess.run(
                clone_cmd,
                env=env,
                capture_output=True,
                text=True,
                timeout=90,
                check=False,
            )
            if clone_res.returncode != 0:
                shutil.rmtree(target_dir, ignore_errors=True)
                raise ValueError(
                    _format_git_failure(clone_res.stderr, provider, bool(token))
                )
        except subprocess.TimeoutExpired as exc:
            shutil.rmtree(target_dir, ignore_errors=True)
            raise ValueError("Timed out while cloning remote repository.") from exc
        except OSError as exc:
            raise ValueError(f"Git executable error while cloning repository: {exc}") from exc

    return target_dir
