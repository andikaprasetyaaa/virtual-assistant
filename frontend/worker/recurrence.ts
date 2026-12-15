/**
 * Deterministic timezone-aware recurrence calculator for RIN persistent routines.
 *
 * Keeps all schedule arithmetic strictly deterministic and separated from LLM narration.
 */

export type RecurrenceKind =
  | 'once'
  | 'daily'
  | 'weekdays'
  | 'weekends'
  | 'weekly'
  | 'hourly'
  | 'interval_minutes';

const VALID_RECURRENCES = new Set<RecurrenceKind>([
  'once',
  'daily',
  'weekdays',
  'weekends',
  'weekly',
  'hourly',
  'interval_minutes',
]);

const WEEKDAY_MAP: Record<string, number> = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

const DAY_LABELS_ID = ['Min', 'Sen', 'Sel', 'Rab', 'Kam', 'Jum', 'Sab'] as const;

export function asRecurrence(value: unknown): RecurrenceKind {
  if (typeof value !== 'string') return 'once';
  const norm = value.trim().toLowerCase().replace(/[\s-]+/g, '_');
  if (VALID_RECURRENCES.has(norm as RecurrenceKind)) return norm as RecurrenceKind;
  if (norm === 'every_day' || norm === 'harian' || norm === 'tiap_hari') return 'daily';
  if (norm === 'weekday' || norm === 'workdays' || norm === 'hari_kerja') return 'weekdays';
  if (norm === 'weekend' || norm === 'akhir_pekan') return 'weekends';
  if (norm === 'every_week' || norm === 'mingguan') return 'weekly';
  if (norm === 'every_hour' || norm === 'per_jam') return 'hourly';
  if (norm === 'interval' || norm === 'periodic' || norm === 'berkala') return 'interval_minutes';
  return 'once';
}

export function normalizeDays(raw: unknown): number[] {
  let arr: unknown[] = [];
  if (Array.isArray(raw)) {
    arr = raw;
  } else if (typeof raw === 'string') {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) arr = parsed;
    } catch {
      arr = [];
    }
  }
  const set = new Set<number>();
  for (const v of arr) {
    const n = Number(v);
    if (Number.isInteger(n) && n >= 0 && n <= 6) set.add(n);
  }
  return [...set].sort((a, b) => a - b);
}

export function parseClockHHMM(value?: string | null): { hour: number; minute: number } | null {
  if (!value) return null;
  const m = /^(\d{1,2})[:.](\d{2})$/.exec(value.trim());
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return { hour, minute };
}

export function formatClockHHMM(hour: number, minute: number): string {
  return `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
}

export interface LocalDateParts {
  year: number;
  month: number; // 1..12
  day: number; // 1..31
  hour: number;
  minute: number;
  second: number;
  weekday: number; // 0=Sun..6=Sat
}

export function getLocalParts(date: Date, timezone = 'Asia/Makassar'): LocalDateParts {
  const fmt = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    weekday: 'short',
    hour12: false,
  });
  const parts = fmt.formatToParts(date);
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? '';
  const hourRaw = Number(get('hour'));
  return {
    year: Number(get('year')),
    month: Number(get('month')),
    day: Number(get('day')),
    hour: hourRaw === 24 ? 0 : hourRaw,
    minute: Number(get('minute')),
    second: Number(get('second')),
    weekday: WEEKDAY_MAP[get('weekday')] ?? 0,
  };
}

/**
 * Converts a local wall-clock timestamp (year/month/day hour:minute) in `timezone`
 * to an exact UTC Date using two-step offset convergence.
 */
export function localWallTimeToUtc(
  year: number,
  month: number,
  day: number,
  hour: number,
  minute: number,
  timezone = 'Asia/Makassar',
): Date {
  const targetAsUtcMs = Date.UTC(year, month - 1, day, hour, minute, 0, 0);
  let guessMs = targetAsUtcMs;
  for (let i = 0; i < 2; i++) {
    const lp = getLocalParts(new Date(guessMs), timezone);
    const localAsUtcMs = Date.UTC(lp.year, lp.month - 1, lp.day, lp.hour, lp.minute, lp.second, 0);
    guessMs += targetAsUtcMs - localAsUtcMs;
  }
  return new Date(guessMs);
}

export function computeNextOccurrence(input: {
  recurrence: RecurrenceKind;
  recurrenceTime?: string | null;
  recurrenceDays?: number[];
  intervalMinutes?: number | null;
  timezone?: string;
  afterDate?: Date;
}): string | null {
  const rec = input.recurrence;
  if (rec === 'once') return null;

  const tz = input.timezone || 'Asia/Makassar';
  const after = input.afterDate ?? new Date();
  const minNextMs = after.getTime() + 15_000; // Always strictly in the future (15s safety guard)

  if (rec === 'hourly' || rec === 'interval_minutes') {
    const mins = Math.max(5, Math.min(24 * 60 * 7, Number(input.intervalMinutes) || 60));
    return new Date(after.getTime() + mins * 60_000).toISOString();
  }

  const baseLocal = getLocalParts(after, tz);
  const parsedClock = parseClockHHMM(input.recurrenceTime) ?? {
    hour: baseLocal.hour,
    minute: baseLocal.minute,
  };

  const allowedDays =
    rec === 'daily'
      ? [0, 1, 2, 3, 4, 5, 6]
      : rec === 'weekdays'
        ? [1, 2, 3, 4, 5]
        : rec === 'weekends'
          ? [0, 6]
          : input.recurrenceDays && input.recurrenceDays.length > 0
            ? input.recurrenceDays
            : [baseLocal.weekday];

  for (let offset = 0; offset <= 8; offset++) {
    const probeDate = new Date(Date.UTC(baseLocal.year, baseLocal.month - 1, baseLocal.day + offset, 12, 0, 0));
    const y = probeDate.getUTCFullYear();
    const m = probeDate.getUTCMonth() + 1;
    const d = probeDate.getUTCDate();
    const candidateUtc = localWallTimeToUtc(y, m, d, parsedClock.hour, parsedClock.minute, tz);
    if (candidateUtc.getTime() <= minNextMs) continue;

    const candidateWeekday = getLocalParts(candidateUtc, tz).weekday;
    if (allowedDays.includes(candidateWeekday)) {
      return candidateUtc.toISOString();
    }
  }

  // Fallback: +24h
  return new Date(after.getTime() + 24 * 3_600_000).toISOString();
}

export function formatRecurrenceLabel(
  recurrence: RecurrenceKind,
  recurrenceTime?: string | null,
  recurrenceDays?: number[],
  intervalMinutes?: number | null,
): string {
  const timeSuffix = recurrenceTime ? ` · ${recurrenceTime}` : '';
  switch (recurrence) {
    case 'daily':
      return `Tiap hari${timeSuffix}`;
    case 'weekdays':
      return `Sen–Jum${timeSuffix}`;
    case 'weekends':
      return `Sab–Min${timeSuffix}`;
    case 'weekly': {
      const days = recurrenceDays && recurrenceDays.length > 0
        ? recurrenceDays.map((d) => DAY_LABELS_ID[d] ?? '').filter(Boolean).join(', ')
        : 'Mingguan';
      return `${days}${timeSuffix}`;
    }
    case 'hourly':
      return 'Tiap 1 jam';
    case 'interval_minutes': {
      const mins = Math.max(5, Number(intervalMinutes) || 60);
      if (mins % 60 === 0) return `Tiap ${mins / 60} jam`;
      return `Tiap ${mins} menit`;
    }
    default:
      return 'Sekali';
  }
}

export function formatLocalTime(iso: string, timezone = 'Asia/Makassar'): string {
  try {
    return new Date(iso).toLocaleString('id-ID', {
      timeZone: timezone,
      weekday: 'short',
      day: '2-digit',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso;
  }
}
