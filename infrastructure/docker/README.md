# DevOps Intelligence Docker Deployment

Run the full stack (`devops-engine`, `ai-agent`, and `frontend`) using Docker Compose:

```bash
cd infrastructure/docker
cp .env.example .env
docker compose up --build -d
```

- Web UI: `http://localhost:5175`
- Go DevOps Engine: `http://localhost:8080`
- FastAPI AI Agent: `http://localhost:8000`
- Kubeconfig is mounted **read-only** (`:ro`). Set `AUTH_ENABLED=true`, `AUTH_TOKENS`, and `DEVOPS_API_TOKEN` in `.env` for non-local deployments.
