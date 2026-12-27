import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import cookie from '@fastify/cookie';
import cors from '@fastify/cors';
import formbody from '@fastify/formbody';
import helmet from '@fastify/helmet';
import rateLimit from '@fastify/rate-limit';
import secureSession from '@fastify/secure-session';
import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyError, type FastifyServerOptions } from 'fastify';
import type { AppConfig } from '../config.ts';
import type { Db } from '../db/pool.ts';
import type { DemoClock } from '../demo-clock.ts';
import type { ShopService } from '../shop-service.ts';
import type { SlotService } from '../slots-service.ts';
import { managerRoutes } from './manager.ts';
import { publicApi } from './public-api.ts';
import { shopRoutes } from './shop.ts';

const PUBLIC_DIR = fileURLToPath(new URL('../../public/', import.meta.url));
const NODE_MODULES = fileURLToPath(new URL('../../node_modules/', import.meta.url));

/** Те же библиотеки, что на brav-o.ru (jQuery 3, Alpine 3, maskedinput 1.4.1, toastr 2.1.4) — отдаём со своего домена. */
const VENDOR_FILES: Record<string, string> = {
  'jquery.min.js': 'jquery/dist/jquery.min.js',
  'jquery-ui.min.js': 'jquery-ui/dist/jquery-ui.min.js',
  'alpine.min.js': 'alpinejs/dist/cdn.min.js',
  'jquery.maskedinput.js': 'jquery.maskedinput/src/jquery.maskedinput.js',
  'toastr.min.js': 'toastr/build/toastr.min.js',
  'toastr.min.css': 'toastr/build/toastr.min.css',
  // Nunito Sans (OFL) — близкий по характеру свободный шрифт вместо коммерческого Museo Sans с сайта
  'nunito-sans-cyrillic.woff2': '@fontsource-variable/nunito-sans/files/nunito-sans-cyrillic-wght-normal.woff2',
  'nunito-sans-latin.woff2': '@fontsource-variable/nunito-sans/files/nunito-sans-latin-wght-normal.woff2',
};

export async function buildApp(deps: {
  config: AppConfig;
  db: Db;
  service: SlotService;
  shop: ShopService;
  clock: DemoClock;
  logger?: FastifyServerOptions['logger'];
}) {
  const { config, db, service, shop, clock } = deps;
  const app = Fastify({
    logger: deps.logger ?? true,
    trustProxy: config.trustProxy,
    ajv: { customOptions: { removeAdditional: false, allErrors: false } },
  });

  await app.register(helmet, {
    // Виджет и API встраиваются на brav-o.ru — ресурсы должны отдаваться на чужой origin.
    crossOriginResourcePolicy: { policy: 'cross-origin' },
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        fontSrc: ["'self'", 'https://brav-o.ru', 'data:'],
        imgSrc: ["'self'", 'https://brav-o.ru', 'data:'],
        styleSrc: ["'self'", 'https://brav-o.ru'],
        scriptSrc: ["'self'"],
        formAction: ["'self'"],
        frameAncestors: ["'none'"],
      },
    },
  });
  await app.register(rateLimit, { global: false });
  await app.register(formbody);
  await app.register(cookie);
  await app.register(secureSession, {
    key: config.sessionKey,
    cookieName: 'bravo_mgr',
    expiry: 12 * 60 * 60,
    cookie: { path: '/manager', httpOnly: true, sameSite: 'strict', secure: config.cookieSecure, maxAge: 12 * 60 * 60 },
  });

  // Ошибки валидации — 422 с понятным текстом, остальное — 500 без подробностей наружу.
  app.setErrorHandler<FastifyError>((error, request, reply) => {
    if (error.validation) {
      return reply.code(422).send({ error: 'validation_error', message: error.message });
    }
    const status = error.statusCode && error.statusCode < 500 ? error.statusCode : 500;
    if (status >= 500) request.log.error(error);
    return reply.code(status).send({ error: status === 429 ? 'rate_limited' : 'error', message: status >= 500 ? 'Внутренняя ошибка' : error.message });
  });

  // Публичное API читают из браузера на сайте магазина — CORS только для его доменов.
  await app.register(async (scope) => {
    await scope.register(cors, { origin: config.corsOrigins, methods: ['GET'] });
    await scope.register(publicApi, { config, service });
  });

  await app.register(managerRoutes, { config, db, service, shop, clock });
  if (config.demoMode) await app.register(shopRoutes, { config, shop, slots: service, clock });

  await app.register(fastifyStatic, { root: join(PUBLIC_DIR, 'widget'), prefix: '/widget/', maxAge: '5m' });
  await app.register(fastifyStatic, { root: join(PUBLIC_DIR, 'shared'), prefix: '/shared/', decorateReply: false, maxAge: '5m' });
  await app.register(fastifyStatic, { root: join(PUBLIC_DIR, 'manager'), prefix: '/manager/assets/', decorateReply: false, maxAge: '5m' });
  await app.register(fastifyStatic, { root: join(PUBLIC_DIR, 'shop'), prefix: '/shop/static/', decorateReply: false, maxAge: '5m' });

  app.get<{ Params: { file: string } }>('/vendor/:file', async (request, reply) => {
    const path = VENDOR_FILES[request.params.file];
    if (!path) return reply.code(404).send({ error: 'not_found' });
    return reply.header('Cache-Control', 'public, max-age=604800').sendFile(path, NODE_MODULES);
  });

  app.get('/health', async (_request, reply) => {
    try {
      await db.query('SELECT 1');
      return { ok: true };
    } catch {
      return reply.code(503).send({ ok: false });
    }
  });

  app.get('/', async (_request, reply) => reply.redirect(config.demoMode ? '/shop' : '/manager', 302));

  return app;
}
