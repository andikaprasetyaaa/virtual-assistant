"""Deterministic Critical Pushback & Task Breakdown Domain Policy.

Evaluates deadline realism, active workload collisions, scope ambiguity, and
backlog pressure so RIN delivers grounded devil's-advocate pushback paired with
actionable counter-proposals and atomic subtasks.
"""

from __future__ import annotations

from datetime import UTC, datetime, timedelta
from typing import Literal

from rin_assistant.domain.entities.ticket import (
    CriticalAssessment,
    Ticket,
    TicketPriority,
)

STRICTNESS_OFFSETS: dict[str, int] = {
    "gentle": -10,
    "balanced": 0,
    "tough": 12,
}

VAGUE_KEYWORDS = (
    "semua",
    "semuanya",
    "lengkap",
    "full",
    "secepatnya",
    "asap",
    "besok jadi",
    "malam ini selesai",
    "everything",
    "all features",
    "complete system",
    "perfect",
)


class CriticalPushbackPolicy:
    """Pure domain policy computing objective pushback risk and breakdown plans."""

    def __init__(
        self,
        strictness: Literal["gentle", "balanced", "tough"] = "balanced",
        language: Literal["id", "en"] = "id",
        max_focused_hours_per_day: float = 5.5,
    ) -> None:
        self.strictness = strictness
        self.language = language
        self.max_focused_hours_per_day = max_focused_hours_per_day

    def evaluate_task(
        self,
        *,
        title: str,
        description: str,
        priority: TicketPriority,
        estimated_minutes: int,
        deadline: datetime | None,
        active_tickets: list[Ticket],
        now: datetime | None = None,
    ) -> CriticalAssessment:
        ref = now or datetime.now(UTC)
        risk = 10 + STRICTNESS_OFFSETS.get(self.strictness, 0)
        objections: list[str] = []
        counter_proposals: list[str] = []

        overdue_tickets = [t for t in active_tickets if t.is_overdue(ref)]
        high_active = [
            t
            for t in active_tickets
            if t.is_active and t.priority in (TicketPriority.HIGH, TicketPriority.CRITICAL)
        ]
        total_active_minutes = sum(t.estimated_minutes for t in active_tickets if t.is_active)

        suggested_deadline: datetime | None = deadline

        # 1. Deadline feasibility vs estimated effort
        if deadline is not None:
            dl = deadline if deadline.tzinfo else deadline.replace(tzinfo=UTC)
            hours_available = (dl - ref).total_seconds() / 3600.0
            required_hours = max(estimated_minutes / 60.0, 0.25)

            if hours_available <= 0:
                risk += 55
                objections.append(
                    self._t(
                        "Deadline yang diminta sudah lewat atau tidak menyisakan waktu eksekusi.",
                        "The requested deadline has already passed or leaves zero execution window.",
                    )
                )
                suggested_deadline = ref + timedelta(hours=max(4, int(required_hours * 2)))
            else:
                usable_days = max(hours_available / 24.0, 0.1)
                realistic_capacity_hours = min(
                    hours_available * 0.72,
                    usable_days * self.max_focused_hours_per_day,
                )
                # Account for competing urgent tasks due before this deadline
                competing_minutes = sum(
                    t.estimated_minutes
                    for t in active_tickets
                    if t.is_active
                    and t.deadline is not None
                    and (t.deadline if t.deadline.tzinfo else t.deadline.replace(tzinfo=UTC)) <= dl
                )
                effective_required = required_hours + (competing_minutes / 60.0)

                if required_hours > hours_available * 0.85:
                    risk += 45
                    objections.append(
                        self._t(
                            f"Estimasi kerja {required_hours:.1f} jam terlalu mepet dengan sisa waktu {hours_available:.1f} jam — rawan gagal atau hasil asal-asalan.",
                            f"Estimated effort ({required_hours:.1f}h) exceeds safe capacity inside {hours_available:.1f}h left.",
                        )
                    )
                    suggested_deadline = ref + timedelta(
                        hours=max(6, int((effective_required / (self.max_focused_hours_per_day / 24.0)) * 1.15))
                    )
                elif effective_required > realistic_capacity_hours * 1.15:
                    risk += 32
                    objections.append(
                        self._t(
                            f"Ada tabrakan beban kerja: total {effective_required:.1f} jam tugas bersaing sebelum deadline ini (kapasitas fokus realistis ~{realistic_capacity_hours:.1f} jam).",
                            f"Workload collision: {effective_required:.1f}h of work competes before this deadline vs ~{realistic_capacity_hours:.1f}h focused capacity.",
                        )
                    )
                    extra_hours = int((effective_required - realistic_capacity_hours) * 2.5) + 4
                    suggested_deadline = dl + timedelta(hours=max(4, extra_hours))
        else:
            if priority in (TicketPriority.HIGH, TicketPriority.CRITICAL):
                risk += 18
                objections.append(
                    self._t(
                        "Prioritas tinggi/kritis tapi belum punya deadline konkret — tugas seperti ini sering mengambang.",
                        "Marked high/critical priority without a concrete deadline — high risk of stalling.",
                    )
                )
                suggested_deadline = ref + timedelta(days=2 if priority == TicketPriority.CRITICAL else 4)

        # 2. Scope vagueness & oversized unbroken tasks
        combined = f"{title} {description}".lower()
        if estimated_minutes >= 180 and len(description.strip()) < 35:
            risk += 22
            objections.append(
                self._t(
                    f"Scope tugas besar (~{estimated_minutes} menit) tapi kriterianya masih terlalu umum dan belum dipecah.",
                    f"Large task (~{estimated_minutes}m) lacks crisp acceptance criteria or subtasks.",
                )
            )
        if any(k in combined for k in VAGUE_KEYWORDS):
            risk += 18
            objections.append(
                self._t(
                    "Ada indikasi scope creep / ekspektasi 'semua sekaligus'. Lebih aman kunci MVP dulu.",
                    "Detected broad 'everything at once' phrasing — classic scope creep risk.",
                )
            )

        # 3. Overdue backlog & WIP overload
        if len(overdue_tickets) >= 2:
            risk += 22
            overdue_codes = ", ".join(t.code for t in overdue_tickets[:3])
            objections.append(
                self._t(
                    f"Kamu masih punya {len(overdue_tickets)} ticket overdue ({overdue_codes}). Menambah beban baru sekarang bakal bikin bottleneck makin parah.",
                    f"You already have {len(overdue_tickets)} overdue tickets ({overdue_codes}); adding new work compounds bottlenecks.",
                )
            )
        elif len(high_active) >= 4:
            risk += 18
            objections.append(
                self._t(
                    f"Saat ini sudah ada {len(high_active)} tugas prioritas tinggi aktif bersamaan. Kalau semuanya prioritas tinggi, artinya tidak ada yang benar-benar diprioritaskan.",
                    f"{len(high_active)} high-priority items are active simultaneously. If everything is top priority, nothing is.",
                )
            )

        # Clamp 0..100
        risk = max(0, min(100, risk))
        should_pushback = risk >= 55
        verdict = "pushback" if should_pushback else ("caution" if risk >= 35 else "approved")

        # Build constructive counter-proposals
        if should_pushback or verdict == "caution":
            if suggested_deadline and suggested_deadline != deadline:
                counter_proposals.append(
                    self._t(
                        f"Geser deadline realistis ke {suggested_deadline.strftime('%d %b %Y %H:%M UTC')} atau potong scope ke versi MVP dulu.",
                        f"Shift deadline to {suggested_deadline.strftime('%d %b %Y %H:%M UTC')} or cut scope down to an MVP slice.",
                    )
                )
            if overdue_tickets:
                first = overdue_tickets[0]
                counter_proposals.append(
                    self._t(
                        f"Berhasilkan/tutup atau jadwalkan ulang ticket overdue {first.code} ('{first.title}') sebelum mulai tugas baru ini.",
                        f"Close or consciously defer overdue ticket {first.code} ('{first.title}') before taking this on.",
                    )
                )
            counter_proposals.append(
                self._t(
                    "Pecah jadi 3–5 subtask berdurasi 25–45 menit lalu kerjakan langkah #1 sekarang juga untuk validasi cepat.",
                    "Split into 3–5 focused 25–45 min subtasks and execute Step #1 immediately to de-risk.",
                )
            )
        else:
            counter_proposals.append(
                self._t(
                    "Rencana ini realistis. Kunci blok fokus pertama 30 menit dan pasang reminder H-1 sebelum deadline.",
                    "This plan looks feasible. Lock a 30-min focus block and keep a pre-deadline checkpoint reminder.",
                )
            )

        next_step = self._t(
            f"Definisikan output minimal (Definition of Done) untuk '{title}' dalam 15 menit pertama, lalu eksekusi subtask #1.",
            f"Write down the crisp Definition of Done for '{title}' in the first 15 minutes, then execute Subtask #1.",
        )

        workload_summary = (
            f"Active tickets: {len([t for t in active_tickets if t.is_active])} | "
            f"High/Critical: {len(high_active)} | Overdue: {len(overdue_tickets)} | "
            f"Est. active load: {total_active_minutes / 60.0:.1f}h"
        )

        return CriticalAssessment(
            risk_score=risk,
            should_pushback=should_pushback,
            verdict=verdict,
            objections=objections,
            counter_proposals=counter_proposals,
            recommended_next_step=next_step,
            suggested_deadline=suggested_deadline,
            workload_summary=workload_summary,
        )

    def generate_atomic_breakdown(
        self,
        *,
        title: str,
        description: str,
        estimated_minutes: int,
    ) -> list[tuple[str, int]]:
        """Deterministic fallback breakdown producing actionable 20–60 min steps."""
        total = max(30, estimated_minutes)
        lower = f"{title} {description}".lower()

        if any(k in lower for k in ("code", "api", "fitur", "feature", "bug", "deploy", "backend", "frontend", "sistem", "system")):
            templates = [
                self._t(f"Tulis spec singkat & acceptance criteria untuk {title}", f"Draft crisp spec & acceptance criteria for {title}"),
                self._t(f"Rancang arsitektur / interface inti untuk {title}", f"Design core interfaces & data flow for {title}"),
                self._t(f"Implementasi vertical slice MVP untuk {title}", f"Implement MVP vertical slice for {title}"),
                self._t(f"Tulis automated test & cek edge case {title}", f"Write automated tests & check edge cases for {title}"),
                self._t(f"Review final, dokumentasi singkat & verifikasi hasil {title}", f"Final review, brief docs & verification for {title}"),
            ]
        elif any(k in lower for k in ("presentasi", "deck", "slide", "laporan", "report", "proposal", "dokumen", "prd")):
            templates = [
                self._t(f"Kumpulkan data inti & poin keputusan untuk {title}", f"Gather key facts & decision points for {title}"),
                self._t(f"Susun kerangka/outline utama {title}", f"Build clear outline for {title}"),
                self._t(f"Tulis draft cepat tanpa perfeksionis untuk {title}", f"Write fast unedited first draft for {title}"),
                self._t(f"Rapikan visual, cek angka & revisi tajam {title}", f"Polish visuals, verify metrics & tighten {title}"),
            ]
        else:
            templates = [
                self._t(f"Klarifikasi target akhir & blocker utama '{title}'", f"Clarify target outcome & key blockers for '{title}'"),
                self._t(f"Siapkan resource / bahan yang dibutuhkan untuk '{title}'", f"Gather required materials & prerequisites for '{title}'"),
                self._t(f"Eksekusi blok kerja inti pertama untuk '{title}'", f"Execute primary work block for '{title}'"),
                self._t(f"Review hasil, bereskan detail akhir & tutup ticket '{title}'", f"Review output, close loose ends & finalize '{title}'"),
            ]

        step_count = min(len(templates), max(3, min(5, round(total / 35))))
        chosen = templates[:step_count]
        base_min = max(15, round(total / len(chosen) / 5) * 5)
        return [(step, base_min) for step in chosen]

    def _t(self, id_text: str, en_text: str) -> str:
        return id_text if self.language == "id" else en_text
