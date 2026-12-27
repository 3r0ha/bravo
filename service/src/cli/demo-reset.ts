// Очистить демо-стенд перед показом: заказы, корзины, брони, решения менеджера по слотам, демо-часы.
// Менеджеры и каталог остаются.   pnpm demo:reset
import { createPool } from '../db/pool.ts';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL не задан');
const db = createPool(url);
await db.query(
  `TRUNCATE order_items, orders, cart_items, carts, reservations, slot_overrides, slot_audit, app_settings
   RESTART IDENTITY`,
);
await db.query('ALTER SEQUENCE order_number_seq RESTART WITH 1001');
console.log('Демо-стенд очищен: заказов нет, часы доставки по умолчанию, режим показа выключен');
await db.end();
