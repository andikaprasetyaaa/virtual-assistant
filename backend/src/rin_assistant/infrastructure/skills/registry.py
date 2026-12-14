"""Skill & External Connector registries for orchestrator extensibility."""

from __future__ import annotations

from typing import Any

from rin_assistant.domain.ports.skills import (
    IntegrationConnector,
    Skill,
    SkillMetadata,
    SkillResult,
)


class SkillRegistry:
    """Central catalog of modular agent skills."""

    def __init__(self) -> None:
        self._skills: dict[str, Skill] = {}

    def register(self, skill: Skill) -> None:
        self._skills[skill.metadata.name] = skill

    def get(self, name: str) -> Skill | None:
        return self._skills.get(name)

    def list_metadata(self) -> list[SkillMetadata]:
        return [s.metadata for s in self._skills.values()]

    async def execute(self, name: str, params: dict[str, Any]) -> SkillResult:
        skill = self._skills.get(name)
        if skill is None:
            return SkillResult(success=False, summary=f"Skill '{name}' is not registered.")
        if not skill.metadata.enabled:
            return SkillResult(success=False, summary=f"Skill '{name}' is currently disabled.")
        return await skill.execute(params)


class ConnectorRegistry:
    """Central catalog of external system integration connectors (Webhooks, MCP, Calendar, etc.)."""

    def __init__(self) -> None:
        self._connectors: dict[str, IntegrationConnector] = {}

    def register(self, connector: IntegrationConnector) -> None:
        self._connectors[connector.name] = connector

    def get(self, name: str) -> IntegrationConnector | None:
        return self._connectors.get(name)

    def list_connectors(self) -> list[dict[str, Any]]:
        return [
            {
                "name": c.name,
                "description": c.description,
                "configured": c.is_configured(),
            }
            for c in self._connectors.values()
        ]

    async def invoke(self, name: str, action: str, payload: dict[str, Any]) -> dict[str, Any]:
        connector = self._connectors.get(name)
        if connector is None:
            return {"ok": False, "error": f"Connector '{name}' is not registered."}
        return await connector.invoke(action, payload)
