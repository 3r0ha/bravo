import { loadConfig } from './config.ts';
import { migrate } from './db/migrate.ts';
import { createPool } from './db/pool.ts';
import { buildApp } from './http/app.ts';
import { createDemoClock } from './demo-clock.ts';
import { seedDemoCatalog } from './demo-seed.ts';
import { createShopService } from './shop-service.ts';
import { createSlotService } from './slots-service.ts';

const config = loadConfig();
const db = createPool(config.databaseUrl);
const clock = createDemoClock({ db, enabled: config.demoMode, timezone: config.rules.timezone });
const service = createSlotService({ db, rules: config.rules, now: clock.now });
const shop = createShopService({
  db,
  slots: service,
  pricing: { deliveryPriceKop: config.deliveryPriceKop, freeDeliveryFromKop: config.freeDeliveryFromKop },
});
const app = await buildApp({ config, db, service, shop, clock });

if (process.env.MIGRATE_ON_START !== 'false') {
  await migrate(db, (msg) => app.log.info(msg));
}
if (config.demoMode) {
  await seedDemoCatalog(db);
  app.log.info('DEMO_MODE: витрина /shop, демо-каталог загружен');
}
if (config.apiKeys.length === 0) {
  app.log.warn('API_KEYS пуст: бронирование со стороны сайта (POST /api/v1/reservations) работать не будет');
}

const shutdown = async (signal: string) => {
  app.log.info({ signal }, 'shutting down');
  await app.close();
  await db.end();
  process.exit(0);
};
process.once('SIGTERM', () => void shutdown('SIGTERM'));
process.once('SIGINT', () => void shutdown('SIGINT'));

await app.listen({ host: config.host, port: config.port });
