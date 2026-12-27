import { describe, expect, it } from 'vitest';
import {
  addDays,
  dateLabel,
  isLocalDate,
  isoWeekday,
  localNow,
  planDays,
  type DayPlan,
  type ScheduleRules,
} from './schedule.ts';

const rules: ScheduleRules = {
  timezone: 'Asia/Yekaterinburg', // UTC+5
  firstHour: 10,
  lastHour: 17,
  defaultOpenHours: [10],
  horizonDays: 2,
  bookingDays: 365,
  closedIsoWeekdays: [6, 7],
  sameDayLeadMinutes: 60,
  capacity: 1,
};

/** Локальное время Екатеринбурга → Date (UTC+5, без перехода на летнее время). */
const ekb = (local: string) => new Date(`${local}+05:00`);

const available = (day: DayPlan | undefined) =>
  day?.slots.filter((s) => s.status === 'available').map((s) => s.hour);

describe('planDays — правила по умолчанию', () => {
  it('в понедельник утром: сегодня, завтра и послезавтра открыт только 10–11', () => {
    const plan = planDays({ now: ekb('2026-12-21T08:00'), rules, overrides: [], bookings: [] });

    expect(plan.map((d) => d.date)).toEqual(['2026-12-21', '2026-12-22', '2026-12-23']);
    expect(plan.map(available)).toEqual([[10], [10], [10]]);
    expect(plan[0]?.slots).toHaveLength(7);
    expect(plan[0]?.slots.map((s) => s.label)).toContain('16:00–17:00');
    expect(plan.every((d) => d.managerEditable && !d.hasOverrides)).toBe(true);
  });

  it('менеджер настраивает и сегодня, и заранее: «во вторник ещё в обед», «в среду утром не можем»', () => {
    const plan = planDays({
      now: ekb('2026-12-21T08:00'),
      rules,
      overrides: [
        { date: '2026-12-21', hour: 12, isOpen: true },
        { date: '2026-12-21', hour: 16, isOpen: true },
        { date: '2026-12-22', hour: 13, isOpen: true },
        { date: '2026-12-23', hour: 10, isOpen: false },
      ],
      bookings: [],
    });

    expect(available(plan[0])).toEqual([10, 12, 16]);
    expect(plan[0]?.slots.find((s) => s.hour === 12)?.source).toBe('manager');
    expect(available(plan[1])).toEqual([10, 13]);
    expect(available(plan[2])).toEqual([]);
    expect(plan.map((d) => d.hasOverrides)).toEqual([true, true, true]);
    expect(plan.every((d) => d.managerEditable)).toBe(true);
  });

  it('план на любую дату — хоть через год; прошедшие дни закрыты для изменений', () => {
    const [past, farFuture] = planDays({
      now: ekb('2026-12-21T08:00'),
      rules,
      overrides: [{ date: '2027-12-21', hour: 15, isOpen: true }],
      bookings: [],
      dates: ['2026-12-18', '2027-12-21'],
    });
    expect(past?.managerEditable).toBe(false);
    expect(past?.slots.every((s) => s.status === 'cutoff')).toBe(true);
    expect(farFuture?.offset).toBe(365);
    expect(farFuture?.managerEditable).toBe(true);
    expect(available(farFuture)).toEqual([10, 15]);
  });

  it('менеджер может закрыть и сегодняшний 10–11', () => {
    const plan = planDays({
      now: ekb('2026-12-21T08:00'),
      rules,
      overrides: [{ date: '2026-12-21', hour: 10, isOpen: false }],
      bookings: [],
    });
    expect(available(plan[0])).toEqual([]);
    expect(plan[0]?.slots[0]?.status).toBe('closed');
  });
});

describe('planDays — выходные', () => {
  it('в пятницу суббота и воскресенье без доставки', () => {
    const plan = planDays({ now: ekb('2026-12-25T08:00'), rules, overrides: [], bookings: [] });
    expect(plan.map((d) => [d.date, d.isDeliveryDay])).toEqual([
      ['2026-12-25', true],
      ['2026-12-26', false],
      ['2026-12-27', false],
    ]);
    expect(plan.map(available)).toEqual([[10], [], []]);
  });

  it('в субботу по умолчанию доступен только понедельник (послезавтра)', () => {
    const plan = planDays({ now: ekb('2026-12-19T09:00'), rules, overrides: [], bookings: [] });
    expect(plan.map(available)).toEqual([[], [], [10]]);
    expect(plan.map((d) => [d.isWeekend, d.isDeliveryDay])).toEqual([[true, false], [true, false], [false, true]]);
    expect(plan[0]?.slots.every((s) => s.status === 'closed')).toBe(true);
  });

  it('выходной можно открыть в виде исключения', () => {
    const plan = planDays({
      now: ekb('2026-12-19T09:00'),
      rules,
      overrides: [{ date: '2026-12-19', hour: 12, isOpen: true }],
      bookings: [],
    });
    expect(available(plan[0])).toEqual([12]);
    expect(plan[0]?.isDeliveryDay).toBe(true);
    expect(plan[1]?.isDeliveryDay).toBe(false);
  });
});

describe('planDays — время и занятость', () => {
  it('сегодняшний слот доступен ровно до начала минус время на сборку заказа', () => {
    const at = (time: string) =>
      planDays({ now: ekb(`2026-12-21T${time}`), rules, overrides: [], bookings: [] })[0]?.slots[0]?.status;
    expect(at('09:00')).toBe('available');
    expect(at('09:01')).toBe('cutoff');
  });

  it('на завтра время приёма не ограничено — вечером 10–11 завтрашнего дня ещё доступен', () => {
    const plan = planDays({ now: ekb('2026-12-21T23:30'), rules, overrides: [], bookings: [] });
    expect(available(plan[0])).toEqual([]);
    expect(available(plan[1])).toEqual([10]);
  });

  it('заполненный слот становится занятым', () => {
    const plan = planDays({
      now: ekb('2026-12-21T08:00'),
      rules,
      overrides: [{ date: '2026-12-21', hour: 13, isOpen: true }],
      bookings: [
        { date: '2026-12-21', hour: 13, count: 1 },
        { date: '2026-12-22', hour: 10, count: 1 },
      ],
    });
    expect(plan[0]?.slots.find((s) => s.hour === 13)?.status).toBe('full');
    expect(available(plan[0])).toEqual([10]);
    expect(available(plan[1])).toEqual([]);
  });

  it('вместимость больше 1 принимает несколько заказов', () => {
    const plan = planDays({
      now: ekb('2026-12-21T08:00'),
      rules: { ...rules, capacity: 3 },
      overrides: [],
      bookings: [{ date: '2026-12-21', hour: 10, count: 2 }],
    });
    expect(plan[0]?.slots[0]?.status).toBe('available');
  });

  it('«сегодня» считается по часовому поясу доставки, а не по UTC', () => {
    // 19:30 UTC 21 декабря = 00:30 22 декабря в Екатеринбурге
    const plan = planDays({ now: new Date('2026-12-21T19:30:00Z'), rules, overrides: [], bookings: [] });
    expect(plan[0]?.date).toBe('2026-12-22');
  });
});

describe('даты', () => {
  it('localNow', () => {
    expect(localNow(ekb('2026-12-21T09:45'), rules.timezone)).toEqual({ date: '2026-12-21', minutes: 585 });
  });
  it('addDays через границу года', () => {
    expect(addDays('2026-12-31', 1)).toBe('2027-01-01');
  });
  it('isoWeekday', () => {
    expect(isoWeekday('2026-12-19')).toBe(6);
    expect(isoWeekday('2026-12-20')).toBe(7);
    expect(isoWeekday('2026-12-21')).toBe(1);
  });
  it('isLocalDate', () => {
    expect(isLocalDate('2026-12-21')).toBe(true);
    expect(isLocalDate('2026-02-30')).toBe(false);
    expect(isLocalDate('21.12.2026')).toBe(false);
  });
  it('dateLabel', () => {
    expect(dateLabel('2026-12-21')).toBe('21 декабря');
  });
});
