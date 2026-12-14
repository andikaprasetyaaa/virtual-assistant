"""ChatdollKit-inspired inline `[face:...]` and `[anim:...]` tag parser.

Extracts avatar expressions and body gestures from raw LLM responses, strips
`<thinking>...</thinking>` CoT reasoning blocks, and produces natural spoken
text free of markdown artifacts for neural TTS synthesis.
"""

from __future__ import annotations

import re

from rin_assistant.domain.entities.avatar import (
    AvatarAnimation,
    AvatarCue,
    AvatarEmotion,
    ParsedAvatarResponse,
)

_THINKING_RE = re.compile(r"<thinking>.*?</thinking>", re.DOTALL | re.IGNORECASE)
_TAG_RE = re.compile(r"\[(face|anim)\s*:\s*([a-zA-Z0-9_\-]+)\]", re.IGNORECASE)
_CODE_BLOCK_RE = re.compile(r"```.*?```", re.DOTALL)
_INLINE_CODE_RE = re.compile(r"`([^`]+)`")
_MARKDOWN_LINK_RE = re.compile(r"\[([^\]]+)\]\([^\)]+\)")
_MARKDOWN_STYLE_RE = re.compile(r"[*_~#>]+")
_WHITESPACE_RE = re.compile(r"\s+")

_EMOTION_ALIASES: dict[str, AvatarEmotion] = {
    "neutral": AvatarEmotion.NEUTRAL,
    "calm": AvatarEmotion.NEUTRAL,
    "happy": AvatarEmotion.HAPPY,
    "joy": AvatarEmotion.HAPPY,
    "smile": AvatarEmotion.HAPPY,
    "fun": AvatarEmotion.WARM,
    "warm": AvatarEmotion.WARM,
    "caring": AvatarEmotion.WARM,
    "relaxed": AvatarEmotion.WARM,
    "skeptical": AvatarEmotion.SKEPTICAL,
    "critical": AvatarEmotion.SKEPTICAL,
    "angry": AvatarEmotion.SKEPTICAL,
    "doubt": AvatarEmotion.SKEPTICAL,
    "firm": AvatarEmotion.SKEPTICAL,
    "thinking": AvatarEmotion.THINKING,
    "focus": AvatarEmotion.THINKING,
    "analytical": AvatarEmotion.THINKING,
    "concerned": AvatarEmotion.CONCERNED,
    "worried": AvatarEmotion.CONCERNED,
    "sorrow": AvatarEmotion.CONCERNED,
    "sad": AvatarEmotion.CONCERNED,
    "proud": AvatarEmotion.PROUD,
    "confident": AvatarEmotion.PROUD,
    "surprised": AvatarEmotion.SURPRISED,
    "shock": AvatarEmotion.SURPRISED,
}

_ANIMATION_ALIASES: dict[str, AvatarAnimation] = {
    "idle": AvatarAnimation.IDLE,
    "nod": AvatarAnimation.NOD,
    "agree": AvatarAnimation.NOD,
    "shake": AvatarAnimation.SHAKE_HEAD,
    "shake_head": AvatarAnimation.SHAKE_HEAD,
    "no": AvatarAnimation.SHAKE_HEAD,
    "wave": AvatarAnimation.WAVE,
    "greet": AvatarAnimation.WAVE,
    "tilt": AvatarAnimation.TILT,
    "curious": AvatarAnimation.TILT,
    "lean": AvatarAnimation.LEAN_IN,
    "lean_in": AvatarAnimation.LEAN_IN,
    "clap": AvatarAnimation.CLAP,
    "celebrate": AvatarAnimation.CLAP,
}


class AvatarTagParser:
    """Stateless parser converting tagged LLM replies into synchronized 3D avatar cues."""

    @classmethod
    def parse(
        cls,
        raw_text: str,
        default_emotion: AvatarEmotion = AvatarEmotion.NEUTRAL,
        default_animation: AvatarAnimation = AvatarAnimation.IDLE,
    ) -> ParsedAvatarResponse:
        without_thinking = _THINKING_RE.sub("", raw_text).strip()
        total_len = max(len(without_thinking), 1)

        cues: list[AvatarCue] = []
        current_emotion = default_emotion
        current_animation = default_animation

        for match in _TAG_RE.finditer(without_thinking):
            kind = match.group(1).lower()
            value = match.group(2).lower()
            pos_ratio = round(match.start() / total_len, 3)

            if kind == "face":
                current_emotion = _EMOTION_ALIASES.get(value, AvatarEmotion.NEUTRAL)
                cues.append(
                    AvatarCue(
                        emotion=current_emotion,
                        animation=current_animation,
                        position_ratio=pos_ratio,
                    )
                )
            elif kind == "anim":
                current_animation = _ANIMATION_ALIASES.get(value, AvatarAnimation.IDLE)
                cues.append(
                    AvatarCue(
                        emotion=current_emotion,
                        animation=current_animation,
                        position_ratio=pos_ratio,
                    )
                )

        display_text = _TAG_RE.sub("", without_thinking).strip()
        display_text = re.sub(r"\n{3,}", "\n\n", display_text)

        spoken_text = cls._to_natural_speech(display_text)

        if cues:
            primary_emotion = cues[0].emotion
            primary_animation = next(
                (c.animation for c in cues if c.animation != AvatarAnimation.IDLE),
                cues[0].animation,
            )
        else:
            primary_emotion = cls._infer_emotion_from_text(display_text, default_emotion)
            primary_animation = cls._infer_animation_from_emotion(
                primary_emotion, default_animation
            )
            cues = [AvatarCue(emotion=primary_emotion, animation=primary_animation, position_ratio=0.0)]

        return ParsedAvatarResponse(
            raw_text=raw_text,
            display_text=display_text,
            spoken_text=spoken_text,
            primary_emotion=primary_emotion,
            primary_animation=primary_animation,
            cues=cues,
        )

    @staticmethod
    def _to_natural_speech(text: str) -> str:
        """Sanitize markdown and emoji symbols into crisp, natural prose for neural TTS."""
        cleaned = _CODE_BLOCK_RE.sub(" detail teknisnya ada di layar ya. ", text)
        cleaned = _MARKDOWN_LINK_RE.sub(r"\1", cleaned)
        cleaned = _INLINE_CODE_RE.sub(r"\1", cleaned)
        cleaned = _MARKDOWN_STYLE_RE.sub(" ", cleaned)
        cleaned = cleaned.replace("|", ", ").replace("—", ", ")
        # Strip emojis/pictographs that cause awkward TTS pauses
        cleaned = re.sub(r"[\U00010000-\U0010ffff\u2600-\u27bf]", " ", cleaned)
        cleaned = _WHITESPACE_RE.sub(" ", cleaned).strip()
        # Keep voice reply punchy; long checklists remain readable on screen.
        if len(cleaned) > 950:
            cutoff = cleaned.rfind(".", 0, 920)
            if cutoff > 400:
                cleaned = cleaned[: cutoff + 1] + " Sisanya sudah aku tampilkan rapi di panel ya."
            else:
                cleaned = cleaned[:900].rstrip() + "..."
        return cleaned

    @staticmethod
    def _infer_emotion_from_text(text: str, fallback: AvatarEmotion) -> AvatarEmotion:
        lower = text.lower()
        pushback_markers = (
            "tunggu dulu",
            "kurang realistis",
            "terlalu mepet",
            "aku harus jujur",
            "aku tolak",
            "overload",
            "red flag",
            "pushback",
            "not realistic",
            "scope creep",
        )
        if any(m in lower for m in pushback_markers):
            return AvatarEmotion.SKEPTICAL
        if any(m in lower for m in ("keren", "mantap", "selesai", "bagus banget", "great job", "congrats")):
            return AvatarEmotion.PROUD
        if any(m in lower for m in ("hati-hati", "overdue", "terlambat", "deadline mepet", "burnout")):
            return AvatarEmotion.CONCERNED
        if any(m in lower for m in ("mari kita pecah", "langkah", "analisis", "breakdown", "step")):
            return AvatarEmotion.THINKING
        return fallback

    @staticmethod
    def _infer_animation_from_emotion(
        emotion: AvatarEmotion, fallback: AvatarAnimation
    ) -> AvatarAnimation:
        mapping = {
            AvatarEmotion.SKEPTICAL: AvatarAnimation.SHAKE_HEAD,
            AvatarEmotion.CONCERNED: AvatarAnimation.TILT,
            AvatarEmotion.HAPPY: AvatarAnimation.NOD,
            AvatarEmotion.PROUD: AvatarAnimation.CLAP,
            AvatarEmotion.THINKING: AvatarAnimation.TILT,
            AvatarEmotion.WARM: AvatarAnimation.LEAN_IN,
        }
        return mapping.get(emotion, fallback)
