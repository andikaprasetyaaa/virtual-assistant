/**
 * The morning brief: once a day, at the time Andika picks, Rin tells him on Telegram what the day
 * holds. Off until he switches it on.
 *
 * It is put together from D1 without a model: nothing in it can be made up, it costs nothing, and it
 * also arrives when every brain is down.
 */
import { GATES, waitingGate } from './adlc';
import { optional } from './context';
import { formatClockHHMM, formatLocalTime, getLocalParts, localWallTimeToUtc, parseClockHHMM } from './recurrence';
import type { Repo } from './repo';
import { dailyTriage } from './usecases';

/** "07:00", "7", "jam 7.30" → a time; "on" → 07:00; "off" → off; null for anything else. */
export function parseBriefTime(text: string): string | null {
  const t = text.trim().toLowerCase().replace(/^on\s+/, '').replace(/^(jam|pukul)\s+/, '');
  if (/^(off|mati|matikan|stop)$/.test(t)) return 'off';
  if (/^(on|nyala|nyalakan|aktif|aktifkan)$/.test(t)) return '07:00';
  const clock = parseClockHHMM(/^\d{1,2}$/.test(t) ? `${t}:00` : t);
  return clock && formatClockHHMM(clock.hour, clock.minute);
}

function localNow(now: Date, timezone: string): { day: string; clock: string } {
  const p = getLocalParts(now, timezone);
  const two = (n: number) => String(n).padStart(2, '0');
  return { day: `${p.year}-${two(p.month)}-${two(p.day)}`, clock: formatClockHHMM(p.hour, p.minute) };
}

/** Switches the brief on or off (`time` from parseBriefTime) and says what happens next. */
export async function setBrief(repo: Repo, time: string, timezone: string, now = new Date()): Promise<string> {
  if (time === 'off') {
    await repo.deleteBrief();
    return 'Kabar pagi dimatikan.';
  }
  const { day, clock } = localNow(now, timezone);
  // A time that has passed today counts as sent: the first one comes tomorrow.
  const passed = clock >= time;
  await repo.saveBrief(time, passed ? day : null);
  return `Kabar pagi aktif: tiap hari jam ${time} di Telegram, mulai ${passed ? 'besok' : 'hari ini'}. Matikan: /brief off`;
}

export async function briefStatus(repo: Repo): Promise<string> {
  const time = await repo.getBrief();
  return time ? `Kabar pagi aktif, tiap hari jam ${time}. Matikan: /brief off` : 'Kabar pagi belum aktif. Nyalakan: /brief 07:00';
}

/** True once a day, for the first caller at or after the time he picked. */
export function claimBrief(repo: Repo, timezone: string, now: Date): Promise<boolean> {
  const { day, clock } = localNow(now, timezone);
  return repo.claimBrief(day, clock);
}

export async function briefText(repo: Repo, timezone: string, now = new Date()): Promise<string> {
  const { year, month, day } = getLocalParts(now, timezone);
  const midnight = localWallTimeToUtc(year, month, day, 24, 0, timezone);
  const [triage, reminders, runs, learned] = await Promise.all([
    dailyTriage(repo),
    repo.remindersBetween(now.toISOString(), midnight.toISOString(), 10),
    optional(repo.listAdlcRuns(12), [], 'adlc runs'),
    repo.memoriesFrom('reflection', new Date(now.getTime() - 86_400_000).toISOString(), 5),
  ]);
  const list = (title: string, lines: string[]) => (lines.length ? `${title}\n${lines.map((l) => `• ${l}`).join('\n')}` : '');
  const clip = (text: string) => (text.length > 160 ? `${text.slice(0, 160)}…` : text);
  const waiting = runs.flatMap((r) => {
    const gate = waitingGate(r);
    return gate ? [`${r.code} "${r.title}": ${gate}, ${GATES[gate].decides}?`] : [];
  });
  return [
    `☀️ Kabar hari ini · ${now.toLocaleDateString('id-ID', { timeZone: timezone, dateStyle: 'full' })}`,
    list(
      `📋 ${triage.headline}`,
      triage.top_priorities.map((t) => `${t.code} ${clip(String(t.title))}${t.deadline ? ` (deadline ${formatLocalTime(String(t.deadline), timezone)})` : ''}`),
    ) || `📋 ${triage.headline}`,
    `▶️ Mulai dari: ${triage.recommended_first_action}`,
    list('⚠️ Perlu dilihat', triage.critical_warnings.slice(0, 4)),
    list('⏰ Alarm hari ini', reminders.map((r) => `${formatLocalTime(r.remind_at, timezone)} ${clip(r.title)}`)),
    list('🗂 Menunggu keputusanmu', waiting),
    list('🧠 Yang aku pelajari dari obrolan kemarin', learned.map((m) => clip(m.content))),
  ]
    .filter(Boolean)
    .join('\n\n');
}
