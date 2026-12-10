# BackendBhai — Makefile
# Source: dev4.md §6.8
# Author: Dev 5 (Abhinav) — drafted for Dev 4 to refine

COMPOSE := docker compose -f docker-compose.yml -f docker-compose.demo.yml

.PHONY: up down seed reset-db logs demo dev stop clean test

# ─── Stack Management ────────────────────────────────────────────────

up: ## Start the full stack
	$(COMPOSE) up --build

up-d: ## Start in detached mode
	$(COMPOSE) up -d --build

down: ## Stop everything
	$(COMPOSE) down

stop: ## Stop without removing containers
	$(COMPOSE) stop

# ─── Database ────────────────────────────────────────────────────────

seed: ## Populate demo data (50+ diverse requests)
	node scripts/seed.js

reset-db: ## Drop and recreate both databases, then re-seed
	$(COMPOSE) down -v
	$(COMPOSE) up -d postgres redis
	node -e "setTimeout(()=>{}, 5000)"
	node scripts/init-db.js
	$(MAKE) seed

# ─── Logs & Debug ────────────────────────────────────────────────────

logs: ## Tail all service logs
	$(COMPOSE) logs -f

logs-core: ## Tail DevTools server logs only
	$(COMPOSE) logs -f devtools-core

logs-otel: ## Tail OTel Collector logs only
	$(COMPOSE) logs -f otel-collector

# ─── Development ─────────────────────────────────────────────────────

dev: ## Start infrastructure + run services locally
	$(COMPOSE) up -d postgres redis otel-collector
	@echo "Infrastructure started. Run services locally with:"
	@echo "  pnpm --filter devtools-core dev"

# ─── Demo ────────────────────────────────────────────────────────────

demo: ## One command: fresh stack + seeded data, ready to present
	$(COMPOSE) up -d --build
	@echo "Waiting for services to be healthy..."
	node -e "setTimeout(()=>{}, 10000)"
	$(MAKE) seed
	@echo ""
	@echo "✅ BackendBhai is ready!"
	@echo "   DevTools UI:       http://localhost:4001"
	@echo "   Error Injector UI: http://localhost:4002"
	@echo "   Amazon Storefront: http://localhost:4003"
	@echo "   API Gateway:       http://localhost:3000"
	@echo ""

# ─── Testing ─────────────────────────────────────────────────────────

test: ## Run all tests
	pnpm -r test

test-contract: ## Run API contract validation tests
	cd tests/contract && pnpm test

# ─── Cleanup ─────────────────────────────────────────────────────────

clean: ## Stop everything and remove volumes + build cache
	$(COMPOSE) down -v --remove-orphans
	docker system prune -f
