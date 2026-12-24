"""Typed application configuration loaded from environment variables and `.env`."""

from __future__ import annotations

from pathlib import Path
from typing import Literal

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

PROJECT_ROOT = Path(__file__).resolve().parents[3]


class Settings(BaseSettings):
    """Centralized configuration for RIN Assistant.

    All secrets are supplied via `.env` or process environment variables.
    """

    model_config = SettingsConfigDict(
        env_file=(str(PROJECT_ROOT / ".env"), ".env"),
        env_file_encoding="utf-8",
        extra="ignore",
    )

    # Assistant persona
    assistant_name: str = Field(default="Rin")
    assistant_language: Literal["id", "en"] = Field(default="id")
    assistant_timezone: str = Field(default="Asia/Makassar")
    assistant_strictness: Literal["gentle", "balanced", "tough"] = Field(default="balanced")

    # LLM & Google ADK
    google_api_key: str = Field(default="")
    adk_model: str = Field(default="gemini-3.5-flash-lite")
    adk_advisor_model: str = Field(default="gemini-3.5-flash")
    openai_api_key: str = Field(default="")
    groq_api_key: str = Field(default="")

    # Telegram
    telegram_bot_token: str = Field(default="")
    telegram_allowed_chat_ids: str = Field(default="")
    telegram_webapp_url: str = Field(default="http://localhost:5173")
    telegram_voice_replies: bool = Field(default=True)

    # Local Natural Indonesian Neural Voice (OpenBMB VoxCPM2 48kHz via Apple MLX)
    # Optional fallback: lfm3_audio (LiquidAI/LFM3-Audio-2B-MLX-8bit)
    voice_engine: Literal["voxcpm2", "lfm3_audio", "none"] = Field(default="voxcpm2")
    voxcpm2_model: str = Field(default="mlx-community/VoxCPM2-8bit")
    voxcpm2_voice: str = Field(default="haerin_soft")
    voxcpm2_ref_audio_path: str = Field(default="")
    voxcpm2_ref_text: str = Field(default="")
    lfm3_audio_model: str = Field(default="LiquidAI/LFM3-Audio-2B-MLX-8bit")
    lfm3_audio_voice: str = Field(default="rin_korean_cute")

    # Speech-to-Text for fluent Indonesian mic & Telegram voice notes
    stt_provider: Literal["gemini", "lfm3_audio", "groq", "openai", "none"] = Field(
        default="gemini"
    )

    # Scheduler
    scheduler_enabled: bool = Field(default=True)
    reminder_check_interval_seconds: int = Field(default=30, ge=5)
    breakdown_nudge_interval_minutes: int = Field(default=30, ge=5)
    daily_morning_brief_hour: int = Field(default=8, ge=0, le=23)
    daily_evening_review_hour: int = Field(default=21, ge=0, le=23)

    # Storage & Knowledge Base
    data_dir: str = Field(default="./data")
    sqlite_db_path: str = Field(default="./data/rin_assistant.db")
    langgraph_checkpoint_db: str = Field(default="./data/langgraph_checkpoints.db")
    knowledge_dir: str = Field(default="./knowledge")

    # Neo4j AuraDB Knowledge Graph
    neo4j_enabled: bool = Field(default=False)
    neo4j_uri: str = Field(default="")
    neo4j_username: str = Field(default="neo4j")
    neo4j_password: str = Field(default="")
    neo4j_database: str = Field(default="neo4j")
    graph_extraction_model: str = Field(default="")
    graph_embedding_model: str = Field(default="gemini-embedding-001")
    graph_embedding_dim: int = Field(default=768, ge=64, le=3072)
    # Semantic memory: chat passages embedded locally (no cloud API). The Worker embeds queries
    # with the same model on Workers AI (@cf/baai/bge-m3), so keep the two in step.
    knowledge_embedding_model: str = Field(default="BAAI/bge-m3")
    knowledge_embedding_dim: int = Field(default=1024, ge=64, le=4096)
    knowledge_embedding_device: str = Field(default="auto")  # auto | mps | cuda | cpu
    # SIMILAR_TO between chats: cosine of their mean chunk vectors (bge-m3: 0.85 = clearly the same topic).
    knowledge_link_min_similarity: float = Field(default=0.85, ge=0.0, le=1.0)
    knowledge_link_top_k: int = Field(default=5, ge=1, le=50)
    # Links that touch a note Rin saved (source "rin"): a short note vs a whole chat scores lower.
    knowledge_note_link_min_similarity: float = Field(default=0.70, ge=0.0, le=1.0)

    # Project knowledge (embed_projects): where Andika's repositories live and which ones are his.
    # Repositories hosted under any other account, or whose documentation names the company, count
    # as company material ("work") and are only uploaded when he asks for that scope.
    project_roots: str = Field(default="~/Andika,~/Projects,~/OpenBot/Agents")
    project_personal_accounts: str = Field(default="andikaprasetyaaa")
    project_author_names: str = Field(
        default="andikaprasetyaaa,Andika,Andika Prasetya,I Putu Andika Prasetya,Dika"
    )
    # The names of the companies he works for, or "none". Only in .env: this repository is public.
    project_work_markers: str = Field(default="")
    # SIMILAR_TO between a project document and a past chat or another project's document. On his
    # projects, links below 0.74 were mostly "both are technical text".
    project_link_min_similarity: float = Field(default=0.74, ge=0.0, le=1.0)

    # API Server
    api_host: str = Field(default="0.0.0.0")
    api_port: int = Field(default=8000, ge=1, le=65535)
    cors_origins: str = Field(default="http://localhost:5173,http://127.0.0.1:5173")
    log_level: str = Field(default="INFO")

    def _resolve_path(self, raw: str) -> Path:
        p = Path(raw)
        if p.is_absolute():
            return p
        return (PROJECT_ROOT / p).resolve()

    @property
    def resolved_data_dir(self) -> Path:
        return self._resolve_path(self.data_dir)

    @property
    def resolved_sqlite_db(self) -> Path:
        return self._resolve_path(self.sqlite_db_path)

    @property
    def resolved_checkpoint_db(self) -> Path:
        return self._resolve_path(self.langgraph_checkpoint_db)

    @property
    def resolved_knowledge_dir(self) -> Path:
        return self._resolve_path(self.knowledge_dir)

    @property
    def has_gemini_key(self) -> bool:
        return bool(self.google_api_key.strip())

    @property
    def has_telegram_token(self) -> bool:
        return bool(self.telegram_bot_token.strip())

    @property
    def has_neo4j_config(self) -> bool:
        return bool(self.neo4j_enabled and self.neo4j_uri.strip() and self.neo4j_password.strip())

    @property
    def effective_graph_extraction_model(self) -> str:
        return self.graph_extraction_model.strip() or "gemini-3.1-flash-lite"

    @property
    def allowed_telegram_chat_ids(self) -> set[int]:
        ids: set[int] = set()
        for raw in self.telegram_allowed_chat_ids.split(","):
            token = raw.strip()
            if token and (token.isdigit() or (token.startswith("-") and token[1:].isdigit())):
                ids.add(int(token))
        return ids

    @property
    def cors_origin_list(self) -> list[str]:
        return [o.strip() for o in self.cors_origins.split(",") if o.strip()]
