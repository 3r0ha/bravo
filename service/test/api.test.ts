import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { upsertManager } from '../src/auth.ts';
import { loadConfig } from '../src/config.ts';
import { migrate } from '../src/db/migrate.ts';
import { createPool, type Db } from '../src/db/pool.ts';
import { createDemoClock } from '../src/demo-clock.ts';
import { seedDemoCatalog } from '../src/demo-seed.ts';
import { buildApp } from '../src/http/app.ts';
import { createShopService } from '../src/shop-service.ts';
import { createSlotService } from '../src/slots-service.ts';

const DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://bravo:bravo@127.0.0.1:55441/bravo_slots_test';
const API_KEY = 'test-api-key-123';

const config = loadConfig({
  DATABASE_URL,
  SESSION_SECRET: 'a'.repeat(64),
  COOKIE_SECURE: 'false',
  API_KEYS: API_KEY,
  CORS_ORIGINS: 'https://brav-o.ru',
  SLOT_CAPACITY: '1',
});

/** Локальное время Екатеринбурга (UTC+5). */
const ekb = (local: string) => new Date(`${local}+05:00`);

let clock = ekb('2026-12-21T08:00'); // понедельник
let db: Db;
let app: FastifyInstance;

beforeAll(async () => {
  db = createPool(DATABASE_URL);
  await db.query('DROP SCHEMA public CASCADE; CREATE SCHEMA public;');
  await migrate(db);
  await upsertManager(db, { login: 'olga', name: 'Ольга', password: 'correct-horse-battery' });
  await seedDemoCatalog(db);
  const service = createSlotService({ db, rules: config.rules, now: () => clock });
  const shop = createShopService({
    db,
    slots: service,
    pricing: { deliveryPriceKop: config.deliveryPriceKop, freeDeliveryFromKop: config.freeDeliveryFromKop },
  });
  const demoClock = { ...createDemoClock({ db, enabled: true, timezone: config.rules.timezone }), now: async () => clock };
  app = await buildApp({ config, db, service, shop, clock: demoClock, logger: false });
});

afterAll(async () => {
  await app?.close();
  await db?.end();
});

beforeEach(async () => {
  clock = ekb('2026-12-21T08:00');
  await db.query('TRUNCATE order_items, orders, cart_items, carts, reservations, slot_overrides, slot_audit, app_settings');
});

async function publicSlots() {
  const res = await app.inject({ method: 'GET', url: '/api/v1/slots', headers: { origin: 'https://brav-o.ru' } });
  expect(res.statusCode).toBe(200);
  return res.json() as { days: { date: string; label: string; slots: { hour: number }[] }[] };
}

const hoursByDay = async () =>
  Object.fromEntries((await publicSlots()).days.map((d) => [d.date, d.slots.map((s) => s.hour)]));

async function login(password = 'correct-horse-battery') {
  const res = await app.inject({
    method: 'POST',
    url: '/manager/login',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    payload: `login=OLGA&password=${encodeURIComponent(password)}`,
  });
  const cookie = String(res.headers['set-cookie'] ?? '').split(';')[0];
  return { res, cookie };
}

async function managerSession() {
  const { cookie } = await login();
  const page = await app.inject({ method: 'GET', url: '/manager', headers: { cookie } });
  const csrf = /data-csrf="([^"]+)"/.exec(page.body)?.[1] ?? '';
  return { cookie, csrf };
}

const reserve = (body: object, key = API_KEY) =>
  app.inject({
    method: 'POST',
    url: '/api/v1/reservations',
    headers: { authorization: `Bearer ${key}` },
    payload: body,
  });

describe('публичное API слотов', () => {
  it('по умолчанию: сегодня, завтра и послезавтра — только 10–11', async () => {
    const data = await publicSlots();
    expect(data.days.map((d) => d.label)).toEqual(['Сегодня', 'Завтра', 'Послезавтра']);
    expect(await hoursByDay()).toEqual({ '2026-12-21': [10], '2026-12-22': [10], '2026-12-23': [10] });
  });

  it('разрешает CORS только сайту магазина', async () => {
    const ok = await app.inject({ method: 'GET', url: '/api/v1/slots', headers: { origin: 'https://brav-o.ru' } });
    expect(ok.headers['access-control-allow-origin']).toBe('https://brav-o.ru');
    const evil = await app.inject({ method: 'GET', url: '/api/v1/slots', headers: { origin: 'https://evil.example' } });
    expect(evil.headers['access-control-allow-origin']).toBeUndefined();
  });

  it('в субботу покупатель видит только понедельник; выходные помечены', async () => {
    clock = ekb('2026-12-19T09:00');
    expect(await hoursByDay()).toEqual({ '2026-12-19': [], '2026-12-20': [], '2026-12-21': [10] });
    const days = (await publicSlots()).days as unknown as { isDeliveryDay: boolean }[];
    expect(days.map((d) => d.isDeliveryDay)).toEqual([false, false, true]);
  });
});

describe('любая дата у покупателя', () => {
  it('день из календаря: по умолчанию 10–11, решения менеджера учитываются', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/slots?date=2027-01-12' });
    expect(res.statusCode).toBe(200);
    expect(res.json().days[0]).toMatchObject({ date: '2027-01-12', label: null, weekday: 'вт', isDeliveryDay: true });
    expect(res.json().days[0].slots.map((s: { hour: number }) => s.hour)).toEqual([10]);
    expect(res.json().maxDate).toBe('2027-12-21');
    expect((await app.inject({ method: 'GET', url: '/api/v1/slots?date=2028-06-01' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/api/v1/slots?date=2026-12-20' })).statusCode).toBe(404);
  });

  it('календарь показывает, сколько свободного времени в каждый день', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/v1/calendar?from=2026-12-18&to=2026-12-28' });
    const days = res.json().days as { date: string; available: number; isDeliveryDay: boolean }[];
    expect(days[0]!.date).toBe('2026-12-21'); // прошедшие дни не отдаём
    expect(days.find((d) => d.date === '2026-12-26')).toMatchObject({ isDeliveryDay: false, available: 0 });
    expect(days.find((d) => d.date === '2026-12-28')).toMatchObject({ isDeliveryDay: true, available: 1 });
  });

  it('бронь на дальнюю дату — можно в пределах года', async () => {
    expect((await reserve({ date: '2027-01-12', hour: 10, externalOrderId: 'far-1' })).statusCode).toBe(201);
    const tooFar = await reserve({ date: '2028-01-11', hour: 10, externalOrderId: 'far-2' });
    expect(tooFar.statusCode).toBe(409);
    expect(tooFar.json().message).toMatch(/не принимаем/);
  });
});

describe('менеджерский раздел', () => {
  it('неверный пароль — 401, без входа — редирект и 401 в API', async () => {
    expect((await login('wrong-password')).res.statusCode).toBe(401);
    const page = await app.inject({ method: 'GET', url: '/manager' });
    expect(page.statusCode).toBe(303);
    expect(page.headers.location).toBe('/manager/login');
    expect((await app.inject({ method: 'GET', url: '/manager/api/plan' })).statusCode).toBe(401);
  });

  it('изменение без CSRF-токена отклоняется', async () => {
    const { cookie } = await managerSession();
    const res = await app.inject({
      method: 'PUT',
      url: '/manager/api/slots',
      headers: { cookie },
      payload: { date: '2026-12-21', hours: [12], isOpen: true },
    });
    expect(res.statusCode).toBe(403);
  });

  it('менеджер открывает слоты на сегодня — покупатель сразу их видит', async () => {
    const { cookie, csrf } = await managerSession();
    const res = await app.inject({
      method: 'PUT',
      url: '/manager/api/slots',
      headers: { cookie, 'x-csrf-token': csrf },
      payload: { date: '2026-12-21', hours: [12, 13, 16], isOpen: true },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().days[0].slots.filter((s: { isOpen: boolean }) => s.isOpen).map((s: { hour: number }) => s.hour)).toEqual([10, 12, 13, 16]);
    expect((await hoursByDay())['2026-12-21']).toEqual([10, 12, 13, 16]);

    const audit = await db.query('SELECT count(*)::int AS n FROM slot_audit');
    expect(audit.rows[0].n).toBe(3);
  });

  it('менеджер настраивает любой будущий день, а прошедший — нет', async () => {
    const { cookie, csrf } = await managerSession();
    const put = (payload: object) =>
      app.inject({ method: 'PUT', url: '/manager/api/slots', headers: { cookie, 'x-csrf-token': csrf }, payload });

    // завтра ещё и в обед, послезавтра утром не можем
    expect((await put({ date: '2026-12-22', hours: [13], isOpen: true })).statusCode).toBe(200);
    expect((await put({ date: '2026-12-23', hours: [10], isOpen: false })).statusCode).toBe(200);
    expect(await hoursByDay()).toEqual({ '2026-12-21': [10], '2026-12-22': [10, 13], '2026-12-23': [] });

    // через год — можно; вчера — нельзя
    expect((await put({ date: '2027-12-21', hours: [15], isOpen: true })).statusCode).toBe(200);
    const past = await put({ date: '2026-12-20', hours: [10], isOpen: true });
    expect(past.statusCode).toBe(409);
    expect(past.json().error).toBe('day_not_editable');

    // сегодняшний час, на который уже поздно
    clock = ekb('2026-12-21T12:30');
    const late = await put({ date: '2026-12-21', hours: [11], isOpen: true });
    expect(late.json().error).toBe('too_late');
  });

  it('расписание на любой диапазон дат и сброс дня к обычному', async () => {
    const { cookie, csrf } = await managerSession();
    await app.inject({
      method: 'PUT',
      url: '/manager/api/slots',
      headers: { cookie, 'x-csrf-token': csrf },
      payload: { date: '2027-03-08', hours: [10, 11, 12], isOpen: true },
    });
    const res = await app.inject({ method: 'GET', url: '/manager/api/schedule?from=2027-03-06&days=3', headers: { cookie } });
    const days = res.json().days as { date: string; isWeekend: boolean; hasOverrides: boolean; visibleToCustomersFrom: string; slots: { hour: number; isOpen: boolean }[] }[];
    expect(days.map((d) => [d.date, d.isWeekend, d.hasOverrides])).toEqual([
      ['2027-03-06', true, false],
      ['2027-03-07', true, false],
      ['2027-03-08', false, true],
    ]);
    expect(days[2]!.slots.filter((s) => s.isOpen).map((s) => s.hour)).toEqual([10, 11, 12]);
    expect(days[2]!.visibleToCustomersFrom).toBeNull(); // в пределах года — покупатель может выбрать уже сейчас
    const far = await app.inject({ method: 'GET', url: '/manager/api/schedule?from=2028-01-10&days=1', headers: { cookie } });
    expect(far.json().days[0].visibleToCustomersFrom).toBe('2027-01-10');

    const reset = await app.inject({ method: 'DELETE', url: '/manager/api/slots/2027-03-08', headers: { cookie, 'x-csrf-token': csrf } });
    expect(reset.statusCode).toBe(200);
    const after = await app.inject({ method: 'GET', url: '/manager/api/schedule?from=2027-03-08&days=1', headers: { cookie } });
    expect(after.json().days[0].hasOverrides).toBe(false);
    expect(after.json().days[0].slots.filter((s: { isOpen: boolean }) => s.isOpen).map((s: { hour: number }) => s.hour)).toEqual([10]);
  });

  it('выходной можно открыть в виде исключения — покупатель его увидит', async () => {
    clock = ekb('2026-12-25T09:00'); // пятница
    const { cookie, csrf } = await managerSession();
    await app.inject({
      method: 'PUT',
      url: '/manager/api/slots',
      headers: { cookie, 'x-csrf-token': csrf },
      payload: { date: '2026-12-26', hours: [12], isOpen: true },
    });
    expect(await hoursByDay()).toEqual({ '2026-12-25': [10], '2026-12-26': [12], '2026-12-27': [] });
  });

  it('менеджер задаёт, сколько заказов курьер успевает за час', async () => {
    const { cookie, csrf } = await managerSession();
    const res = await app.inject({
      method: 'PUT',
      url: '/manager/api/capacity',
      headers: { cookie, 'x-csrf-token': csrf },
      payload: { capacity: 2 },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().capacity).toBe(2);
    expect((await reserve({ date: '2026-12-22', hour: 10, externalOrderId: 'c1' })).statusCode).toBe(201);
    expect((await hoursByDay())['2026-12-22']).toEqual([10]); // 1 из 2 — ещё доступен
    expect((await reserve({ date: '2026-12-22', hour: 10, externalOrderId: 'c2' })).statusCode).toBe(201);
    expect((await hoursByDay())['2026-12-22']).toEqual([]); // 2 из 2 — занят
    expect((await reserve({ date: '2026-12-22', hour: 10, externalOrderId: 'c3' })).statusCode).toBe(409);
  });

  it('план для менеджера показывает брони', async () => {
    await reserve({ date: '2026-12-22', hour: 10, externalOrderId: 'A-1' });
    const { cookie } = await managerSession();
    const res = await app.inject({ method: 'GET', url: '/manager/api/plan', headers: { cookie } });
    const body = res.json();
    expect(body.reservations).toHaveLength(1);
    expect(body.reservations[0]).toMatchObject({ externalOrderId: 'A-1', label: '10:00–11:00' });
    expect(body.days[1].slots[0].status).toBe('full');
  });
});

describe('бронирование (Битрикс → сервис)', () => {
  it('без ключа — 401', async () => {
    expect((await reserve({ date: '2026-12-21', hour: 10, externalOrderId: '1' }, 'nope')).statusCode).toBe(401);
  });

  it('некорректное тело — 422', async () => {
    const res = await reserve({ date: '21.12.2026', hour: 'десять', externalOrderId: '1' });
    expect(res.statusCode).toBe(422);
  });

  it('бронь, повтор, чужой заказ, другой слот', async () => {
    const created = await reserve({ date: '2026-12-21', hour: 10, externalOrderId: '1001', comment: 'Набор «Сердца»' });
    expect(created.statusCode).toBe(201);
    expect(created.json()).toMatchObject({ date: '2026-12-21', hour: 10, label: '10:00–11:00', status: 'active' });

    const again = await reserve({ date: '2026-12-21', hour: 10, externalOrderId: '1001' });
    expect(again.statusCode).toBe(200);
    expect(again.json().id).toBe(created.json().id);

    const other = await reserve({ date: '2026-12-21', hour: 10, externalOrderId: '1002' });
    expect(other.statusCode).toBe(409);
    expect(other.json().error).toBe('slot_unavailable');

    const moved = await reserve({ date: '2026-12-22', hour: 10, externalOrderId: '1001' });
    expect(moved.statusCode).toBe(409);
    expect(moved.json().error).toBe('order_has_other_reservation');

    expect((await hoursByDay())['2026-12-21']).toEqual([]);
  });

  it('закрытый слот и слот после отсечки не бронируются', async () => {
    expect((await reserve({ date: '2026-12-22', hour: 14, externalOrderId: 'x1' })).statusCode).toBe(409);
    clock = ekb('2026-12-21T09:30');
    const late = await reserve({ date: '2026-12-21', hour: 10, externalOrderId: 'x2' });
    expect(late.statusCode).toBe(409);
    expect(late.json().message).toMatch(/закончился/);
    expect((await reserve({ date: '2026-12-26', hour: 10, externalOrderId: 'x3' })).statusCode).toBe(409);
  });

  it('гонка: 10 одновременных заказов на один слот — проходит ровно один', async () => {
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) => reserve({ date: '2026-12-22', hour: 10, externalOrderId: `race-${i}` })),
    );
    const codes = results.map((r) => r.statusCode).sort();
    expect(codes.filter((c) => c === 201)).toHaveLength(1);
    expect(codes.filter((c) => c === 409)).toHaveLength(9);
    const count = await db.query("SELECT count(*)::int AS n FROM reservations WHERE status = 'active'");
    expect(count.rows[0].n).toBe(1);
  });

  it('отмена освобождает слот; повторная отмена безопасна; неизвестная бронь — 404', async () => {
    const created = (await reserve({ date: '2026-12-21', hour: 10, externalOrderId: '2001' })).json();
    const cancel = () =>
      app.inject({
        method: 'POST',
        url: `/api/v1/reservations/${created.id}/cancel`,
        headers: { authorization: `Bearer ${API_KEY}` },
      });
    expect((await cancel()).json().status).toBe('cancelled');
    expect((await cancel()).statusCode).toBe(200);
    expect((await hoursByDay())['2026-12-21']).toEqual([10]);

    const missing = await app.inject({
      method: 'POST',
      url: '/api/v1/reservations/not-a-uuid/cancel',
      headers: { authorization: `Bearer ${API_KEY}` },
    });
    expect(missing.statusCode).toBe(404);
  });
});
