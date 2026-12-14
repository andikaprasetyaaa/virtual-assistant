"""Modular Skill & External System Connector Ports (Orchestrator Extensibility)."""

from __future__ import annotations

from abc import ABC, abstractmethod
from dataclasses import dataclass, field
from typing import Any


@dataclass(slots=True)
class SkillMetadata:
    name: str
    category: str
    description: str
    parameters_schema: dict[str, Any] = field(default_factory=dict)
    enabled: bool = True


@dataclass(slots=True)
class SkillResult:
    success: bool
    summary: str
    data: dict[str, Any] = field(default_factory=dict)


class Skill(ABC):
    """Self-contained modular capability usable by ADK agents, LangGraph, API, or Telegram."""

    @property
    @abstractmethod
    def metadata(self) -> SkillMetadata: ...

    @abstractmethod
    async def execute(self, params: dict[str, Any]) -> SkillResult: ...


class IntegrationConnector(ABC):
    """Port for plugging in future external systems (Calendar, Notion, GitHub, MCP, Webhooks)."""

    @property
    @abstractmethod
    def name(self) -> str: ...

    @property
    @abstractmethod
    def description(self) -> str: ...

    @abstractmethod
    def is_configured(self) -> bool: ...

    @abstractmethod
    async def invoke(self, action: str, payload: dict[str, Any]) -> dict[str, Any]: ...
