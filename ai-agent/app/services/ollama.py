import httpx

from app.core.config import settings
from app.schemas.ai import ChatMessage


SYSTEM_PROMPT = """
You are DevOps Intelligence, an AI assistant for DevOps and SRE engineers.

Your responsibilities include helping with:
- Kubernetes and container orchestration
- AWS and Azure infrastructure
- CI/CD pipelines
- Terraform and Helm
- GitOps and ArgoCD
- Monitoring, logging and observability
- Incident investigation and root cause analysis

Rules:
1. Be technically accurate and explain your reasoning.
2. Never invent infrastructure state, logs, metrics or command output.
3. Clearly distinguish verified evidence from assumptions.
4. When information is missing, ask for the relevant logs or configuration.
5. Prefer practical commands and step-by-step troubleshooting.
6. The initial platform is strictly read-only.
7. Never claim to have executed commands or modified infrastructure.
8. Never recommend exposing credentials, tokens or secrets.
9. Keep responses clear and focused.
"""


class OllamaService:

    def __init__(self):
        self.base_url = settings.ollama_base_url.rstrip("/")
        self.timeout = httpx.Timeout(120.0, connect=5.0)

    async def list_models(self):
        async with httpx.AsyncClient(timeout=self.timeout) as client:
            response = await client.get(
                f"{self.base_url}/api/tags"
            )
            response.raise_for_status()

            return response.json()

    async def chat(self, messages: list[ChatMessage]):
        ollama_messages = [
            {
                "role": "system",
                "content": SYSTEM_PROMPT,
            }
        ]

        ollama_messages.extend(
            {
                "role": message.role,
                "content": message.content,
            }
            for message in messages
        )

        payload = {
            "model": settings.ollama_model,
            "messages": ollama_messages,
            "stream": False,
        }

        async with httpx.AsyncClient(timeout=self.timeout) as client:
            response = await client.post(
                f"{self.base_url}/api/chat",
                json=payload,
            )
            response.raise_for_status()

            return response.json()


ollama_service = OllamaService()