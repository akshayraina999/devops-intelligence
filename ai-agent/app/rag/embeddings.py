import hashlib
import math
import re

import httpx

from app.core.config import settings

_TOKEN_RE = re.compile(r"[A-Za-z0-9_./:-]+")
_CAMEL_SPLIT_RE = re.compile(r"(?<=[a-z])(?=[A-Z])|[_./:-]+")
LOCAL_EMBED_DIM = 384


def tokenize_for_embedding(text: str) -> list[str]:
    """Tokenize DevOps code/config text preserving identifiers and subwords."""
    tokens: list[str] = []
    for raw in _TOKEN_RE.findall(text):
        lowered = raw.lower()
        tokens.append(lowered)
        parts = [p.lower() for p in _CAMEL_SPLIT_RE.split(raw) if len(p) >= 2]
        if len(parts) > 1:
            tokens.extend(parts)
    return tokens


def hash_embed_text(text: str, dim: int = LOCAL_EMBED_DIM) -> list[float]:
    """Deterministic L2-normalized local feature-hashing embedding vector."""
    vec = [0.0] * dim
    tokens = tokenize_for_embedding(text)
    if not tokens:
        return vec

    for idx, token in enumerate(tokens):
        h = int.from_bytes(
            hashlib.blake2b(token.encode("utf-8"), digest_size=8).digest(),
            "big",
        )
        bucket = h % dim
        sign = 1.0 if ((h >> 16) & 1) == 0 else -1.0
        vec[bucket] += sign

        # Add adjacent token bigram for phrase sensitivity.
        if idx + 1 < len(tokens):
            bigram = f"{token} {tokens[idx + 1]}"
            bh = int.from_bytes(
                hashlib.blake2b(bigram.encode("utf-8"), digest_size=8).digest(),
                "big",
            )
            b_bucket = bh % dim
            b_sign = 1.0 if ((bh >> 16) & 1) == 0 else -1.0
            vec[b_bucket] += 0.5 * b_sign

    norm = math.sqrt(sum(v * v for v in vec))
    if norm > 0.0:
        vec = [v / norm for v in vec]
    return vec


def embed_texts_with_ollama(
    texts: list[str], model: str, base_url: str
) -> list[list[float]]:
    """Generate embeddings via Ollama /api/embed in batches."""
    if not texts:
        return []
    embeddings: list[list[float]] = []
    url = f"{base_url.rstrip('/')}/api/embed"

    with httpx.Client(timeout=httpx.Timeout(30.0, connect=3.0)) as client:
        for start in range(0, len(texts), 32):
            batch = texts[start : start + 32]
            response = client.post(url, json={"model": model, "input": batch})
            response.raise_for_status()
            data = response.json()
            batch_embeddings = data.get("embeddings") or []
            if len(batch_embeddings) != len(batch):
                raise ValueError("Ollama /api/embed returned mismatched vector count")
            embeddings.extend(batch_embeddings)

    return embeddings


def generate_embeddings(texts: list[str]) -> tuple[list[list[float]], str]:
    """Generate embeddings using configured Ollama embed model or local hashing."""
    embed_model = settings.ollama_embed_model.strip()
    if embed_model:
        try:
            vectors = embed_texts_with_ollama(
                texts, embed_model, settings.ollama_base_url
            )
            return vectors, f"ollama:{embed_model}"
        except (httpx.HTTPError, ValueError):
            pass

    return [hash_embed_text(text) for text in texts], "local:hash-384"
