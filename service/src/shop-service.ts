import type pg from 'pg';
import { withTransaction, type Db } from './db/pool.ts';
import { slotLabel, type LocalDate } from './domain/schedule.ts';
import type { SlotService } from './slots-service.ts';

type Queryable = pg.Pool | pg.ClientBase;

export interface Section {
  slug: string;
  name: string;
}

export interface Product {
  id: number;
  slug: string;
  section: string | null;
  name: string;
  /** «Ура, девочка» — короткое название для карточки */
  title: string;
  /** «7 в 1» — сколько шаров в наборе */
  pieces: string | null;
  article: string | null;
  size: string | null;
  priceKop: number;
  imageUrl: string | null;
}

export interface CartLine {
  productId: number;
  name: string;
  title: string;
  article: string | null;
  size: string | null;
  imageUrl: string | null;
  qty: number;
  priceKop: number;
  lineTotalKop: number;
}

export interface AccessoryLine {
  code: string;
  name: string;
  article: string;
  imageUrl: string;
  priceKop: number;
  qty: number;
  lineTotalKop: number;
}

export interface CartView {
  items: CartLine[];
  accessories: AccessoryLine[];
  count: number;
  itemsTotalKop: number;
  accessoriesTotalKop: number;
  deliveryPriceKop: number;
  freeDeliveryFromKop: number;
  totalKop: number;
}

export interface Pricing {
  /** Сборка и доставка заказа. */
  deliveryPriceKop: number;
  /** С какой суммы сборка и доставка бесплатны. */
  freeDeliveryFromKop: number;
}

/**
 * Как на brav-o.ru: к каждому надутому набору автоматически добавляются
 * грузик и пакет для транспортировки (по одному на набор).
 */
export const ACCESSORIES = [
  { code: 'weight', name: 'Грузик серебряный конус', article: '1250-1', priceKop: 89_00, imageUrl: '/shop/static/img/weight.jpg' },
  { code: 'packet', name: 'Пакет для транспортировки надутых шаров с тиснением', article: '801015', priceKop: 35_00, imageUrl: '/shop/static/img/packet.jpg' },
] as const;

export interface CheckoutInput {
  customerName: string;
  phone: string;
  email: string | null;
  address: string;
  comment: string | null;
  date: LocalDate;
  hour: number;
}

export interface OrderLine {
  kind: 'set' | 'accessory';
  name: string;
  article: string | null;
  priceKop: number;
  qty: number;
}

export interface OrderView {
  id: number;
  publicId: string;
  status: string;
  customerName: string;
  phone: string;
  email: string | null;
  address: string;
  comment: string | null;
  deliveryDate: LocalDate;
  deliveryHour: number;
  deliveryLabel: string;
  itemsTotalKop: number;
  accessoriesTotalKop: number;
  deliveryPriceKop: number;
  totalKop: number;
  createdAt: string;
  items: OrderLine[];
}

export type PlaceOrderResult =
  | { kind: 'created'; order: OrderView }
  | { kind: 'empty_cart' }
  | { kind: 'slot_unavailable'; message: string };

class SlotTakenError extends Error {}

/** «Набор шаров "Ура, девочка" 7 в 1» → { title: «Ура, девочка», pieces: «7 в 1» } */
export function splitSetName(name: string): { title: string; pieces: string | null } {
  const m = /^Набор шаров\s+"(.+)"\s*(\d+\s*в\s*\d+)?\s*$/u.exec(name.trim());
  if (!m) return { title: name.trim(), pieces: null };
  return { title: m[1]!.trim(), pieces: m[2]?.replace(/\s+/g, ' ') ?? null };
}

/** +7 (912) 345-67-89, или null, если это не 10-значный российский номер. */
export function normalizePhone(raw: string): string | null {
  let digits = raw.replace(/\D/g, '');
  if (digits.length === 11 && (digits.startsWith('8') || digits.startsWith('7'))) digits = digits.slice(1);
  if (digits.length !== 10) return null;
  return `+7 (${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6, 8)}-${digits.slice(8)}`;
}

/** Расчёт корзины — чистая функция, её же используют страница и оформление заказа. */
export function priceCart(items: CartLine[], pricing: Pricing): CartView {
  const count = items.reduce((s, i) => s + i.qty, 0);
  const accessories: AccessoryLine[] =
    count === 0 ? [] : ACCESSORIES.map((a) => ({ ...a, qty: count, lineTotalKop: a.priceKop * count }));
  const itemsTotalKop = items.reduce((s, i) => s + i.lineTotalKop, 0);
  const accessoriesTotalKop = accessories.reduce((s, a) => s + a.lineTotalKop, 0);
  const subtotal = itemsTotalKop + accessoriesTotalKop;
  const deliveryPriceKop = count === 0 || subtotal >= pricing.freeDeliveryFromKop ? 0 : pricing.deliveryPriceKop;
  return {
    items,
    accessories,
    count,
    itemsTotalKop,
    accessoriesTotalKop,
    deliveryPriceKop,
    freeDeliveryFromKop: pricing.freeDeliveryFromKop,
    totalKop: subtotal + deliveryPriceKop,
  };
}

export function createShopService(deps: { db: Db; slots: SlotService; pricing: Pricing }) {
  const { db, slots, pricing } = deps;

  async function listSections(): Promise<Section[]> {
    const { rows } = await db.query<Section>('SELECT slug, name FROM product_sections ORDER BY sort, id');
    return rows;
  }

  async function listProducts(): Promise<Product[]> {
    const { rows } = await db.query<Omit<Product, 'title' | 'pieces'>>(
      `SELECT p.id::int AS id, p.slug, s.slug AS section, p.name, p.article, p.size,
              p.price_kop AS "priceKop", p.image_url AS "imageUrl"
         FROM products p LEFT JOIN product_sections s ON s.id = p.section_id
        WHERE p.is_active
        ORDER BY s.sort NULLS LAST, p.sort, p.id`,
    );
    return rows.map((r) => ({ ...r, ...splitSetName(r.name) }));
  }

  async function cartLines(q: Queryable, cartId: string): Promise<CartLine[]> {
    const { rows } = await q.query<Omit<CartLine, 'lineTotalKop' | 'title'>>(
      `SELECT p.id::int AS "productId", p.name, p.article, p.size, p.image_url AS "imageUrl",
              ci.qty, p.price_kop AS "priceKop"
         FROM cart_items ci JOIN products p ON p.id = ci.product_id
        WHERE ci.cart_id = $1 AND p.is_active
        ORDER BY ci.added_at, p.id`,
      [cartId],
    );
    return rows.map((r) => ({ ...r, title: splitSetName(r.name).title, lineTotalKop: r.qty * r.priceKop }));
  }

  async function getCart(cartId: string | undefined): Promise<CartView> {
    return priceCart(cartId ? await cartLines(db, cartId) : [], pricing);
  }

  async function ensureCart(cartId: string | undefined): Promise<string> {
    if (cartId) {
      const { rowCount } = await db.query('UPDATE carts SET updated_at = now() WHERE id = $1', [cartId]);
      if (rowCount) return cartId;
    }
    const { rows } = await db.query<{ id: string }>('INSERT INTO carts DEFAULT VALUES RETURNING id');
    return rows[0]!.id;
  }

  /** Установить количество набора в корзине (0 — убрать). Как счётчик «− 1 +» на сайте. */
  async function setQty(cartId: string | undefined, productId: number, qty: number) {
    const product = await db.query('SELECT 1 FROM products WHERE id = $1 AND is_active', [productId]);
    if (!product.rowCount) return null;
    const id = await ensureCart(cartId);
    if (qty <= 0) {
      await db.query('DELETE FROM cart_items WHERE cart_id = $1 AND product_id = $2', [id, productId]);
    } else {
      await db.query(
        `INSERT INTO cart_items (cart_id, product_id, qty) VALUES ($1, $2, $3)
         ON CONFLICT (cart_id, product_id) DO UPDATE SET qty = EXCLUDED.qty`,
        [id, productId, qty],
      );
    }
    return { cartId: id, cart: await getCart(id) };
  }

  async function placeOrder(cartId: string | undefined, input: CheckoutInput): Promise<PlaceOrderResult> {
    if (!cartId) return { kind: 'empty_cart' };
    try {
      return await withTransaction(db, async (client): Promise<PlaceOrderResult> => {
        // Блокируем корзину: двойной клик «Оформить заказ» не создаст два заказа.
        const locked = await client.query('SELECT 1 FROM carts WHERE id = $1 FOR UPDATE', [cartId]);
        if (!locked.rowCount) return { kind: 'empty_cart' };
        const cart = priceCart(await cartLines(client, cartId), pricing);
        if (cart.items.length === 0) return { kind: 'empty_cart' };

        const inserted = await client.query<{ id: number }>(
          `INSERT INTO orders (customer_name, phone, email, address, comment, delivery_date, delivery_hour,
                               items_total_kop, accessories_total_kop, delivery_price_kop, total_kop)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id::int AS id`,
          [
            input.customerName, input.phone, input.email, input.address, input.comment, input.date, input.hour,
            cart.itemsTotalKop, cart.accessoriesTotalKop, cart.deliveryPriceKop, cart.totalKop,
          ],
        );
        const orderId = inserted.rows[0]!.id;

        // Бронь слота в той же транзакции: слот заняли — заказ не создаётся.
        const reserved = await slots.reserveWith(client, {
          date: input.date,
          hour: input.hour,
          externalOrderId: String(orderId),
          comment: input.customerName,
        });
        if (reserved.kind !== 'created') {
          throw new SlotTakenError(reserved.kind === 'unavailable' ? reserved.reason : 'Слот недоступен');
        }
        await client.query('UPDATE orders SET reservation_id = $2 WHERE id = $1', [orderId, reserved.reservation.id]);

        const lines = [
          ...cart.items.map((i) => ({ product_id: i.productId, kind: 'set', name: i.name, article: i.article, price_kop: i.priceKop, qty: i.qty })),
          ...cart.accessories.map((a) => ({ product_id: null, kind: 'accessory', name: a.name, article: a.article, price_kop: a.priceKop, qty: a.qty })),
        ].map((line, index) => ({ ...line, line_no: index + 1 }));
        await client.query(
          `INSERT INTO order_items (order_id, product_id, kind, name, article, price_kop, qty, line_no)
           SELECT $1, x.product_id, x.kind, x.name, x.article, x.price_kop, x.qty, x.line_no
             FROM jsonb_to_recordset($2::jsonb)
               AS x(product_id bigint, kind text, name text, article text, price_kop int, qty int, line_no int)`,
          [orderId, JSON.stringify(lines)],
        );
        await client.query('DELETE FROM cart_items WHERE cart_id = $1', [cartId]);

        const [order] = await loadOrders(client, 'o.id = $1', [orderId]);
        return { kind: 'created', order: order! };
      });
    } catch (error) {
      if (error instanceof SlotTakenError) {
        return { kind: 'slot_unavailable', message: `${error.message}. Выберите другое время доставки.` };
      }
      throw error;
    }
  }

  async function loadOrders(q: Queryable, where: string, params: unknown[], limit = 500): Promise<OrderView[]> {
    const { rows } = await q.query<Omit<OrderView, 'deliveryLabel' | 'createdAt'> & { createdAt: Date }>(
      `SELECT o.id::int AS id, o.public_id AS "publicId", o.status, o.customer_name AS "customerName",
              o.phone, o.email, o.address, o.comment,
              o.delivery_date AS "deliveryDate", o.delivery_hour AS "deliveryHour",
              o.items_total_kop AS "itemsTotalKop", o.accessories_total_kop AS "accessoriesTotalKop",
              o.delivery_price_kop AS "deliveryPriceKop", o.total_kop AS "totalKop", o.created_at AS "createdAt",
              COALESCE((SELECT jsonb_agg(jsonb_build_object('kind', oi.kind, 'name', oi.name, 'article', oi.article,
                                                            'priceKop', oi.price_kop, 'qty', oi.qty) ORDER BY oi.line_no)
                          FROM order_items oi WHERE oi.order_id = o.id), '[]'::jsonb) AS items
         FROM orders o
        WHERE ${where}
        ORDER BY o.delivery_date, o.delivery_hour, o.id
        LIMIT ${Number(limit)}`,
      params,
    );
    return rows.map((r) => ({ ...r, deliveryLabel: slotLabel(r.deliveryHour), createdAt: r.createdAt.toISOString() }));
  }

  const getOrderByPublicId = async (publicId: string) =>
    (await loadOrders(db, 'o.public_id = $1', [publicId]))[0] ?? null;

  const listOrdersForDates = (dates: LocalDate[]) =>
    loadOrders(db, "o.delivery_date = ANY($1::date[]) AND o.status <> 'cancelled'", [dates]);

  /** Все предстоящие заказы (с сегодняшнего дня) — для раздела менеджера. */
  const listUpcomingOrders = (from: LocalDate) =>
    loadOrders(db, "o.delivery_date >= $1::date AND o.status <> 'cancelled'", [from], 300);

  return { listSections, listProducts, getCart, setQty, placeOrder, getOrderByPublicId, listOrdersForDates, listUpcomingOrders, pricing };
}

export type ShopService = ReturnType<typeof createShopService>;
