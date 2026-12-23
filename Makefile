# Everything runs in Docker; the host needs only Docker and make (no Node.js, no Python).
# `make help` lists the targets.

COMPOSE := docker compose
API     := $(COMPOSE) run --rm api
WEB     := $(COMPOSE) run --rm web

.DEFAULT_GOAL := help
.PHONY: help up down reset logs ps smoke check lint typecheck test \
        be-lint be-format be-typecheck be-test be-migrate be-seed be-lock openapi openapi-check \
        fe-install fe-lint fe-format fe-typecheck fe-test fe-build fe-mock

help: ## List the targets
	@grep -E '^[a-z-]+:.*## ' $(MAKEFILE_LIST) | awk -F':.*## ' '{printf "  %-14s %s\n", $$1, $$2}'

# --- Stack -------------------------------------------------------------------------------------

up: ## Build and start db, api and web; wait until all are healthy
	$(COMPOSE) up -d --build --wait

down: ## Stop the stack (keeps the database volume)
	$(COMPOSE) down

reset: ## Stop the stack and delete its volumes (database and node_modules)
	$(COMPOSE) down -v

logs: ## Follow the logs of all services
	$(COMPOSE) logs -f

ps: ## Show service status
	$(COMPOSE) ps

smoke: ## Run the smoke test against the running stack
	./scripts/smoke.sh

# --- Both sides --------------------------------------------------------------------------------

check: lint typecheck openapi-check test ## Everything CI runs, except the build and the smoke test

lint: be-lint fe-lint ## Lint and format-check both sides

typecheck: be-typecheck fe-typecheck ## Type-check both sides

test: be-test fe-test ## Run both test suites

# --- Backend -----------------------------------------------------------------------------------

be-lint: ## ruff check and ruff format --check
	$(API) uv run ruff check .
	$(API) uv run ruff format --check .

be-format: ## Apply ruff fixes and formatting
	$(API) uv run ruff check --fix .
	$(API) uv run ruff format .

be-typecheck: ## mypy --strict on app/
	$(API) uv run mypy app

be-test: ## pytest against kappa_test with the coverage gates (85% app/, 100% app/stats/)
	$(API) sh -c "uv run pytest -q --cov=app && uv run coverage report --include='app/stats/*' --fail-under=100"

be-migrate: ## alembic upgrade head
	$(API) uv run alembic upgrade head

be-seed: ## Wipe and reseed the demo data
	$(API) uv run python -m app.seed --reset

be-lock: ## Re-resolve backend/uv.lock after editing pyproject.toml, then rebuild the image
	$(API) uv lock
	$(COMPOSE) build api

openapi: ## Regenerate docs/openapi.json from the application
	$(API) uv run python -m app.export_openapi > docs/openapi.json

# -T: no pseudo-terminal, which would turn every "\n" of the output into "\r\n".
openapi-check: ## Fail when docs/openapi.json is not what the application generates
	@$(COMPOSE) run --rm -T api uv run python -m app.export_openapi | diff -u docs/openapi.json - \
		|| { echo "docs/openapi.json is stale: run 'make openapi' and commit the result."; exit 1; }
	@echo "docs/openapi.json is current."

# --- Frontend ----------------------------------------------------------------------------------

fe-install: ## Install frontend dependencies from package.json (refreshes the lockfile and the volume)
	$(WEB) npm install

fe-lint: ## eslint (zero warnings) and prettier --check
	$(WEB) npm run lint

fe-format: ## Apply prettier formatting
	$(WEB) npm run format

fe-typecheck: ## tsc --noEmit
	$(WEB) npm run typecheck

fe-test: ## vitest, single run
	$(WEB) npm test -- --run

fe-build: ## Type-check and build the production bundle
	$(WEB) npm run build

fe-mock: ## Run the web app alone against the MSW mock API
	$(COMPOSE) run --rm -e VITE_API_MOCK=1 --service-ports web npm run dev
