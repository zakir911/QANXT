# QA NXT developer commands. Cross-platform equivalents live in scripts/.
SHELL := /bin/bash
.DEFAULT_GOAL := help

.PHONY: help setup dev test build migrate db-reset api worker console demo-bank clean \
	docker-up docker-down docker-logs docker-reset lint verify verify-all verify-product \
	verify-continuous-quality verify-security verify-autonomous-qa verify-complete-manual-testing golden demo \
	demo-continuous-quality lab lab-stop scan-repository-secrets audit-package verify-self verify-mutations

help: ## Show available commands
	@grep -E '^[a-zA-Z_-]+:.*?## .*$$' $(MAKEFILE_LIST) | awk 'BEGIN {FS = ":.*?## "}; {printf "  \033[36m%-14s\033[0m %s\n", $$1, $$2}'

setup: ## Install all dependencies and prepare the local database
	@bash scripts/setup.sh

dev: ## Run the full local stack (db, redis, api, worker, console, demo bank)
	@bash scripts/dev.sh

test: ## Run every test suite (.NET + Node)
	@bash scripts/test.sh

verify: ## Build everything and run the full test suite (what CI runs)
	@bash scripts/verify.sh

verify-all: ## Independent verification: start the stack, run every verification suite, collect evidence
	@bash scripts/verify-all.sh

verify-product: ## Prove the product against the test lab: golden suite, evidence, reports, certification
	@bash scripts/verify-product

verify-continuous-quality: ## Prove continuous quality: CI, contracts, schedules, gates, a11y, visual — and traceability
	@bash scripts/verify-continuous-quality

verify-security: ## Prove the security engine against the vulnerable labs, with its scope guard
	@bash scripts/verify-security

verify-self: ## The tool's own security: NuGet and npm advisories, its package, and its own passive checks at the API and the shipped console
	@bash scripts/verify-self

verify-mutations: ## Break every check on purpose and see whether its tests notice (writes verification/mutation-report.md)
	@node scripts/mutation-run.mjs --suite all --per-file 6

scan-repository-secrets: ## Keys and passwords committed to a checkout (FOLDER=path, default .); never prints a value
	@node packages/security-engine/cli/scan-repository-secrets.mjs $(or $(FOLDER),.)

audit-package: ## Keys, passwords and customer data inside the tool's own shipped folders; exits 1 on any unexplained finding
	@node packages/security-engine/cli/audit-package.mjs .

verify-autonomous-qa: ## Prove the autonomous agent: plan, refuse, ask, execute — and trace every requirement
	@bash scripts/verify-autonomous-qa

verify-complete-manual-testing: ## Prove form-level testing end to end with AI disabled, against the golden form lab
	@bash scripts/verify-complete-manual-testing

golden: ## Run the golden test suite against a running platform and test lab
	@bash scripts/run-golden-tests --all

demo: ## Run the sixteen-step product demonstration and record it
	@bash scripts/run-product-demo

demo-continuous-quality: ## One release cycle end to end: a change, the gate, the notification, the fix
	@bash scripts/run-continuous-quality-demo

lab: ## Start the six test-lab applications
	@bash test-lab/scripts/lab-ctl.sh start

lab-stop: ## Stop the test-lab applications
	@bash test-lab/scripts/lab-ctl.sh stop

build: ## Build all applications
	@dotnet build apps/api/QaNxt.sln -c Release
	@pnpm -r build

migrate: ## Apply EF Core migrations to the configured database
	@bash scripts/migrate.sh

db-reset: ## Drop, recreate and re-migrate the local database (destructive)
	@bash scripts/db-reset.sh

api: ## Run the control plane API only
	@DATABASE_URL="$${DATABASE_URL:-Host=localhost;Port=5432;Database=qanxt;Username=qanxt;Password=qanxt}" dotnet run --project apps/api/src/QaNxt.Api

worker: ## Run a browser worker only
	@pnpm --filter @qa-nxt/browser-worker start

console: ## Run the web console only
	@pnpm --filter @qa-nxt/web-console dev

demo-bank: ## Run the demo banking application only
	@pnpm --filter @qa-nxt/demo-bank start

lint: ## Lint all Node packages
	@pnpm -r lint

# --project-directory is what makes the repository-root .env the one compose reads; without
# it compose looks beside the compose file and every secret comes back missing.
COMPOSE := docker compose -f infrastructure/docker/docker-compose.yml --project-directory .

docker-up: ## Start the full stack with Docker Compose
	@SOURCE_COMMIT_COUNT=$$(git rev-list --count HEAD 2>/dev/null) SOURCE_COMMIT=$$(git rev-parse --short=7 HEAD 2>/dev/null) \
	  $(COMPOSE) up --build -d

docker-down: ## Stop the Docker Compose stack, keeping the database
	@$(COMPOSE) down

docker-logs: ## Follow the logs of the Docker Compose stack
	@$(COMPOSE) logs -f

docker-reset: ## Stop the stack and delete its data (destructive)
	@$(COMPOSE) down -v

clean: ## Remove build output
	@find . -type d \( -name bin -o -name obj -o -name dist -o -name node_modules \) -prune -exec rm -rf {} + 2>/dev/null || true
