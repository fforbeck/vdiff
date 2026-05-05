.PHONY: dev link clean release-patch release-minor release-major pack-dry publish build help

# ── Development ──────────────────────────────────────────────

dev: ## Build dev bundle (local API) and link globally
	VDIFF_API_BASE_URL=http://localhost:3000 pnpm build && pnpm link --global

link: ## Just re-link (no rebuild)
	pnpm link --global

# ── Release builds ───────────────────────────────────────────

build: ## Build bundle for npm
	pnpm build
	@echo ""
	@echo "  Build ready → dist/index.cjs"
	@echo "  Next: make publish"

# ── Version & publish ────────────────────────────────────────

release-patch: ## Bump patch version (0.1.0 → 0.1.1)
	pnpm release:patch

release-minor: ## Bump minor version (0.1.0 → 0.2.0)
	pnpm release:minor

release-major: ## Bump major version (0.1.0 → 1.0.0)
	pnpm release:major

pack-dry: ## List files that would go into the npm tarball (no .tgz written)
	npm pack --dry-run

publish: ## Publish to npm (prepublishOnly runs tests + build)
	pnpm publish:npm

# ── Utility ──────────────────────────────────────────────────

clean: ## Remove dist artifacts
	rm -rf dist

help: ## Show available targets
	@grep -E '^[a-z-]+:.*##' $(MAKEFILE_LIST) | awk -F ':.*## ' '{printf "  %-16s %s\n", $$1, $$2}'
