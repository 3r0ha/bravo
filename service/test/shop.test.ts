import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.ts';
import { migrate } from '../src/db/migrate.ts';
import { createPool, type Db } from '../src/db/pool.ts';
import { createDemoClock } from '../src/demo-clock.ts';
import { seedDemoCatalog } from '../src/demo-seed.ts';
import { buildApp } from '../src/http/app.ts';
import { createShopService, normalizePhone, priceCart } from '../src/shop-service.ts';
import { createSlotService } from '../src/slots-service.ts';

const DATABASE_URL =
  process.env.TEST_DATABASE_URL ?? 'postgres://bravo:bravo@127.0.0.1:55441/bravo_slots_test';
const config = loadConfig({
  DATABASE_URL,
  SESSION_SECRET: 'b'.repeat(64),
  COOKIE_SECURE: 'false',
  API_KEYS: 'k',
  SLOT_CAPACITY: '1',
});
const ekb = (local: string) => new Date(`${local}+05:00`);

let clock = ekb('2026-12-21T08:00');
let db: Db;
let app: FastifyInstance;
let productIds: number[] = [];

beforeAll(async () => {
  db = createPool(DATABASE_URL);
  await migrate(db);
  await seedDemoCatalog(db);
  const slots = createSlotService({ db, rules: config.rules, now: () => clock });
  const shop = createShopService({
    db,
    slots,
    pricing: { deliveryPriceKop: config.deliveryPriceKop, freeDeliveryFromKop: config.freeDeliveryFromKop },
  });
  const demo = { ...createDemoClock({ db, enabled: true, timezone: config.rules.timezone }), now: async () => clock };
  app = await buildApp({ config, db, service: slots, shop, clock: demo, logger: false });
  productIds = (await shop.listProducts()).map((p) => p.id);
});

afterAll(async () => {
  await app?.close();
  await db?.end();
});

beforeEach(async () => {
  clock = ekb('2026-12-21T08:00');
  await db.query('TRUNCATE order_items, orders, cart_items, carts, reservations, slot_overrides, slot_audit, app_settings');
});

/** Покупатель с собственной корзиной (cookie). */
function customer() {
  let cookie = '';
  const call = async (method: 'GET' | 'PUT' | 'POST', url: string, payload?: object) => {
    const res = await app.inject({
      method,
      url,
      headers: { cookie, ...(payload ? { 'content-type': 'application/json' } : {}) },
      payload: payload ? JSON.stringify(payload) : undefined,
    });
    const set = res.headers['set-cookie'];
    if (set) cookie = String(Array.isArray(set) ? set[0] : set).split(';')[0]!;
    return res;
  };
  return {
    setQty: (productId: number, qty: number) => call('PUT', `/shop/api/cart/items/${productId}`, { qty }),
    cart: () => call('GET', '/shop/api/cart'),
    order: (date: string, hour: number, extra: object = {}) =>
      call('POST', '/shop/api/orders', {
        lastName: 'Иванова', firstName: 'Анна', phone: '8 912 345-67-89', email: 'anna@example.ru',
        address: 'Екатеринбург, Базовый пер., 52', flat: '12', date, hour, ...extra,
      }),
    page: (url: string) => call('GET', url),
  };
}

describe('расчёт корзины (как на brav-o.ru)', () => {
  it('набор 1 589 ₽ + грузик 89 ₽ + пакет 35 ₽ + сборка 500 ₽ = 2 213 ₽', () => {
    const cart = priceCart(
      [{ productId: 1, name: 'Ура, девочка', article: null, size: null, imageUrl: null, qty: 1, priceKop: 158_900, lineTotalKop: 158_900 }],
      { deliveryPriceKop: 50_000, freeDeliveryFromKop: 1_000_000 },
    );
    expect(cart.totalKop).toBe(221_300);
  });

  it('от 10 000 ₽ сборка и доставка бесплатны', () => {
    const cart = priceCart(
      [{ productId: 1, name: 'x', article: null, size: null, imageUrl: null, qty: 7, priceKop: 158_900, lineTotalKop: 7 * 158_900 }],
      { deliveryPriceKop: 50_000, freeDeliveryFromKop: 1_000_000 },
    );
    expect(cart.deliveryPriceKop).toBe(0);
    expect(cart.accessoriesTotalKop).toBe(7 * (8_900 + 3_500));
  });

  it('телефон приводится к +7 (XXX) XXX-XX-XX', () => {
    expect(normalizePhone('8 (912) 345-67-89')).toBe('+7 (912) 345-67-89');
    expect(normalizePhone('+7 912 3456789')).toBe('+7 (912) 345-67-89');
    expect(normalizePhone('12345')).toBeNull();
  });
});

describe('витрина: от корзины до заказа', () => {
  it('страница витрины открывается и содержит 30 наборов', async () => {
    const res = await customer().page('/shop');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-security-policy']).toContain("'unsafe-eval'");
    const data = JSON.parse(/<script type="application\/json" id="shop-data">(.*?)<\/script>/s.exec(res.body)![1]!);
    expect(data.products).toHaveLength(30);
    expect(data.sections.map((s: { name: string }) => s.name)).toContain('День рождения');
  });

  it('несколько наборов → заказ → слот занят → менеджер видит заказ', async () => {
    const c = customer();
    expect((await c.setQty(productIds[0]!, 2)).statusCode).toBe(200);
    const cart = (await c.setQty(productIds[1]!, 1)).json();
    expect(cart.count).toBe(3);
    expect(cart.accessories.map((a: { qty: number }) => a.qty)).toEqual([3, 3]);

    const res = await c.order('2026-12-21', 10);
    expect(res.statusCode).toBe(201);
    const { orderId, url } = res.json();
    expect(url).toMatch(/^\/shop\/order\/[0-9a-f-]{36}$/);

    // корзина очищена, слот 10–11 исчез у покупателей
    expect((await c.cart()).json().count).toBe(0);
    const slots = (await app.inject({ method: 'GET', url: '/api/v1/slots' })).json();
    expect(slots.days[0].slots).toEqual([]);

    // страница «Спасибо»
    const thanks = await c.page(url);
    expect(thanks.body).toContain(`Заказ №&nbsp;${orderId} принят`);
    expect(thanks.body).toContain('с 10:00 до 11:00');

    const order = await db.query('SELECT o.total_kop, r.slot_hour FROM orders o JOIN reservations r ON r.id = o.reservation_id WHERE o.id = $1', [orderId]);
    expect(order.rows[0]).toEqual({ total_kop: cart.totalKop, slot_hour: 10 });
  });

  it('второй покупатель на тот же слот получает отказ, его заказ не создаётся', async () => {
    const a = customer();
    const b = customer();
    await a.setQty(productIds[0]!, 1);
    await b.setQty(productIds[2]!, 1);
    expect((await a.order('2026-12-22', 10)).statusCode).toBe(201);
    const second = await b.order('2026-12-22', 10);
    expect(second.statusCode).toBe(409);
    expect(second.json().error).toBe('slot_unavailable');
    expect((await b.cart()).json().count).toBe(1); // корзина осталась — можно выбрать другое время
    const orders = await db.query('SELECT count(*)::int AS n FROM orders');
    expect(orders.rows[0].n).toBe(1);
  });

  it('пустая корзина и ошибки в полях', async () => {
    const c = customer();
    expect((await c.order('2026-12-21', 10)).json().error).toBe('empty_cart');
    await c.setQty(productIds[0]!, 1);
    const bad = await c.order('2026-12-21', 10, { phone: '123', lastName: '' });
    expect(bad.statusCode).toBe(422);
    expect(Object.keys(bad.json().errors).sort()).toEqual(['lastName', 'phone']);
  });

  it('изменение корзины только JSON-запросом', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: `/shop/api/cart/items/${productIds[0]}`,
      headers: { 'content-type': 'application/x-www-form-urlencoded' },
      payload: 'qty=1',
    });
    expect(res.statusCode).toBe(415);
  });
});
