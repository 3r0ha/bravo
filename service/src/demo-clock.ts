import type { Db } from './db/pool.ts';
import { localNow } from './domain/schedule.ts';

/**
 * «Режим показа» для презентации: стенд живёт в выбранном моменте («понедельник, 8:00»).
 * Момент хранится в БД — его видят все экземпляры сервиса — и не уходит вперёд,
 * чтобы сценарий, выбранный накануне, не «протух» к началу показа.
 * В боевом режиме (DEMO_MODE=false) всегда реальное время.
 */
export function createDemoClock(deps: { db: Db; enabled: boolean; timezone: string }) {
  const { db, enabled, timezone } = deps;

  async function load(): Promise<{ fixedMs: number | null; scenario: string | null }> {
    if (!enabled) return { fixedMs: null, scenario: null };
    const { rows } = await db.query<{ value: { fixedMs?: number; scenario?: string } }>(
      "SELECT value FROM app_settings WHERE key = 'demo_clock'",
    );
    const fixed = Number(rows[0]?.value.fixedMs);
    return { fixedMs: Number.isFinite(fixed) ? fixed : null, scenario: rows[0]?.value.scenario ?? null };
  }

  async function now(): Promise<Date> {
    const { fixedMs } = await load();
    return new Date(fixedMs ?? Date.now());
  }

  /** localDateTime — «2026-12-21T08:00» в часовом поясе доставки; scenario — какой сценарий показа выбран. */
  async function set(localDateTime: string, scenario: string | null = null): Promise<void> {
    if (!enabled) throw new Error('Режим показа выключен');
    const target = zonedToInstant(localDateTime, timezone);
    await db.query(
      `INSERT INTO app_settings (key, value, updated_at) VALUES ('demo_clock', $1, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [{ fixedMs: target.getTime(), scenario }],
    );
  }

  async function reset(): Promise<void> {
    await db.query("DELETE FROM app_settings WHERE key = 'demo_clock'");
  }

  async function state() {
    const { fixedMs, scenario } = await load();
    return { enabled, shifted: fixedMs !== null, scenario, now: new Date(fixedMs ?? Date.now()) };
  }

  return { now, set, reset, state, enabled };
}

export type DemoClock = ReturnType<typeof createDemoClock>;

const LOCAL_DT_RE = /^(\d{4}-\d{2}-\d{2})T(\d{2}):(\d{2})$/;

/** Локальные дата-время в часовом поясе → момент времени (с точностью до минуты). */
export function zonedToInstant(localDateTime: string, timezone: string): Date {
  const m = LOCAL_DT_RE.exec(localDateTime);
  if (!m) throw new Error('Ожидается формат ГГГГ-ММ-ДДTЧЧ:ММ');
  const wanted = Date.parse(`${localDateTime}:00Z`);
  if (Number.isNaN(wanted)) throw new Error('Некорректная дата');
  let t = wanted;
  // Два шага достаточно: смещение пояса находится с первого, второй уточняет на переходах времени.
  for (let i = 0; i < 2; i++) {
    const local = localNow(new Date(t), timezone);
    const asUtc = Date.parse(`${local.date}T00:00:00Z`) + local.minutes * 60_000;
    t += wanted - asUtc;
  }
  return new Date(t);
}
