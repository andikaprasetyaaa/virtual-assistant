"""ChatdollKit-inspired 3D Avatar emotion, animation, and cue entities."""

from __future__ import annotations

from dataclasses import dataclass, field
from enum import StrEnum


class AvatarEmotion(StrEnum):
    NEUTRAL = "neutral"
    HAPPY = "happy"
    SKEPTICAL = "skeptical"
    THINKING = "thinking"
    CONCERNED = "concerned"
    PROUD = "proud"
    SURPRISED = "surprised"
    WARM = "warm"


class AvatarAnimation(StrEnum):
    IDLE = "idle"
    NOD = "nod"
    SHAKE_HEAD = "shake_head"
    WAVE = "wave"
    TILT = "tilt"
    LEAN_IN = "lean_in"
    CLAP = "clap"


@dataclass(slots=True)
class AvatarCue:
    """A timed facial expression and body animation cue extracted from agent output."""

    emotion: AvatarEmotion
    animation: AvatarAnimation = AvatarAnimation.IDLE
    position_ratio: float = 0.0
    intensity: float = 0.85


@dataclass(slots=True)
class ParsedAvatarResponse:
    """Result of parsing ChatdollKit-style tags and CoT blocks from an LLM reply."""

    raw_text: str
    display_text: str
    spoken_text: str
    primary_emotion: AvatarEmotion = AvatarEmotion.NEUTRAL
    primary_animation: AvatarAnimation = AvatarAnimation.IDLE
    cues: list[AvatarCue] = field(default_factory=list)
