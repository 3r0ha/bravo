import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AppConfig } from '../config.ts';
import type { DemoClock } from '../demo-clock.ts';
import { demoInfo } from './demo-info.ts';
import { normalizePhone, type ShopService } from '../shop-service.ts';
import type { SlotService } from '../slots-service.ts';
import { orderPage, shopPage } from './shop-views.ts';

const CART_COOKIE = 'bravo_cart';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

// Alpine.js (как на сайте) вычисляет выражения в разметке через new Function —
// на страницах витрины CSP разрешает 'unsafe-eval'. В менеджерском разделе — нет.
const SHOP_CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-eval'",
  "style-src 'self'",
  "img-src 'self' data:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

function cartIdOf(request: FastifyRequest): string | undefined {
  const raw = request.cookies?.[CART_COOKIE];
  return raw && UUID_RE.test(raw) ? raw : undefined;
}

interface CheckoutBody {
  lastName: string;
  firstName: string;
  phone: string;
  email?: string;
  address: string;
  flat?: string;
  entrance?: string;
  comment?: string;
  date: string;
  hour: number;
}

export async function shopRoutes(
  app: FastifyInstance,
  opts: { config: AppConfig; shop: ShopService; slots: SlotService; clock: DemoClock },
) {
  const { config, shop, clock } = opts;

  const setCartCookie = (reply: FastifyReply, id: string) =>
    reply.setCookie(CART_COOKIE, id, {
      path: '/',
      httpOnly: true,
      sameSite: 'lax',
      secure: config.cookieSecure,
      maxAge: 30 * 24 * 60 * 60,
    });

  const html = (reply: FastifyReply, body: string) =>
    reply
      .header('Cache-Control', 'no-store')
      .header('Content-Security-Policy', SHOP_CSP)
      .type('text/html; charset=utf-8')
      .send(body);

  // Изменяющие запросы витрины — только JSON: обычная HTML-форма с чужого сайта сюда не отправится.
  app.addHook('preHandler', async (request, reply) => {
    if (request.method === 'GET' || !request.url.startsWith('/shop/api/')) return;
    if (!String(request.headers['content-type'] ?? '').startsWith('application/json')) {
      return reply.code(415).send({ error: 'unsupported_media_type', message: 'Ожидается JSON' });
    }
  });

  // --- Страницы ---

  app.get('/shop', async (request, reply) => {
    const [sections, products, cart, demo] = await Promise.all([
      shop.listSections(),
      shop.listProducts(),
      shop.getCart(cartIdOf(request)),
      demoInfo(config, clock),
    ]);
    return html(reply, shopPage({ sections, products, cart, config, demo }));
  });

  app.get<{ Params: { publicId: string } }>('/shop/order/:publicId', async (request, reply) => {
    const order = UUID_RE.test(request.params.publicId) ? await shop.getOrderByPublicId(request.params.publicId) : null;
    if (!order) return reply.redirect('/shop', 303);
    return html(reply, orderPage({ order, config, demo: await demoInfo(config, clock) }));
  });

  // --- API витрины ---

  app.get('/shop/api/cart', async (request) => shop.getCart(cartIdOf(request)));

  app.put<{ Params: { productId: number }; Body: { qty: number } }>(
    '/shop/api/cart/items/:productId',
    {
      schema: {
        params: { type: 'object', properties: { productId: { type: 'integer', minimum: 1 } } },
        body: {
          type: 'object',
          required: ['qty'],
          additionalProperties: false,
          properties: { qty: { type: 'integer', minimum: 0, maximum: 99 } },
        },
      },
    },
    async (request, reply) => {
      const result = await shop.setQty(cartIdOf(request), request.params.productId, request.body.qty);
      if (!result) return reply.code(404).send({ error: 'not_found', message: 'Набор не найден' });
      setCartCookie(reply, result.cartId);
      return result.cart;
    },
  );

  app.post<{ Body: CheckoutBody }>(
    '/shop/api/orders',
    {
      config: { rateLimit: { max: 30, timeWindow: '10 minutes' } },
      schema: {
        body: {
          type: 'object',
          required: ['lastName', 'firstName', 'phone', 'address', 'date', 'hour'],
          additionalProperties: false,
          properties: {
            lastName: { type: 'string', maxLength: 60 },
            firstName: { type: 'string', maxLength: 60 },
            phone: { type: 'string', maxLength: 30 },
            email: { type: 'string', maxLength: 120 },
            address: { type: 'string', maxLength: 300 },
            flat: { type: 'string', maxLength: 20 },
            entrance: { type: 'string', maxLength: 20 },
            comment: { type: 'string', maxLength: 1000 },
            date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
            hour: { type: 'integer', minimum: 0, maximum: 23 },
          },
        },
      },
    },
    async (request, reply) => {
      const b = request.body;
      const errors: Record<string, string> = {};
      const lastName = b.lastName.trim();
      const firstName = b.firstName.trim();
      const address = b.address.trim();
      const email = b.email?.trim() || null;
      const phone = normalizePhone(b.phone);
      if (lastName.length < 2) errors.lastName = 'Укажите фамилию';
      if (firstName.length < 2) errors.firstName = 'Укажите имя';
      if (!phone) errors.phone = 'Проверьте номер телефона';
      if (email && !EMAIL_RE.test(email)) errors.email = 'Проверьте email';
      if (address.length < 5) errors.address = 'Укажите адрес доставки';
      if (Object.keys(errors).length > 0) {
        return reply.code(422).send({ error: 'validation_error', message: 'Проверьте выделенные поля', errors });
      }

      const fullAddress = [
        address,
        b.flat?.trim() ? `кв./офис ${b.flat.trim()}` : '',
        b.entrance?.trim() ? `подъезд ${b.entrance.trim()}` : '',
      ]
        .filter(Boolean)
        .join(', ');

      const result = await shop.placeOrder(cartIdOf(request), {
        customerName: `${lastName} ${firstName}`,
        phone: phone!,
        email,
        address: fullAddress,
        comment: b.comment?.trim() || null,
        date: b.date,
        hour: b.hour,
      });
      switch (result.kind) {
        case 'created':
          request.log.info(
            { orderId: result.order.id, date: result.order.deliveryDate, hour: result.order.deliveryHour },
            'order created',
          );
          return reply.code(201).send({ orderId: result.order.id, url: `/shop/order/${result.order.publicId}` });
        case 'empty_cart':
          return reply.code(409).send({ error: 'empty_cart', message: 'Для оформления заказа нужно выбрать минимум 1 набор' });
        case 'slot_unavailable':
          return reply.code(409).send({ error: 'slot_unavailable', message: result.message });
      }
    },
  );
}
