"""Extensible external system connectors (Webhook + MCP-ready bridge scaffold)."""

from __future__ import annotations

from typing import Any
from urllib.parse import urlparse

import httpx

from rin_assistant.domain.ports.skills import IntegrationConnector


class WebhookConnector(IntegrationConnector):
    """Triggers outbound webhooks to external orchestrators (n8n, Zapier, Notion, GitHub Actions)."""

    def __init__(self, allowed_hosts: set[str] | None = None) -> None:
        self._allowed_hosts = allowed_hosts

    @property
    def name(self) -> str:
        return "webhook"

    @property
    def description(self) -> str:
        return "Send structured JSON events to external automation webhooks (n8n, Zapier, custom APIs)."

    def is_configured(self) -> bool:
        return True

    async def invoke(self, action: str, payload: dict[str, Any]) -> dict[str, Any]:
        if action != "post":
            return {"ok": False, "error": f"Unsupported webhook action: {action}"}
        url = str(payload.get("url", "")).strip()
        if not url.startswith(("https://", "http://")):
            return {"ok": False, "error": "Webhook requires a valid http(s) URL."}
        host = urlparse(url).hostname or ""
        if self._allowed_hosts is not None and host not in self._allowed_hosts:
            return {"ok": False, "error": f"Host '{host}' is not in allowed webhook hosts."}

        body = payload.get("body", {})
        async with httpx.AsyncClient(timeout=10.0) as client:
            resp = await client.post(url, json=body)
            return {
                "ok": resp.is_success,
                "status_code": resp.status_code,
                "response_preview": resp.text[:400],
            }


class ExternalSystemBridgeConnector(IntegrationConnector):
    """Extensible MCP / Personal Systems Connector Hub ready for user integrations."""

    def __init__(self) -> None:
        self._endpoints: dict[str, str] = {}

    def register_endpoint(self, system_name: str, description: str) -> None:
        self._endpoints[system_name] = description

    @property
    def name(self) -> str:
        return "personal_systems_bridge"

    @property
    def description(self) -> str:
        return (
            "Extensible integration hub for connecting Calendar, Notion, GitHub, Jira, or MCP "
            "servers later without modifying core assistant logic."
        )

    def is_configured(self) -> bool:
        return bool(self._endpoints)

    async def invoke(self, action: str, payload: dict[str, Any]) -> dict[str, Any]:
        if action == "list_systems":
            return {"ok": True, "connected_systems": self._endpoints}
        return {
            "ok": False,
            "error": (
                f"External system action '{action}' is ready as a plugin hook. "
                "Register an adapter in ConnectorRegistry or attach an MCP toolset to activate it."
            ),
            "received_payload": payload,
        }
