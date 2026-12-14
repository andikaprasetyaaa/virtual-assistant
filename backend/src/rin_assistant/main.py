"""CLI Entrypoint for launching the RIN Backend Server (FastAPI + WebSocket + Scheduler + Telegram)."""

from __future__ import annotations

import logging

import uvicorn

from rin_assistant.config import Settings


def main() -> None:
    settings = Settings()
    logging.basicConfig(
        level=getattr(logging, settings.log_level.upper(), logging.INFO),
        format="%(asctime)s | %(levelname)-8s | %(name)s | %(message)s",
    )
    uvicorn.run(
        "rin_assistant.interfaces.api.app:app",
        host=settings.api_host,
        port=settings.api_port,
        reload=False,
        log_level=settings.log_level.lower(),
    )


if __name__ == "__main__":
    main()
