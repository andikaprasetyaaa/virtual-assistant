/**
 * Deterministic critical-pushback & atomic-breakdown policy
 * (edge port of backend/src/rin_assistant/domain/services/pushback_policy.py).
 */
import { type Assessment, type Priority, type Ticket, isActive, isOverdue } from './domain';

const MAX_FOCUS_HOURS_PER_DAY = 5.5;
const VAGUE_KEYWORDS = [
  'semua',
  'semuanya',
  'lengkap',
  'full',
  'secepatnya',
  'asap',
  'besok jadi',
  'malam ini selesai',
  'malam ini juga',
  'everything',
  'all features',
  'perfect',
];

const fmt = (ms: number): string =>
  new Date(ms).toLocaleString('id-ID', {
    timeZone: 'Asia/Jakarta',
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  });

export function evaluateTask(input: {
  title: string;
  description: string;
  priority: Priority;
  estimatedMinutes: number;
  deadline: string | null;
  activeTickets: Ticket[];
  now?: number;
}): Assessment {
  const ref = input.now ?? Date.now();
  let risk = 10;
  const objections: string[] = [];
  const counter: string[] = [];
  const active = input.activeTickets.filter(isActive);
  const overdue = active.filter((t) => isOverdue(t, ref));
  const highActive = active.filter((t) => t.priority === 'high' || t.priority === 'critical');
  const totalMinutes = active.reduce((s, t) => s + t.estimated_minutes, 0);
  const dl = input.deadline ? Date.parse(input.deadline) : NaN;
  let suggested: number | null = Number.isFinite(dl) ? dl : null;

  if (Number.isFinite(dl)) {
    const hoursAvail = (dl - ref) / 3_600_000;
    const required = Math.max(input.estimatedMinutes / 60, 0.25);
    if (hoursAvail <= 0) {
      risk += 55;
      objections.push('Deadline yang diminta sudah lewat atau tidak menyisakan waktu eksekusi.');
      suggested = ref + Math.max(4, Math.round(required * 2)) * 3_600_000;
    } else {
      const usableDays = Math.max(hoursAvail / 24, 0.1);
      const capacity = Math.min(hoursAvail * 0.72, usableDays * MAX_FOCUS_HOURS_PER_DAY);
      const competing = active
        .filter((t) => t.deadline && Date.parse(t.deadline) <= dl)
        .reduce((s, t) => s + t.estimated_minutes, 0);
      const effective = required + competing / 60;
      if (required > hoursAvail * 0.85) {
        risk += 45;
        objections.push(
          `Estimasi kerja ${required.toFixed(1)} jam terlalu mepet dengan sisa waktu ${hoursAvail.toFixed(1)} jam — rawan gagal atau hasil asal-asalan.`,
        );
        suggested = ref + Math.max(6, Math.round((effective / (MAX_FOCUS_HOURS_PER_DAY / 24)) * 1.15)) * 3_600_000;
      } else if (effective > capacity * 1.15) {
        risk += 32;
        objections.push(
          `Ada tabrakan beban kerja: total ${effective.toFixed(1)} jam tugas bersaing sebelum deadline ini (kapasitas fokus realistis ~${capacity.toFixed(1)} jam).`,
        );
        suggested = dl + Math.max(4, Math.round((effective - capacity) * 2.5) + 4) * 3_600_000;
      }
    }
  } else if (input.priority === 'high' || input.priority === 'critical') {
    risk += 18;
    objections.push('Prioritas tinggi/kritis tapi belum punya deadline konkret — tugas seperti ini sering mengambang.');
    suggested = ref + (input.priority === 'critical' ? 2 : 4) * 86_400_000;
  }

  const combined = `${input.title} ${input.description}`.toLowerCase();
  if (input.estimatedMinutes >= 180 && input.description.trim().length < 35) {
    risk += 22;
    objections.push(
      `Scope tugas besar (~${input.estimatedMinutes} menit) tapi kriterianya masih terlalu umum dan belum dipecah.`,
    );
  }
  if (VAGUE_KEYWORDS.some((k) => combined.includes(k))) {
    risk += 18;
    objections.push("Ada indikasi scope creep / ekspektasi 'semua sekaligus'. Lebih aman kunci MVP dulu.");
  }
  if (overdue.length >= 2) {
    risk += 22;
    objections.push(
      `Kamu masih punya ${overdue.length} ticket overdue (${overdue
        .slice(0, 3)
        .map((t) => t.code)
        .join(', ')}). Menambah beban baru sekarang bikin bottleneck makin parah.`,
    );
  } else if (highActive.length >= 4) {
    risk += 18;
    objections.push(
      `Sudah ada ${highActive.length} tugas prioritas tinggi aktif. Kalau semuanya prioritas tinggi, artinya tidak ada yang benar-benar prioritas.`,
    );
  }

  risk = Math.max(0, Math.min(100, risk));
  const shouldPushback = risk >= 55;
  const verdict = shouldPushback ? 'pushback' : risk >= 35 ? 'caution' : 'approved';

  if (verdict !== 'approved') {
    if (suggested && suggested !== dl) {
      counter.push(`Geser deadline realistis ke ${fmt(suggested)} WIB atau potong scope ke versi MVP dulu.`);
    }
    if (overdue[0]) {
      counter.push(
        `Tutup atau jadwalkan ulang ticket overdue ${overdue[0].code} ('${overdue[0].title}') sebelum mulai tugas baru ini.`,
      );
    }
    counter.push('Pecah jadi 3–5 subtask berdurasi 25–45 menit lalu kerjakan langkah #1 sekarang juga.');
  } else {
    counter.push('Rencana ini realistis. Kunci blok fokus pertama 30 menit dan pasang reminder H-1 sebelum deadline.');
  }

  return {
    risk_score: risk,
    should_pushback: shouldPushback,
    verdict,
    objections,
    counter_proposals: counter,
    recommended_next_step: `Definisikan Definition of Done untuk '${input.title}' dalam 15 menit pertama, lalu eksekusi subtask #1.`,
    suggested_deadline: suggested ? new Date(suggested).toISOString() : null,
    workload_summary: `Active: ${active.length} | High/Critical: ${highActive.length} | Overdue: ${overdue.length} | Load: ${(totalMinutes / 60).toFixed(1)}h`,
  };
}

export function atomicBreakdown(title: string, description: string, estimatedMinutes: number): Array<[string, number]> {
  const total = Math.max(30, estimatedMinutes);
  const lower = `${title} ${description}`.toLowerCase();
  let templates: string[];
  if (/(code|api|fitur|feature|bug|deploy|backend|frontend|sistem|system|aplikasi|app)/.test(lower)) {
    templates = [
      `Tulis spec singkat & acceptance criteria untuk ${title}`,
      `Rancang arsitektur / interface inti untuk ${title}`,
      `Implementasi vertical slice MVP untuk ${title}`,
      `Tulis automated test & cek edge case ${title}`,
      `Review final, dokumentasi singkat & verifikasi ${title}`,
    ];
  } else if (/(presentasi|deck|slide|laporan|report|proposal|dokumen|prd)/.test(lower)) {
    templates = [
      `Kumpulkan data inti & poin keputusan untuk ${title}`,
      `Susun kerangka/outline utama ${title}`,
      `Tulis draft cepat tanpa perfeksionis untuk ${title}`,
      `Rapikan visual, cek angka & revisi tajam ${title}`,
    ];
  } else {
    templates = [
      `Klarifikasi target akhir & blocker utama '${title}'`,
      `Siapkan resource / bahan yang dibutuhkan untuk '${title}'`,
      `Eksekusi blok kerja inti pertama untuk '${title}'`,
      `Review hasil, bereskan detail akhir & tutup '${title}'`,
    ];
  }
  const count = Math.min(templates.length, Math.max(3, Math.min(5, Math.round(total / 35))));
  const chosen = templates.slice(0, count);
  const each = Math.max(15, Math.round(total / chosen.length / 5) * 5);
  return chosen.map((s) => [s, each]);
}
