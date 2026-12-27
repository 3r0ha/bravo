import { createHash, timingSafeEqual } from 'node:crypto';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type { AppConfig } from '../config.ts';
import type { SlotService } from '../slots-service.ts';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const digest = (s: string) => createHash('sha256').update(s).digest();

/** Проверка ключа сервер-сервер (Битрикс → сервис) без утечки по времени сравнения. */
function makeApiKeyGuard(apiKeys: string[]) {
  const keys = apiKeys.map(digest);
  return async (request: FastifyRequest, reply: FastifyReply) => {
    const header = request.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    const given = digest(token);
    const ok = token !== '' && keys.some((k) => timingSafeEqual(k, given));
    if (!ok) {
      return reply.code(401).send({ error: 'unauthorized', message: 'Нужен заголовок Authorization: Bearer <API_KEY>' });
    }
  };
}

export async function publicApi(app: FastifyInstance, opts: { config: AppConfig; service: SlotService }) {
  const { service, config } = opts;
  const requireApiKey = makeApiKeyGuard(config.apiKeys);

  // Без параметров — быстрый выбор (сегодня, завтра, послезавтра); с ?date= — любая дата из календаря.
  app.get<{ Querystring: { date?: string } }>(
    '/api/v1/slots',
    {
      config: { rateLimit: { max: 120, timeWindow: '1 minute' } },
      schema: {
        querystring: { type: 'object', properties: { date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' } } },
      },
    },
    async (request, reply) => {
      const { today, maxDate } = await service.bookingWindow();
      let days;
      if (request.query.date) {
        const day = await service.getPublicDay(request.query.date);
        if (!day) return reply.code(404).send({ error: 'out_of_range', message: 'На эту дату заказы не принимаются' });
        days = [day];
      } else {
        days = await service.getPublicDays();
      }
      // Короткий кэш: снимает нагрузку при всплесках, менеджерские изменения видны через ≤10 с.
      reply.header('Cache-Control', 'public, max-age=10');
      return { timezone: config.rules.timezone, generatedAt: new Date().toISOString(), minDate: today, maxDate, days };
    },
  );

  // Календарь покупателя: сколько свободного времени в каждый день (не больше 62 дней за запрос).
  app.get<{ Querystring: { from: string; to: string } }>(
    '/api/v1/calendar',
    {
      config: { rateLimit: { max: 120, timeWindow: '1 minute' } },
      schema: {
        querystring: {
          type: 'object',
          required: ['from', 'to'],
          properties: {
            from: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
            to: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
          },
        },
      },
    },
    async (request, reply) => {
      reply.header('Cache-Control', 'public, max-age=10');
      return { days: await service.getPublicCalendar(request.query.from, request.query.to) };
    },
  );

  app.post<{ Body: { date: string; hour: number; externalOrderId: string; comment?: string | null } }>(
    '/api/v1/reservations',
    {
      preHandler: requireApiKey,
      schema: {
        body: {
          type: 'object',
          required: ['date', 'hour', 'externalOrderId'],
          additionalProperties: false,
          properties: {
            date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
            hour: { type: 'integer', minimum: 0, maximum: 23 },
            externalOrderId: { type: 'string', minLength: 1, maxLength: 100 },
            comment: { type: ['string', 'null'], maxLength: 1000 },
          },
        },
      },
    },
    async (request, reply) => {
      const result = await service.reserve(request.body);
      switch (result.kind) {
        case 'created':
          return reply.code(201).send(result.reservation);
        case 'existing':
          return reply.code(200).send(result.reservation);
        case 'unavailable':
          return reply.code(409).send({ error: 'slot_unavailable', message: result.reason });
        case 'order_has_other_slot':
          return reply.code(409).send({
            error: 'order_has_other_reservation',
            message: 'У заказа уже есть бронь на другое время — сначала отмените её',
            reservation: result.reservation,
          });
      }
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/v1/reservations/:id/cancel',
    { preHandler: requireApiKey },
    async (request, reply) => {
      const { id } = request.params;
      const reservation = UUID_RE.test(id) ? await service.cancel(id) : null;
      if (!reservation) return reply.code(404).send({ error: 'not_found', message: 'Бронь не найдена' });
      return reservation;
    },
  );
}
