#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PID_DIR="$ROOT_DIR/.dev-pids"
LOG_DIR="$ROOT_DIR/.dev-logs"
COMPOSE_FILE="$ROOT_DIR/infrastructure/docker/docker-compose.yml"
COMPOSE_ENV_EXAMPLE="$ROOT_DIR/infrastructure/docker/.env.example"
COMPOSE_ENV_FILE="$ROOT_DIR/infrastructure/docker/.env"

DEVOPS_ENGINE_PORT="${DEVOPS_ENGINE_PORT:-8080}"
AI_AGENT_PORT="${AI_AGENT_PORT:-8000}"
FRONTEND_PORT="${FRONTEND_PORT:-5175}"

PASS_COUNT=0
WARN_COUNT=0
FAIL_COUNT=0

if [ -t 1 ]; then
  C_RESET=$'\033[0m'
  C_GREEN=$'\033[32m'
  C_YELLOW=$'\033[33m'
  C_RED=$'\033[31m'
  C_BLUE=$'\033[34m'
  C_BOLD=$'\033[1m'
else
  C_RESET=""
  C_GREEN=""
  C_YELLOW=""
  C_RED=""
  C_BLUE=""
  C_BOLD=""
fi

log_info() { printf "%s[INFO]%s %s\n" "$C_BLUE" "$C_RESET" "$*"; }
log_pass() { PASS_COUNT=$((PASS_COUNT + 1)); printf "%s[PASS]%s %s\n" "$C_GREEN" "$C_RESET" "$*"; }
log_warn() { WARN_COUNT=$((WARN_COUNT + 1)); printf "%s[WARN]%s %s\n" "$C_YELLOW" "$C_RESET" "$*"; }
log_fail() { FAIL_COUNT=$((FAIL_COUNT + 1)); printf "%s[FAIL]%s %s\n" "$C_RED" "$C_RESET" "$*"; }

usage() {
  cat <<'EOF'
DevOps Intelligence Unified Lifecycle CLI

Usage:
  ./scripts/devctl.sh <command> [options]

Commands:
  precheck [--mode native|docker]  Verify runtimes, deps, ports, Docker/Minikube, and LLM runtime
  setup                            Install Go/Python/Node dependencies and initialize local .env files
  start [--detach|-d]              Run precheck and start DevOps Engine, AI Agent, and Frontend
        [--skip-precheck]          Skip precheck before starting services
  stop                             Stop locally running native services tracked in .dev-pids/
  destroy [--purge]                Stop native & Docker Compose services; --purge deletes local DB/vector data & volumes
  status                           Show service PIDs, HTTP health probes, LLM runtime, and Docker status
  logs [service]                   Tail logs (devops-engine | ai-agent | frontend, or all)
  test                             Run Go, Python, and Frontend verification suites
  docker-up                        Run Docker precheck and start stack via Docker Compose
  docker-down                      Stop Docker Compose stack

Environment overrides for LLM runtime:
  LLM_PROVIDER=ollama|llamacpp     LLM_BASE_URL=http://127.0.0.1:8081     LLM_MODEL=<model>
EOF
}

_load_env_file() {
  local env_file="$1"
  [ ! -f "$env_file" ] && return 0
  while IFS= read -r raw_line || [ -n "$raw_line" ]; do
    local line
    line="${raw_line#"${raw_line%%[![:space:]]*}"}"
    [ -z "$line" ] && continue
    [[ "$line" == \#* ]] && continue
    [[ "$line" != *=* ]] && continue
    local key="${line%%=*}"
    local val="${line#*=}"
    key="${key%"${key##*[![:space:]]}"}"
    val="${val#\"}"
    val="${val%\"}"
    val="${val#\'}"
    val="${val%\'}"
    # Only apply values from .env if not already exported by caller
    if [ -z "${!key+x}" ]; then
      export "$key=$val"
    fi
  done < "$env_file"
}

load_ai_env() {
  # Component override (.env in ai-agent/) wins over root .env, matching Pydantic SettingsConfigDict
  _load_env_file "$ROOT_DIR/ai-agent/.env"
  _load_env_file "$ROOT_DIR/.env"
}

check_port_free() {
  local port="$1"
  local label="$2"
  local pid_file="$3"

  if [ -f "$pid_file" ]; then
    local tracked_pid
    tracked_pid="$(cat "$pid_file" 2>/dev/null || true)"
    if [ -n "$tracked_pid" ] && kill -0 "$tracked_pid" 2>/dev/null; then
      log_warn "$label already running under tracked PID $tracked_pid on port $port (run 'make stop' first to restart cleanly)"
      return 0
    fi
  fi

  if command -v lsof >/dev/null 2>&1; then
    local listener
    listener="$(lsof -nP -iTCP:"$port" -sTCP:LISTEN -t 2>/dev/null | head -n 1 || true)"
    if [ -n "$listener" ]; then
      log_fail "Port $port ($label) is already in use by PID $listener"
      return 0
    fi
  fi
  log_pass "Port $port ($label) is available"
}

check_kubernetes_and_minikube() {
  if ! command -v kubectl >/dev/null 2>&1; then
    log_warn "kubectl not found (Kubernetes Explorer will run in degraded mode until installed)"
    return 0
  fi

  local ctx
  ctx="$(kubectl config current-context 2>/dev/null || true)"
  if [ -z "$ctx" ]; then
    log_warn "No active kubectl current-context configured"
    return 0
  fi
  log_pass "kubectl installed (current-context: $ctx)"

  if [[ "$ctx" == *minikube* ]]; then
    if command -v minikube >/dev/null 2>&1; then
      if minikube status >/dev/null 2>&1; then
        log_pass "Minikube cluster is running"
      else
        log_warn "kubectl context is '$ctx' but Minikube is not running (run: minikube start)"
      fi
    else
      log_warn "kubectl context is '$ctx' but 'minikube' CLI is not installed"
    fi
  else
    if kubectl cluster-info --request-timeout=2s >/dev/null 2>&1; then
      log_pass "Kubernetes API reachable for context '$ctx'"
    else
      log_warn "Kubernetes context '$ctx' did not respond within 2s (app will boot in degraded cluster mode)"
    fi
  fi
}

check_docker_runtime() {
  local required="${1:-false}"
  if ! command -v docker >/dev/null 2>&1; then
    if [ "$required" = "true" ]; then
      log_fail "Docker CLI not found (install Docker Desktop or Docker Engine)"
    else
      log_warn "Docker CLI not installed (optional for native dev; required for 'make docker-up')"
    fi
    return 0
  fi

  if docker info >/dev/null 2>&1; then
    log_pass "Docker daemon is running ($(docker --version | head -n 1))"
    if docker compose version >/dev/null 2>&1; then
      log_pass "Docker Compose available ($(docker compose version --short 2>/dev/null || echo 'plugin'))"
    else
      if [ "$required" = "true" ]; then
        log_fail "Docker Compose v2 plugin not available"
      else
        log_warn "Docker Compose v2 plugin not available"
      fi
    fi
  else
    if [ "$required" = "true" ]; then
      log_fail "Docker daemon is not running (start Docker Desktop / dockerd)"
    else
      log_warn "Docker installed, but daemon is not running (start Docker Desktop if using containers)"
    fi
  fi
}

check_llm_runtime() {
  load_ai_env
  local provider
  provider="$(printf '%s' "${LLM_PROVIDER:-ollama}" | tr '[:upper:]' '[:lower:]')"
  local base_url="${LLM_BASE_URL:-}"
  local model="${LLM_MODEL:-${OLLAMA_MODEL:-qwen3:4b}}"

  if [ "$provider" = "llamacpp" ] || [ "$provider" = "llama.cpp" ] || [ "$provider" = "llama-cpp" ] || [ "$provider" = "openai" ]; then
    base_url="${base_url:-http://127.0.0.1:8081}"
    base_url="${base_url%/}"
    if command -v llama-server >/dev/null 2>&1; then
      log_pass "llama.cpp server binary installed ($(command -v llama-server))"
    else
      log_warn "llama-server binary not in PATH (ok if running llama.cpp externally at $base_url)"
    fi
    if curl -fsS --max-time 2 "$base_url/v1/models" >/dev/null 2>&1; then
      log_pass "llama.cpp API reachable at $base_url (configured model: ${model:-auto})"
    else
      log_warn "llama.cpp API not reachable at $base_url (start: llama-server -m <model.gguf> --port 8081)"
    fi
  else
    base_url="${base_url:-${OLLAMA_BASE_URL:-http://127.0.0.1:11434}}"
    base_url="${base_url%/}"
    if command -v ollama >/dev/null 2>&1; then
      log_pass "Ollama CLI installed ($(ollama --version 2>/dev/null | head -n 1 || echo 'ollama'))"
    else
      log_warn "Ollama CLI not installed locally (install Ollama or switch LLM_PROVIDER=llamacpp)"
    fi
    if curl -fsS --max-time 2 "$base_url/api/tags" >/dev/null 2>&1; then
      log_pass "Ollama API reachable at $base_url (configured model: $model)"
    else
      log_warn "Ollama API not reachable at $base_url (start: ollama serve, or set LLM_PROVIDER=llamacpp)"
    fi
  fi
}

cmd_precheck() {
  local mode="native"
  while [ $# -gt 0 ]; do
    case "$1" in
      --mode)
        mode="${2:-native}"
        shift 2
        ;;
      *)
        printf "Unknown precheck option: %s\n" "$1" >&2
        return 1
        ;;
    esac
  done

  PASS_COUNT=0
  WARN_COUNT=0
  FAIL_COUNT=0

  printf "\n%s=== DevOps Intelligence Precheck (%s mode) ===%s\n" "$C_BOLD" "$mode" "$C_RESET"

  if [ "$mode" = "docker" ]; then
    check_docker_runtime "true"
    check_kubernetes_and_minikube
    check_llm_runtime
  else
    if command -v go >/dev/null 2>&1; then
      log_pass "Go installed ($(go version))"
    else
      log_fail "Go is not installed (required for devops-engine; install Go 1.24+)"
    fi

    if command -v python3 >/dev/null 2>&1; then
      log_pass "Python installed ($(python3 --version))"
    else
      log_fail "python3 is not installed (required for ai-agent)"
    fi

    if [ -x "$ROOT_DIR/ai-agent/.venv/bin/uvicorn" ]; then
      log_pass "Python virtualenv & uvicorn ready at ai-agent/.venv"
    else
      log_fail "ai-agent/.venv missing or incomplete (run: make setup)"
    fi

    if command -v node >/dev/null 2>&1 && command -v npm >/dev/null 2>&1; then
      log_pass "Node.js $(node -v) & npm $(npm -v) installed"
    else
      log_fail "Node.js and npm are required for frontend"
    fi

    if [ -d "$ROOT_DIR/frontend/node_modules" ]; then
      log_pass "Frontend dependencies installed at frontend/node_modules"
    else
      log_fail "frontend/node_modules missing (run: make setup)"
    fi

    if [ -f "$ROOT_DIR/.env" ]; then
      log_pass "Root .env configuration present"
    elif [ -f "$ROOT_DIR/ai-agent/.env" ]; then
      log_pass "ai-agent/.env configuration present"
    else
      log_warn "No root .env found (defaults will apply; run 'make setup' to generate one)"
    fi

    check_port_free "$DEVOPS_ENGINE_PORT" "devops-engine" "$PID_DIR/devops-engine.pid"
    check_port_free "$AI_AGENT_PORT" "ai-agent" "$PID_DIR/ai-agent.pid"
    check_port_free "$FRONTEND_PORT" "frontend" "$PID_DIR/frontend.pid"

    check_docker_runtime "false"
    check_kubernetes_and_minikube
    check_llm_runtime
  fi

  printf "%s--------------------------------------------------%s\n" "$C_BOLD" "$C_RESET"
  printf "Summary: %d passed, %d warning(s), %d failed\n\n" "$PASS_COUNT" "$WARN_COUNT" "$FAIL_COUNT"

  if [ "$FAIL_COUNT" -gt 0 ]; then
    printf "%sPrecheck failed.%s Resolve the [FAIL] items above before starting.\n" "$C_RED" "$C_RESET"
    return 1
  fi
  return 0
}

cmd_setup() {
  log_info "Bootstrapping DevOps Intelligence dependencies..."

  if ! command -v go >/dev/null 2>&1; then
    printf "Missing Go compiler. Install Go 1.24+ first.\n" >&2
    return 1
  fi
  if ! command -v python3 >/dev/null 2>&1; then
    printf "Missing python3. Install Python 3.12+ first.\n" >&2
    return 1
  fi
  if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
    printf "Missing Node.js / npm. Install Node 20+ first.\n" >&2
    return 1
  fi

  if [ ! -f "$ROOT_DIR/.env" ] && [ -f "$ROOT_DIR/.env.example" ]; then
    cp "$ROOT_DIR/.env.example" "$ROOT_DIR/.env"
    log_pass "Created root .env from .env.example"
  fi

  log_info "Downloading Go modules..."
  (cd "$ROOT_DIR/devops-engine" && go mod download)
  log_pass "Go modules ready"

  if [ ! -d "$ROOT_DIR/ai-agent/.venv" ]; then
    log_info "Creating ai-agent Python virtual environment..."
    python3 -m venv "$ROOT_DIR/ai-agent/.venv"
  fi
  log_info "Installing ai-agent Python packages..."
  "$ROOT_DIR/ai-agent/.venv/bin/pip" install --upgrade pip >/dev/null
  "$ROOT_DIR/ai-agent/.venv/bin/pip" install -r "$ROOT_DIR/ai-agent/requirements.txt"
  log_pass "Python environment ready"

  log_info "Installing frontend npm packages..."
  if [ -f "$ROOT_DIR/frontend/package-lock.json" ]; then
    (cd "$ROOT_DIR/frontend" && npm ci)
  else
    (cd "$ROOT_DIR/frontend" && npm install)
  fi
  log_pass "Frontend packages ready"

  if [ ! -f "$COMPOSE_ENV_FILE" ] && [ -f "$COMPOSE_ENV_EXAMPLE" ]; then
    cp "$COMPOSE_ENV_EXAMPLE" "$COMPOSE_ENV_FILE"
    log_pass "Created infrastructure/docker/.env from .env.example"
  fi
}

stop_pid_file() {
  local name="$1"
  local pid_file="$PID_DIR/$name.pid"
  if [ ! -f "$pid_file" ]; then
    return 0
  fi

  local pid
  pid="$(cat "$pid_file" 2>/dev/null || true)"
  rm -f "$pid_file"

  if [ -z "$pid" ] || ! kill -0 "$pid" 2>/dev/null; then
    return 0
  fi

  log_info "Stopping $name (PID $pid)..."
  # Kill child processes first if any, then parent
  pkill -TERM -P "$pid" 2>/dev/null || true
  kill -TERM "$pid" 2>/dev/null || true

  local waited=0
  while kill -0 "$pid" 2>/dev/null && [ "$waited" -lt 20 ]; do
    sleep 0.25
    waited=$((waited + 1))
  done

  if kill -0 "$pid" 2>/dev/null; then
    pkill -KILL -P "$pid" 2>/dev/null || true
    kill -KILL "$pid" 2>/dev/null || true
  fi
  log_pass "Stopped $name"
}

wait_for_http() {
  local name="$1"
  local url="$2"
  local max_tries="${3:-30}"
  local i=0
  while [ "$i" -lt "$max_tries" ]; do
    if curl -fsS --max-time 1 "$url" >/dev/null 2>&1; then
      log_pass "$name ready at $url"
      return 0
    fi
    sleep 0.5
    i=$((i + 1))
  done
  log_warn "$name did not respond at $url yet (check $LOG_DIR/$name.log)"
  return 0
}

spawn_services() {
  mkdir -p "$PID_DIR" "$LOG_DIR"
  load_ai_env

  log_info "Starting devops-engine on 127.0.0.1:$DEVOPS_ENGINE_PORT..."
  (
    cd "$ROOT_DIR/devops-engine"
    export DEVOPS_BIND_ADDR="${DEVOPS_BIND_ADDR:-127.0.0.1:$DEVOPS_ENGINE_PORT}"
    exec go run ./cmd/server
  ) > "$LOG_DIR/devops-engine.log" 2>&1 &
  echo $! > "$PID_DIR/devops-engine.pid"

  log_info "Starting ai-agent on 127.0.0.1:$AI_AGENT_PORT..."
  (
    cd "$ROOT_DIR/ai-agent"
    exec ./.venv/bin/uvicorn app.main:app --host 127.0.0.1 --port "$AI_AGENT_PORT" --reload
  ) > "$LOG_DIR/ai-agent.log" 2>&1 &
  echo $! > "$PID_DIR/ai-agent.pid"

  log_info "Starting frontend on http://localhost:$FRONTEND_PORT..."
  (
    cd "$ROOT_DIR/frontend"
    exec npm run dev -- --port "$FRONTEND_PORT"
  ) > "$LOG_DIR/frontend.log" 2>&1 &
  echo $! > "$PID_DIR/frontend.pid"

  wait_for_http "devops-engine" "http://127.0.0.1:$DEVOPS_ENGINE_PORT/health" 40
  wait_for_http "ai-agent" "http://127.0.0.1:$AI_AGENT_PORT/health" 40
  wait_for_http "frontend" "http://localhost:$FRONTEND_PORT" 30
}

cmd_start() {
  local detach="false"
  local skip_precheck="false"

  while [ $# -gt 0 ]; do
    case "$1" in
      -d|--detach)
        detach="true"
        shift
        ;;
      --skip-precheck)
        skip_precheck="true"
        shift
        ;;
      *)
        printf "Unknown start option: %s\n" "$1" >&2
        return 1
        ;;
    esac
  done

  if [ "$skip_precheck" != "true" ]; then
    cmd_precheck --mode native
  fi

  spawn_services

  printf "\n%sDevOps Intelligence is running:%s\n" "$C_BOLD" "$C_RESET"
  printf "  UI:            http://localhost:%s\n" "$FRONTEND_PORT"
  printf "  AI Agent API:  http://127.0.0.1:%s\n" "$AI_AGENT_PORT"
  printf "  DevOps Engine: http://127.0.0.1:%s\n\n" "$DEVOPS_ENGINE_PORT"

  if [ "$detach" = "true" ]; then
    log_info "Running in background. Inspect logs with 'make logs' or stop with 'make stop'."
    return 0
  fi

  local cleanup_ran="false"
  cleanup_fg() {
    if [ "$cleanup_ran" = "true" ]; then
      return 0
    fi
    cleanup_ran="true"
    printf "\n"
    log_info "Shutting down services..."
    cmd_stop
  }
  trap cleanup_fg INT TERM EXIT

  log_info "Streaming logs (press Ctrl+C to stop all services)..."
  tail -n 20 -f "$LOG_DIR/devops-engine.log" "$LOG_DIR/ai-agent.log" "$LOG_DIR/frontend.log"
}

cmd_stop() {
  stop_pid_file "frontend"
  stop_pid_file "ai-agent"
  stop_pid_file "devops-engine"
}

run_compose() {
  local env_args=()
  if [ -f "$ROOT_DIR/.env" ]; then
    env_args=(--env-file "$ROOT_DIR/.env")
  elif [ -f "$COMPOSE_ENV_FILE" ]; then
    env_args=(--env-file "$COMPOSE_ENV_FILE")
  fi
  docker compose "${env_args[@]}" -f "$COMPOSE_FILE" "$@"
}

cmd_destroy() {
  local purge="false"
  while [ $# -gt 0 ]; do
    case "$1" in
      --purge)
        purge="true"
        shift
        ;;
      *)
        printf "Unknown destroy option: %s\n" "$1" >&2
        return 1
        ;;
    esac
  done

  cmd_stop

  if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1 && [ -f "$COMPOSE_FILE" ]; then
    log_info "Tearing down Docker Compose resources..."
    if [ "$purge" = "true" ]; then
      run_compose down -v --remove-orphans || true
    else
      run_compose down --remove-orphans || true
    fi
  fi

  rm -rf "$PID_DIR" "$LOG_DIR"
  log_pass "Removed .dev-pids and .dev-logs"

  if [ "$purge" = "true" ]; then
    rm -rf "$ROOT_DIR/ai-agent/.data" "$ROOT_DIR/ai-agent/.chroma" "$ROOT_DIR/frontend/dist"
    log_pass "Purged local runtime state (ai-agent/.data, ai-agent/.chroma, frontend/dist)"
  fi
}

cmd_status() {
  printf "\n%s=== DevOps Intelligence Status ===%s\n" "$C_BOLD" "$C_RESET"
  for svc in devops-engine ai-agent frontend; do
    local pid_file="$PID_DIR/$svc.pid"
    if [ -f "$pid_file" ]; then
      local pid
      pid="$(cat "$pid_file" 2>/dev/null || true)"
      if [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null; then
        printf "  %-14s running (PID %s)\n" "$svc:" "$pid"
      else
        printf "  %-14s stale PID file (%s)\n" "$svc:" "${pid:-unknown}"
      fi
    else
      printf "  %-14s stopped (no tracked PID)\n" "$svc:"
    fi
  done

  printf "\nHTTP Endpoints:\n"
  for entry in \
    "devops-engine|http://127.0.0.1:$DEVOPS_ENGINE_PORT/health" \
    "ai-agent|http://127.0.0.1:$AI_AGENT_PORT/health" \
    "frontend|http://localhost:$FRONTEND_PORT"; do
    local name="${entry%%|*}"
    local url="${entry#*|}"
    if curl -fsS --max-time 1 "$url" >/dev/null 2>&1; then
      printf "  %-14s %sreachable%s (%s)\n" "$name:" "$C_GREEN" "$C_RESET" "$url"
    else
      printf "  %-14s %sunreachable%s (%s)\n" "$name:" "$C_YELLOW" "$C_RESET" "$url"
    fi
  done

  printf "\nLLM Runtime:\n"
  check_llm_runtime

  if command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1 && [ -f "$COMPOSE_FILE" ]; then
    printf "\nDocker Compose:\n"
    run_compose ps || true
  fi
  printf "\n"
}

cmd_logs() {
  local target="${1:-all}"
  if [ "$target" = "all" ]; then
    tail -n 40 -f "$LOG_DIR/devops-engine.log" "$LOG_DIR/ai-agent.log" "$LOG_DIR/frontend.log"
  elif [ -f "$LOG_DIR/$target.log" ]; then
    tail -n 60 -f "$LOG_DIR/$target.log"
  else
    printf "Log not found for '%s' in %s\n" "$target" "$LOG_DIR" >&2
    return 1
  fi
}

cmd_test() {
  log_info "Running Go DevOps Engine tests..."
  (cd "$ROOT_DIR/devops-engine" && go test -count=1 ./... && go vet ./...)
  log_pass "Go DevOps Engine tests passed"

  log_info "Running Python AI Agent unit tests..."
  (cd "$ROOT_DIR/ai-agent" && ./.venv/bin/python -m unittest discover -s tests)
  log_pass "Python AI Agent tests passed"

  log_info "Running Frontend TypeScript check & production build..."
  (cd "$ROOT_DIR/frontend" && ./node_modules/.bin/tsc -p tsconfig.app.json --noEmit && npm run build)
  log_pass "Frontend build passed"
}

rewrite_container_host_url() {
  local url="$1"
  url="${url/\/\/localhost:/\/\/host.docker.internal:}"
  url="${url/\/\/127.0.0.1:/\/\/host.docker.internal:}"
  printf '%s' "$url"
}

cmd_docker_up() {
  cmd_precheck --mode docker
  if [ ! -f "$ROOT_DIR/.env" ] && [ -f "$ROOT_DIR/.env.example" ]; then
    cp "$ROOT_DIR/.env.example" "$ROOT_DIR/.env"
    log_pass "Created root .env from .env.example"
  fi
  load_ai_env
  log_info "Building and starting Docker Compose stack..."
  OLLAMA_BASE_URL="$(rewrite_container_host_url "${OLLAMA_BASE_URL:-http://host.docker.internal:11434}")" \
  LLM_BASE_URL="$(rewrite_container_host_url "${LLM_BASE_URL:-}")" \
    run_compose up --build -d
  run_compose ps
}

cmd_docker_down() {
  log_info "Stopping Docker Compose stack..."
  run_compose down --remove-orphans
}

main() {
  local cmd="${1:-help}"
  shift || true

  case "$cmd" in
    precheck)    cmd_precheck "$@" ;;
    setup)       cmd_setup "$@" ;;
    start)       cmd_start "$@" ;;
    stop)        cmd_stop "$@" ;;
    destroy)     cmd_destroy "$@" ;;
    status)      cmd_status "$@" ;;
    logs)        cmd_logs "$@" ;;
    test)        cmd_test "$@" ;;
    docker-up)   cmd_docker_up "$@" ;;
    docker-down) cmd_docker_down "$@" ;;
    help|-h|--help) usage ;;
    *)
      printf "Unknown command: %s\n\n" "$cmd" >&2
      usage
      return 1
      ;;
  esac
}

main "$@"
