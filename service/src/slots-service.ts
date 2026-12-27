import type pg from 'pg';
import { withTransaction, type Db } from './db/pool.ts';
import {
  addDays,
  dateLabel,
  dayName,
  findSlot,
  horizonDates,
  isLocalDate,
  planDays,
  slotLabel,
  weekdayShort,
  type BookingCount,
  type DayPlan,
  type LocalDate,
  type ScheduleRules,
  type SlotOverride,
} from './domain/schedule.ts';

type Queryable = pg.Pool | pg.ClientBase;

export interface PublicDay {
  date: LocalDate;
  /** «Сегодня», «Завтра», «Послезавтра» — или null для дальних дат. */
  label: string | null;
  weekday: string;
  dateLabel: string;
  /** false — суббота/воскресенье: слотов нет и не будет. */
  isDeliveryDay: boolean;
  /** Только свободные слоты. */
  slots: { hour: number; label: string; available: true }[];
}

export interface Reservation {
  id: string;
  date: LocalDate;
  hour: number;
  label: string;
  status: 'active' | 'cancelled';
  externalOrderId: string;
  comment: string | null;
  createdAt: string;
}

export interface ReserveInput {
  date: string;
  hour: number;
  externalOrderId: string;
  comment?: string | null;
}

export type ReserveResult =
  | { kind: 'created'; reservation: Reservation }
  | { kind: 'existing'; reservation: Reservation }
  | { kind: 'unavailable'; reason: string }
  | { kind: 'order_has_other_slot'; reservation: Reservation };

export type ManagerResult = { ok: true; plan: DayPlan[] } | { ok: false; error: string; message: string };

interface ReservationRow {
  id: string;
  slot_date: string;
  slot_hour: number;
  status: 'active' | 'cancelled';
  external_order_id: string;
  comment: string | null;
  created_at: Date;
}

const toReservation = (r: ReservationRow): Reservation => ({
  id: r.id,
  date: r.slot_date,
  hour: r.slot_hour,
  label: slotLabel(r.slot_hour),
  status: r.status,
  externalOrderId: r.external_order_id,
  comment: r.comment,
  createdAt: r.created_at.toISOString(),
});

const RESERVATION_COLUMNS = 'id, slot_date, slot_hour, status, external_order_id, comment, created_at';

const UNAVAILABLE_REASON: Record<string, string> = {
  closed: 'Слот закрыт',
  full: 'Слот уже занят',
  cutoff: 'Приём заказов на это время закончился',
};

/** Источник текущего времени. В демо-режиме — с учётом «демо-часов». */
export type Clock = () => Date | Promise<Date>;

export function createSlotService(deps: { db: Db; rules: ScheduleRules; now?: Clock }) {
  const { db, rules } = deps;
  const now = async () => (deps.now ? deps.now() : new Date());

  /** Сколько заказов курьер успевает за час — задаёт менеджер; по умолчанию из настроек (SLOT_CAPACITY). */
  async function getCapacity(q: Queryable = db): Promise<number> {
    const { rows } = await q.query<{ value: { capacity?: number } }>(
      "SELECT value FROM app_settings WHERE key = 'slot_capacity'",
    );
    const value = Number(rows[0]?.value.capacity);
    return Number.isInteger(value) && value >= 1 ? value : rules.capacity;
  }

  async function setCapacity(capacity: number): Promise<void> {
    await db.query(
      `INSERT INTO app_settings (key, value, updated_at) VALUES ('slot_capacity', $1, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [{ capacity }],
    );
  }

  /** План на даты (по умолчанию — окно покупателя: сегодня, завтра, послезавтра). */
  async function loadPlan(q: Queryable, at: Date, dates: LocalDate[] = horizonDates(at, rules)): Promise<DayPlan[]> {
    const capacity = await getCapacity(q);
    const [overrides, bookings] = await Promise.all([
      q.query<SlotOverride>(
        `SELECT slot_date AS date, slot_hour AS hour, is_open AS "isOpen"
           FROM slot_overrides WHERE slot_date = ANY($1::date[])`,
        [dates],
      ),
      q.query<BookingCount>(
        `SELECT slot_date AS date, slot_hour AS hour, count(*)::int AS count
           FROM reservations
          WHERE status = 'active' AND slot_date = ANY($1::date[])
          GROUP BY slot_date, slot_hour`,
        [dates],
      ),
    ]);
    return planDays({ now: at, rules: { ...rules, capacity }, overrides: overrides.rows, bookings: bookings.rows, dates });
  }

  /** Расписание для менеджера: count дней начиная с from (любая дата, хоть через годы). */
  async function getSchedule(from: LocalDate, count: number): Promise<DayPlan[]> {
    const dates = Array.from({ length: count }, (_, i) => addDays(from, i));
    return loadPlan(db, await now(), dates);
  }

  async function getPlan(): Promise<DayPlan[]> {
    return loadPlan(db, await now());
  }

  /** Что видит покупатель: сегодня, завтра, послезавтра и только свободные слоты. */
  async function getPublicDays(): Promise<PublicDay[]> {
    return (await getPlan()).map(toPublicDay);
  }

  const toPublicDay = (day: DayPlan): PublicDay => ({
    date: day.date,
    label: day.offset >= 0 && day.offset <= 2 ? dayName(day.offset) : null,
    weekday: weekdayShort(day.date),
    dateLabel: dateLabel(day.date),
    isDeliveryDay: day.isDeliveryDay,
    slots: day.slots
      .filter((s) => s.status === 'available')
      .map((s) => ({ hour: s.hour, label: s.label, available: true as const })),
  });

  /** Сегодня и последний день, на который покупатель может оформить заказ. */
  async function bookingWindow(): Promise<{ today: LocalDate; maxDate: LocalDate }> {
    const today = horizonDates(await now(), rules)[0]!;
    return { today, maxDate: addDays(today, rules.bookingDays) };
  }

  /** Любая дата из календаря покупателя (null — вне окна заказа). */
  async function getPublicDay(date: LocalDate): Promise<PublicDay | null> {
    const { today, maxDate } = await bookingWindow();
    if (!isLocalDate(date) || date < today || date > maxDate) return null;
    const [day] = await loadPlan(db, await now(), [date]);
    return day ? toPublicDay(day) : null;
  }

  /** Сколько свободного времени в каждый день периода — для календаря покупателя. */
  async function getPublicCalendar(from: LocalDate, to: LocalDate) {
    const { today, maxDate } = await bookingWindow();
    const start = from < today ? today : from;
    const end = to > maxDate ? maxDate : to;
    if (start > end) return [];
    const dates: LocalDate[] = [];
    for (let d = start; d <= end && dates.length < 62; d = addDays(d, 1)) dates.push(d);
    const plan = await loadPlan(db, await now(), dates);
    return plan.map((day) => ({
      date: day.date,
      isDeliveryDay: day.isDeliveryDay,
      available: day.slots.filter((s) => s.status === 'available').length,
    }));
  }

  async function reserve(input: ReserveInput): Promise<ReserveResult> {
    return withTransaction(db, (client) => reserveWith(client, input));
  }

  /** Бронь внутри уже открытой транзакции — чтобы заказ и бронь сохранялись атомарно. */
  async function reserveWith(client: pg.ClientBase, input: ReserveInput): Promise<ReserveResult> {
    if (!isLocalDate(input.date)) return { kind: 'unavailable', reason: 'Некорректная дата' };
    // Порядок блокировок всегда «заказ → слот», чтобы параллельные запросы не взаимоблокировались.
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`order:${input.externalOrderId}`]);
    await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`slot:${input.date}:${input.hour}`]);

    const existing = await client.query<ReservationRow>(
      `SELECT ${RESERVATION_COLUMNS} FROM reservations WHERE external_order_id = $1 AND status = 'active'`,
      [input.externalOrderId],
    );
    const current = existing.rows[0];
    if (current) {
      const reservation = toReservation(current);
      return current.slot_date === input.date && current.slot_hour === input.hour
        ? { kind: 'existing', reservation }
        : { kind: 'order_has_other_slot', reservation };
    }

    const at = await now();
    const today = horizonDates(at, rules)[0]!;
    if (input.date < today || input.date > addDays(today, rules.bookingDays)) {
      return { kind: 'unavailable', reason: 'На эту дату заказы пока не принимаем' };
    }
    const plan = await loadPlan(client, at, [input.date]);
    const slot = findSlot(plan, input.date, input.hour);
    if (!slot) return { kind: 'unavailable', reason: 'На эту дату и время доставка не оформляется' };
    if (slot.status !== 'available') {
      return { kind: 'unavailable', reason: UNAVAILABLE_REASON[slot.status] ?? 'Слот недоступен' };
    }

    const inserted = await client.query<ReservationRow>(
      `INSERT INTO reservations (slot_date, slot_hour, external_order_id, comment)
       VALUES ($1, $2, $3, $4) RETURNING ${RESERVATION_COLUMNS}`,
      [input.date, input.hour, input.externalOrderId, input.comment ?? null],
    );
    return { kind: 'created', reservation: toReservation(inserted.rows[0]!) };
  }

  async function cancel(id: string): Promise<Reservation | null> {
    const { rows } = await db.query<ReservationRow>(
      `UPDATE reservations
          SET status = 'cancelled', cancelled_at = COALESCE(cancelled_at, now())
        WHERE id = $1
        RETURNING ${RESERVATION_COLUMNS}`,
      [id],
    );
    return rows[0] ? toReservation(rows[0]) : null;
  }

  async function listReservations(dates: LocalDate[]): Promise<Reservation[]> {
    const { rows } = await db.query<ReservationRow>(
      `SELECT ${RESERVATION_COLUMNS} FROM reservations
        WHERE status = 'active' AND slot_date = ANY($1::date[])
        ORDER BY slot_date, slot_hour, created_at`,
      [dates],
    );
    return rows.map(toReservation);
  }

  /** Менеджер открывает/закрывает слоты. hours — один или несколько часов одного дня. */
  /** Менеджер открывает/закрывает часы любого дня — сегодня или заранее. */
  async function setSlots(input: {
    managerId: number;
    date: string;
    hours: number[];
    isOpen: boolean;
  }): Promise<ManagerResult> {
    if (!isLocalDate(input.date)) return { ok: false, error: 'invalid_date', message: 'Некорректная дата' };
    return withTransaction(db, async (client) => {
      const at = await now();
      const [day] = await loadPlan(client, at, [input.date]);
      if (!day || !day.managerEditable) {
        return { ok: false, error: 'day_not_editable', message: 'Этот день уже прошёл — менять его расписание нельзя' };
      }
      const unknown = input.hours.filter((h) => !day.slots.some((s) => s.hour === h));
      if (unknown.length > 0 || input.hours.length === 0) {
        return { ok: false, error: 'invalid_hour', message: `Нет таких часов: ${unknown.join(', ')}` };
      }
      const late = day.slots.filter((s) => input.hours.includes(s.hour) && s.status === 'cutoff');
      if (late.length > 0) {
        return {
          ok: false,
          error: 'too_late',
          message: `На ${late.map((s) => s.label).join(', ')} заказы уже не принимаются — время прошло`,
        };
      }

      await client.query(
        `INSERT INTO slot_overrides (slot_date, slot_hour, is_open, updated_by, updated_at)
         SELECT $1::date, h, $3, $4, now() FROM unnest($2::smallint[]) AS h
         ON CONFLICT (slot_date, slot_hour)
         DO UPDATE SET is_open = EXCLUDED.is_open, updated_by = EXCLUDED.updated_by, updated_at = now()`,
        [input.date, input.hours, input.isOpen, input.managerId],
      );
      await client.query(
        `INSERT INTO slot_audit (slot_date, slot_hour, is_open, manager_id)
         SELECT $1::date, h, $3, $4 FROM unnest($2::smallint[]) AS h`,
        [input.date, input.hours, input.isOpen, input.managerId],
      );
      return { ok: true, plan: await loadPlan(client, at) };
    });
  }

  /** Вернуть день к обычному расписанию: убрать все решения менеджера на эту дату. */
  async function resetDay(input: { managerId: number; date: string }): Promise<ManagerResult> {
    if (!isLocalDate(input.date)) return { ok: false, error: 'invalid_date', message: 'Некорректная дата' };
    return withTransaction(db, async (client) => {
      const at = await now();
      const [day] = await loadPlan(client, at, [input.date]);
      if (!day || !day.managerEditable) {
        return { ok: false, error: 'day_not_editable', message: 'Этот день уже прошёл — менять его расписание нельзя' };
      }
      const removed = await client.query<{ hour: number }>(
        'DELETE FROM slot_overrides WHERE slot_date = $1 RETURNING slot_hour AS hour',
        [input.date],
      );
      // В журнал — какое состояние вернулось по умолчанию
      const defaults = removed.rows.map((r) => !day.isWeekend && rules.defaultOpenHours.includes(r.hour));
      if (removed.rows.length > 0) {
        await client.query(
          `INSERT INTO slot_audit (slot_date, slot_hour, is_open, manager_id)
           SELECT $1::date, h, o, $4 FROM unnest($2::smallint[], $3::boolean[]) AS t(h, o)`,
          [input.date, removed.rows.map((r) => r.hour), defaults, input.managerId],
        );
      }
      return { ok: true, plan: await loadPlan(client, at) };
    });
  }

  return {
    getPlan,
    getSchedule,
    getPublicDays,
    getPublicDay,
    getPublicCalendar,
    bookingWindow,
    reserve,
    reserveWith,
    cancel,
    listReservations,
    setSlots,
    resetDay,
    getCapacity,
    setCapacity,
    rules,
    now,
  };
}

export type SlotService = ReturnType<typeof createSlotService>;
