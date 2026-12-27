/**
 * Правила расписания доставки — чистая логика без БД и HTTP.
 *
 * Бизнес-правила БРАВО:
 *  - слоты почасовые, с 10:00 до 17:00 (10–11, 11–12, … 16–17);
 *  - по умолчанию в будни открыт только 10:00–11:00, в субботу и воскресенье доставки нет;
 *  - менеджер может открыть или закрыть любой час любого дня — сегодня или заранее
 *    (например, «во вторник утром не можем», «в четверг ещё и в обед», «в субботу в виде исключения»);
 *  - покупатель видит сегодня, завтра и послезавтра;
 *  - сегодняшний слот пропадает, когда до его начала осталось меньше sameDayLeadMinutes;
 *  - слот вмещает capacity заказов, после этого он «занят».
 *
 * Все даты — локальные даты в часовом поясе доставки (YYYY-MM-DD), без времени.
 */

export type LocalDate = string;

export interface ScheduleRules {
  timezone: string;
  /** Начало первого слота, час (10). */
  firstHour: number;
  /** Конец последнего слота, час (17). */
  lastHour: number;
  /** Слоты, открытые по умолчанию (на сегодня — пока менеджер не изменил; на завтра/послезавтра — всегда). */
  defaultOpenHours: readonly number[];
  /** Быстрый выбор у покупателя: сколько дней после сегодняшнего (2 = завтра и послезавтра). */
  horizonDays: number;
  /** На сколько дней вперёд покупатель может выбрать любую дату в календаре. */
  bookingDays: number;
  /** Дни без доставки по ISO: 1 = пн … 7 = вс. */
  closedIsoWeekdays: readonly number[];
  /** За сколько минут до начала сегодняшнего слота прекращается приём заказов на него. */
  sameDayLeadMinutes: number;
  /** Сколько заказов принимает один слот. */
  capacity: number;
}

export interface SlotOverride {
  date: LocalDate;
  hour: number;
  isOpen: boolean;
}

export interface BookingCount {
  date: LocalDate;
  hour: number;
  count: number;
}

/** available — можно заказать; closed — закрыт; full — занят; cutoff — время приёма заказов на сегодня прошло. */
export type SlotStatus = 'available' | 'closed' | 'full' | 'cutoff';

/** default — правило по умолчанию; manager — решение менеджера на эту дату. */
export type SlotSource = 'default' | 'manager';

export interface SlotPlan {
  hour: number;
  label: string;
  isOpen: boolean;
  source: SlotSource;
  booked: number;
  capacity: number;
  status: SlotStatus;
}

export interface DayPlan {
  date: LocalDate;
  /** 0 — сегодня, 1 — завтра, 2 — послезавтра, −1 — вчера. */
  offset: number;
  isoWeekday: number;
  /** Суббота/воскресенье — по умолчанию без доставки. */
  isWeekend: boolean;
  /** Есть ли в этот день доставка (выходной — только если менеджер открыл часы). */
  isDeliveryDay: boolean;
  /** Менеджер может менять часы этого дня (сегодня и любые будущие дни). */
  managerEditable: boolean;
  /** Менеджер менял расписание этого дня. */
  hasOverrides: boolean;
  slots: SlotPlan[];
}

export interface LocalNow {
  date: LocalDate;
  /** Минут с начала локальных суток. */
  minutes: number;
}

const LOCAL_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function isLocalDate(value: string): boolean {
  if (!LOCAL_DATE_RE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/** Текущие локальные дата и время в часовом поясе доставки. */
export function localNow(now: Date, timezone: string): LocalNow {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(now);
  const part = (type: Intl.DateTimeFormatPartTypes): string => {
    const found = parts.find((p) => p.type === type);
    if (!found) throw new Error(`Intl did not return "${type}" for ${timezone}`);
    return found.value;
  };
  return {
    date: `${part('year')}-${part('month')}-${part('day')}`,
    minutes: Number(part('hour')) * 60 + Number(part('minute')),
  };
}

export function addDays(date: LocalDate, days: number): LocalDate {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** ISO-день недели: 1 = понедельник … 7 = воскресенье. */
export function isoWeekday(date: LocalDate): number {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay();
  return day === 0 ? 7 : day;
}

export function slotHours(rules: ScheduleRules): number[] {
  const hours: number[] = [];
  for (let h = rules.firstHour; h < rules.lastHour; h++) hours.push(h);
  return hours;
}

export function slotLabel(hour: number): string {
  const hh = (n: number) => String(n).padStart(2, '0');
  return `${hh(hour)}:00–${hh(hour + 1)}:00`;
}

/** Даты, которые попадают в окно доставки (сегодня + horizonDays), включая выходные. */
export function horizonDates(now: Date, rules: ScheduleRules): LocalDate[] {
  const today = localNow(now, rules.timezone).date;
  return Array.from({ length: rules.horizonDays + 1 }, (_, i) => addDays(today, i));
}

/** Сколько дней от a до b (b − a). */
export function diffDays(a: LocalDate, b: LocalDate): number {
  return Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);
}

/**
 * План на любые даты. Правила:
 *  - решение менеджера по конкретному часу конкретной даты главнее правила по умолчанию;
 *  - по умолчанию в будни открыт defaultOpenHours (10–11), в выходные — ничего;
 *  - прошедшие дни и часы сегодня, на которые поздно принимать заказ, — «приём закончен».
 * Без dates — окно, которое видит покупатель: сегодня + horizonDays.
 */
export function planDays(input: {
  now: Date;
  rules: ScheduleRules;
  overrides: readonly SlotOverride[];
  bookings: readonly BookingCount[];
  dates?: readonly LocalDate[];
}): DayPlan[] {
  const { rules } = input;
  const current = localNow(input.now, rules.timezone);
  const key = (date: LocalDate, hour: number) => `${date}|${hour}`;
  const overrides = new Map(input.overrides.map((o) => [key(o.date, o.hour), o.isOpen]));
  const bookings = new Map(input.bookings.map((b) => [key(b.date, b.hour), b.count]));
  const hours = slotHours(rules);
  const dates = input.dates ?? horizonDates(input.now, rules);

  return dates.map((date): DayPlan => {
    const offset = diffDays(current.date, date);
    const weekday = isoWeekday(date);
    const isWeekend = rules.closedIsoWeekdays.includes(weekday);
    const isToday = offset === 0;

    const slots = hours.map((hour): SlotPlan => {
      const booked = bookings.get(key(date, hour)) ?? 0;
      const override = overrides.get(key(date, hour));
      const isOpen = override ?? (!isWeekend && rules.defaultOpenHours.includes(hour));
      const source: SlotSource = override === undefined ? 'default' : 'manager';

      const tooLate = offset < 0 || (isToday && current.minutes + rules.sameDayLeadMinutes > hour * 60);
      let status: SlotStatus;
      if (tooLate) status = 'cutoff';
      else if (!isOpen) status = 'closed';
      else if (booked >= rules.capacity) status = 'full';
      else status = 'available';

      return { hour, label: slotLabel(hour), isOpen, source, booked, capacity: rules.capacity, status };
    });

    return {
      date,
      offset,
      isoWeekday: weekday,
      isWeekend,
      // Выходной становится днём доставки, только если менеджер открыл в нём часы.
      isDeliveryDay: !isWeekend || slots.some((s) => s.isOpen),
      managerEditable: offset >= 0,
      hasOverrides: slots.some((s) => s.source === 'manager'),
      slots,
    };
  });
}

export function findSlot(plan: readonly DayPlan[], date: LocalDate, hour: number): SlotPlan | undefined {
  return plan.find((d) => d.date === date)?.slots.find((s) => s.hour === hour);
}

const DAY_NAMES = ['Сегодня', 'Завтра', 'Послезавтра'];
const WEEKDAYS_SHORT = ['пн', 'вт', 'ср', 'чт', 'пт', 'сб', 'вс'];

export function dayName(offset: number): string {
  return DAY_NAMES[offset] ?? `Через ${offset} дн.`;
}

export function weekdayShort(date: LocalDate): string {
  return WEEKDAYS_SHORT[isoWeekday(date) - 1] ?? '';
}

/** «21 декабря» */
export function dateLabel(date: LocalDate): string {
  return new Intl.DateTimeFormat('ru-RU', { day: 'numeric', month: 'long', timeZone: 'UTC' }).format(
    new Date(`${date}T00:00:00Z`),
  );
}
