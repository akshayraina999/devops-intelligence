SHELL := /usr/bin/env bash
DEVCTL := ./scripts/devctl.sh

.PHONY: help precheck setup start start-bg stop destroy destroy-purge status logs test docker-up docker-down

help: ## Show available targets
	@grep -E '^[a-zA-Z0-9_-]+:.*?## ' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  %-16s %s\n", $$1, $$2}'

precheck: ## Verify Go, Python, Node, ports, Docker/Minikube, and active LLM runtime (Ollama/llama.cpp)
	@$(DEVCTL) precheck --mode native

setup: ## Install Go/Python/Node dependencies and initialize .env templates
	@$(DEVCTL) setup

start: ## Run precheck and start all 3 services in the foreground (Ctrl+C stops all cleanly)
	@$(DEVCTL) start

start-bg: ## Run precheck and start all 3 services in the background (.dev-pids/ and .dev-logs/)
	@$(DEVCTL) start --detach

stop: ## Stop background native services
	@$(DEVCTL) stop

destroy: ## Stop native & Docker Compose services and remove temporary PID/log folders
	@$(DEVCTL) destroy

destroy-purge: ## Destroy services plus local DB/vector data and Docker volumes
	@$(DEVCTL) destroy --purge

status: ## Show service status, health endpoints, LLM runtime, and Docker containers
	@$(DEVCTL) status

logs: ## Tail logs for background services (pass SVC=ai-agent to filter)
	@$(DEVCTL) logs $(SVC)

test: ## Run Go, Python, and Frontend test/build verification suites
	@$(DEVCTL) test

docker-up: ## Run Docker precheck and launch full stack with Docker Compose
	@$(DEVCTL) docker-up

docker-down: ## Stop Docker Compose stack
	@$(DEVCTL) docker-down
