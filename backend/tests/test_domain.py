"""Unit tests for Domain Services: AvatarTagParser & CriticalPushbackPolicy."""

from __future__ import annotations

from datetime import UTC, datetime, timedelta

from rin_assistant.domain.entities.avatar import AvatarAnimation, AvatarEmotion
from rin_assistant.domain.entities.ticket import Ticket, TicketPriority, TicketStatus
from rin_assistant.domain.services.avatar_tag_parser import AvatarTagParser
from rin_assistant.domain.services.pushback_policy import CriticalPushbackPolicy


def test_avatar_tag_parser_extracts_cues_and_strips_thinking() -> None:
    raw = (
        "<thinking>Internal reasoning should never be spoken.</thinking>\n"
        "[face:skeptical][anim:shake_head] Tunggu dulu, **deadline malam ini** terlalu mepet! "
        "[face:warm][anim:nod] Yuk kita potong ke `MVP` dulu ya."
    )
    parsed = AvatarTagParser.parse(raw)

    assert "Internal reasoning" not in parsed.display_text
    assert "[face:" not in parsed.display_text
    assert "[anim:" not in parsed.spoken_text
    assert "**" not in parsed.spoken_text
    assert "`" not in parsed.spoken_text
    assert parsed.primary_emotion == AvatarEmotion.SKEPTICAL
    assert parsed.primary_animation == AvatarAnimation.SHAKE_HEAD
    assert len(parsed.cues) == 4


def test_avatar_tag_parser_infers_pushback_without_explicit_tags() -> None:
    parsed = AvatarTagParser.parse("Aku harus jujur, rencana ini terlalu mepet dan rawan overload.")
    assert parsed.primary_emotion == AvatarEmotion.SKEPTICAL
    assert parsed.primary_animation == AvatarAnimation.SHAKE_HEAD


def test_critical_pushback_challenges_impossible_deadline_and_overload() -> None:
    now = datetime(2026, 12, 14, 10, 0, tzinfo=UTC)
    overdue_1 = Ticket(
        id="t1",
        code="RIN-001",
        title="Overdue report",
        priority=TicketPriority.HIGH,
        status=TicketStatus.IN_PROGRESS,
        deadline=now - timedelta(hours=5),
        estimated_minutes=120,
    )
    overdue_2 = Ticket(
        id="t2",
        code="RIN-002",
        title="Fix payment webhook",
        priority=TicketPriority.CRITICAL,
        status=TicketStatus.TODO,
        deadline=now - timedelta(hours=2),
        estimated_minutes=90,
    )
    policy = CriticalPushbackPolicy(strictness="balanced", language="id")

    assessment = policy.evaluate_task(
        title="Bangun semua fitur lengkap malam ini",
        description="",
        priority=TicketPriority.CRITICAL,
        estimated_minutes=300,
        deadline=now + timedelta(hours=2),
        active_tickets=[overdue_1, overdue_2],
        now=now,
    )

    assert assessment.should_pushback is True
    assert assessment.verdict == "pushback"
    assert assessment.risk_score >= 70
    assert len(assessment.objections) >= 3
    assert len(assessment.counter_proposals) >= 2
    assert assessment.suggested_deadline is not None
    assert assessment.suggested_deadline > now + timedelta(hours=2)


def test_critical_pushback_approves_realistic_scoped_task() -> None:
    now = datetime(2026, 12, 14, 10, 0, tzinfo=UTC)
    policy = CriticalPushbackPolicy(strictness="balanced", language="id")

    assessment = policy.evaluate_task(
        title="Tulis unit test untuk modul parser",
        description="Cover happy path, tag aliases, dan stripping markdown untuk TTS.",
        priority=TicketPriority.MEDIUM,
        estimated_minutes=45,
        deadline=now + timedelta(days=3),
        active_tickets=[],
        now=now,
    )

    assert assessment.should_pushback is False
    assert assessment.verdict == "approved"
    assert assessment.risk_score < 35
