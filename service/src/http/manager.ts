import { randomBytes, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { authenticate, findActiveManager, type Manager } from '../auth.ts';
import type { AppConfig } from '../config.ts';
import type { Db } from '../db/pool.ts';
import { addDays, dateLabel, dayName, isLocalDate, localNow, weekdayShort, type DayPlan } from '../domain/schedule.ts';
import type { DemoClock } from '../demo-clock.ts';
import type { ShopService } from '../shop-service.ts';
import type { SlotService } from '../slots-service.ts';
import { demoInfo } from './demo-info.ts';
import { humanMoment } from './layout.ts';
import { loginPage, managerPage } from './views.ts';

declare module '@fastify/secure-session' {
  interface SessionData {
    managerId: number;
    csrf: string;
    issuedAt: number;
  }
}

declare module 'fastify' {
  interface FastifyRequest {
    manager?: Manager;
  }
}

const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

const sameToken = (a: string, b: string) => {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
};

export async function managerRoutes(
  app: FastifyInstance,
  opts: { config: AppConfig; db: Db; service: SlotService; shop: ShopService; clock: DemoClock },
) {
  const { config, db, service, shop, clock } = opts;

  async function currentManager(request: FastifyRequest): Promise<Manager | null> {
    const id = request.session.get('managerId');
    const issuedAt = request.session.get('issuedAt');
    if (!id || !issuedAt || Date.now() - issuedAt > SESSION_TTL_MS) return null;
    // Проверяем в БД на каждый запрос: отключённый менеджер сразу теряет доступ.
    return findActiveManager(db, id);
  }

  const requirePage = async (request: FastifyRequest, reply: FastifyReply) => {
    const manager = await currentManager(request);
    if (!manager) return reply.redirect('/manager/login', 303);
    request.manager = manager;
  };

  const requireApi = async (request: FastifyRequest, reply: FastifyReply) => {
    const manager = await currentManager(request);
    if (!manager) return reply.code(401).send({ error: 'unauthorized', message: 'Войдите заново' });
    if (request.method !== 'GET') {
      const sent = String(request.headers['x-csrf-token'] ?? '');
      const expected = request.session.get('csrf') ?? '';
      if (!expected || !sameToken(sent, expected)) {
        return reply.code(403).send({ error: 'csrf', message: 'Обновите страницу и попробуйте ещё раз' });
      }
    }
    request.manager = manager;
  };

  const sendHtml = (reply: FastifyReply, html: string, code = 200) =>
    reply.code(code).header('Cache-Control', 'no-store').type('text/html; charset=utf-8').send(html);

  // --- Вход / выход ---

  app.get('/manager/login', async (request, reply) => {
    if (await currentManager(request)) return reply.redirect('/manager', 303);
    return sendHtml(reply, loginPage({ demo: await demoInfo(config, clock) }));
  });

  app.post<{ Body: { login?: string; password?: string } }>(
    '/manager/login',
    { config: { rateLimit: { max: 10, timeWindow: '15 minutes' } } },
    async (request, reply) => {
      const login = String(request.body?.login ?? '').slice(0, 100);
      const password = String(request.body?.password ?? '').slice(0, 200);
      const manager = login && password ? await authenticate(db, login, password) : null;
      if (!manager) {
        request.log.warn({ login }, 'manager login failed');
        return sendHtml(reply, loginPage({ login, error: 'Неверный логин или пароль', demo: await demoInfo(config, clock) }), 401);
      }
      request.session.regenerate();
      request.session.set('managerId', manager.id);
      request.session.set('csrf', randomBytes(24).toString('base64url'));
      request.session.set('issuedAt', Date.now());
      request.log.info({ managerId: manager.id }, 'manager logged in');
      return reply.redirect('/manager', 303);
    },
  );

  app.post<{ Body: { csrf?: string } }>('/manager/logout', async (request, reply) => {
    const expected = request.session.get('csrf') ?? '';
    if (expected && sameToken(String(request.body?.csrf ?? ''), expected)) request.session.delete();
    return reply.redirect('/manager/login', 303);
  });

  // --- Страница менеджера ---

  app.get('/manager', { preHandler: requirePage }, async (request, reply) =>
    sendHtml(
      reply,
      managerPage({
        manager: request.manager!,
        csrf: request.session.get('csrf')!,
        config,
        demo: await demoInfo(config, clock),
      }),
    ),
  );

  // --- API страницы менеджера ---

  /** Подписи дня для интерфейса + с какой даты его увидят покупатели. */
  const decorate = (day: DayPlan) => ({
    ...day,
    label: day.offset >= 0 && day.offset <= 2 ? dayName(day.offset) : null,
    weekday: weekdayShort(day.date),
    dateLabel: dateLabel(day.date),
    visibleToCustomersFrom: day.offset > config.rules.bookingDays ? addDays(day.date, -config.rules.bookingDays) : null,
  });

  /** Единый ответ для страницы менеджера: план на 3 дня, брони и текущее время в часовом поясе доставки. */
  async function planPayload(plan: DayPlan[]) {
    const dates = plan.map((d) => d.date);
    const [reservations, orders, clockState, capacity] = await Promise.all([
      service.listReservations(dates),
      config.demoMode ? shop.listUpcomingOrders(dates[0]!) : Promise.resolve([]),
      clock.state(),
      service.getCapacity(),
    ]);
    const now = localNow(clockState.now, config.rules.timezone);
    const hh = String(Math.floor(now.minutes / 60)).padStart(2, '0');
    const mm = String(now.minutes % 60).padStart(2, '0');
    return {
      timezone: config.rules.timezone,
      localTime: `${hh}:${mm}`,
      localDate: now.date,
      demoClock: {
        enabled: clockState.enabled,
        shifted: clockState.shifted,
        scenario: clockState.shifted ? clockState.scenario : null,
        moment: humanMoment(clockState.now, config.rules.timezone),
      },
      sameDayLeadMinutes: config.rules.sameDayLeadMinutes,
      capacity,
      days: plan.map(decorate),
      reservations,
      orders,
    };
  }

  app.get('/manager/api/plan', { preHandler: requireApi }, async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
    return planPayload(await service.getPlan());
  });

  app.put<{ Body: { date: string; hours: number[]; isOpen: boolean } }>(
    '/manager/api/slots',
    {
      preHandler: requireApi,
      schema: {
        body: {
          type: 'object',
          required: ['date', 'hours', 'isOpen'],
          additionalProperties: false,
          properties: {
            date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
            hours: { type: 'array', minItems: 1, maxItems: 24, items: { type: 'integer', minimum: 0, maximum: 23 } },
            isOpen: { type: 'boolean' },
          },
        },
      },
    },
    async (request, reply) => {
      const result = await service.setSlots({ managerId: request.manager!.id, ...request.body });
      if (!result.ok) return reply.code(409).send({ error: result.error, message: result.message });
      request.log.info(
        { managerId: request.manager!.id, date: request.body.date, hours: request.body.hours, isOpen: request.body.isOpen },
        'slots changed',
      );
      return planPayload(result.plan);
    },
  );

  // --- Демо-часы (только в демо-режиме): показать работу правил в любой день и час ---

  app.put<{ Body: { localDateTime: string | null; scenario?: string } }>(
    '/manager/api/demo-clock',
    {
      preHandler: requireApi,
      schema: {
        body: {
          type: 'object',
          required: ['localDateTime'],
          additionalProperties: false,
          properties: {
            localDateTime: { type: ['string', 'null'], pattern: '^\\d{4}-\\d{2}-\\d{2}T\\d{2}:\\d{2}$' },
            scenario: { type: 'string', maxLength: 40 },
          },
        },
      },
    },
    async (request, reply) => {
      if (!clock.enabled) return reply.code(404).send({ error: 'not_found', message: 'Режим показа выключен' });
      if (request.body.localDateTime) await clock.set(request.body.localDateTime, request.body.scenario ?? 'custom');
      else await clock.reset();
      request.log.info({ managerId: request.manager!.id, localDateTime: request.body.localDateTime }, 'demo clock changed');
      return planPayload(await service.getPlan());
    },
  );

  // --- Сколько заказов курьер успевает за час ---

  app.put<{ Body: { capacity: number } }>(
    '/manager/api/capacity',
    {
      preHandler: requireApi,
      schema: {
        body: {
          type: 'object',
          required: ['capacity'],
          additionalProperties: false,
          properties: { capacity: { type: 'integer', minimum: 1, maximum: 20 } },
        },
      },
    },
    async (request) => {
      await service.setCapacity(request.body.capacity);
      request.log.info({ managerId: request.manager!.id, capacity: request.body.capacity }, 'capacity changed');
      return planPayload(await service.getPlan());
    },
  );

  // --- Расписание на любые дни: лента дней и часы выбранного дня ---

  app.get<{ Querystring: { from?: string; days?: number } }>(
    '/manager/api/schedule',
    {
      preHandler: requireApi,
      schema: {
        querystring: {
          type: 'object',
          properties: {
            from: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
            days: { type: 'integer', minimum: 1, maximum: 62, default: 14 },
          },
        },
      },
    },
    async (request, reply) => {
      const today = localNow(await clock.now(), config.rules.timezone).date;
      const from = request.query.from && isLocalDate(request.query.from) ? request.query.from : today;
      const plan = await service.getSchedule(from, request.query.days ?? 14);
      const orders = config.demoMode ? await shop.listOrdersForDates(plan.map((d) => d.date)) : [];
      reply.header('Cache-Control', 'no-store');
      return { today, from, capacity: await service.getCapacity(), days: plan.map(decorate), orders };
    },
  );

  app.delete<{ Params: { date: string } }>(
    '/manager/api/slots/:date',
    { preHandler: requireApi },
    async (request, reply) => {
      const result = await service.resetDay({ managerId: request.manager!.id, date: request.params.date });
      if (!result.ok) return reply.code(409).send({ error: result.error, message: result.message });
      request.log.info({ managerId: request.manager!.id, date: request.params.date }, 'day reset to default');
      return planPayload(result.plan);
    },
  );
}
