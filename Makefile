SHELL := /bin/zsh
PATH := $(HOME)/.local/node/bin:$(HOME)/.local/bin:$(PATH)
export PATH

.PHONY: dev backend frontend test lint build-frontend typecheck deploy-cloudflare tunnel

dev:
	./scripts/dev.sh

backend:
	cd backend && .venv/bin/python -m rin_assistant.main

frontend:
	cd frontend && npm run dev

test:
	cd backend && .venv/bin/pytest -v

lint:
	cd backend && .venv/bin/ruff check src tests

typecheck:
	cd frontend && npm run typecheck

build-frontend:
	cd frontend && npm run build

deploy-cloudflare:
	cd frontend && npm run cf:deploy

tunnel:
	./scripts/tunnel_cloudflare.sh
