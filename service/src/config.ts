import type { ScheduleRules } from './domain/schedule.ts';

export interface AppConfig {
  host: string;
  port: number;
  databaseUrl: string;
  /** Публичный адрес сервиса (для примеров подключения виджета). */
  publicUrl: string;
  /** 32 байта для шифрования cookie-сессии менеджера. */
  sessionKey: Buffer;
  cookieSecure: boolean;
  trustProxy: boolean;
  /** Ключи для запросов сервер-сервер (Битрикс → сервис). */
  apiKeys: string[];
  /** Сайты, которым разрешено читать слоты из браузера. */
  corsOrigins: string[];
  /** Демо-стенд: витрина, баннер «демо», «демо-часы» у менеджера. */
  demoMode: boolean;
  /** Сборка и доставка заказа, копейки. */
  deliveryPriceKop: number;
  /** С какой суммы сборка и доставка бесплатны, копейки. */
  freeDeliveryFromKop: number;
  /** Телефон магазина — показываем, когда свободного времени нет. */
  shopPhone: string;
  rules: ScheduleRules;
}

type Env = Record<string, string | undefined>;

function int(env: Env, name: string, fallback: number, min: number, max: number): number {
  const raw = env[name];
  if (raw === undefined || raw === '') return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${name} должен быть целым числом от ${min} до ${max}, сейчас: "${raw}"`);
  }
  return value;
}

function list(env: Env, name: string, fallback: string): string[] {
  return (env[name] ?? fallback)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}

function intList(env: Env, name: string, fallback: string, min: number, max: number): number[] {
  return list(env, name, fallback).map((raw) => {
    const value = Number(raw);
    if (!Number.isInteger(value) || value < min || value > max) {
      throw new Error(`${name}: "${raw}" — ожидается целое от ${min} до ${max}`);
    }
    return value;
  });
}

export function loadConfig(env: Env = process.env): AppConfig {
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) throw new Error('DATABASE_URL не задан (см. .env.example)');

  const secret = env.SESSION_SECRET ?? '';
  if (!/^[0-9a-f]{64}$/i.test(secret)) {
    throw new Error('SESSION_SECRET должен быть 64 hex-символами. Сгенерировать: openssl rand -hex 32');
  }

  const timezone = env.DELIVERY_TIMEZONE ?? 'Asia/Yekaterinburg';
  try {
    new Intl.DateTimeFormat('ru-RU', { timeZone: timezone });
  } catch {
    throw new Error(`DELIVERY_TIMEZONE: неизвестный часовой пояс "${timezone}"`);
  }

  const firstHour = int(env, 'SLOT_FIRST_HOUR', 10, 0, 23);
  const lastHour = int(env, 'SLOT_LAST_HOUR', 17, firstHour + 1, 24);
  const defaultOpenHours = intList(env, 'DEFAULT_OPEN_HOURS', '10', firstHour, lastHour - 1);

  const port = int(env, 'PORT', 8080, 1, 65535);
  return {
    host: env.HOST ?? '127.0.0.1',
    port,
    databaseUrl,
    publicUrl: (env.PUBLIC_URL ?? `http://localhost:${port}`).replace(/\/$/, ''),
    sessionKey: Buffer.from(secret, 'hex'),
    cookieSecure: (env.COOKIE_SECURE ?? 'true') !== 'false',
    trustProxy: env.TRUST_PROXY === 'true',
    apiKeys: list(env, 'API_KEYS', ''),
    corsOrigins: list(env, 'CORS_ORIGINS', 'https://brav-o.ru,https://www.brav-o.ru'),
    demoMode: (env.DEMO_MODE ?? 'true') !== 'false',
    deliveryPriceKop: int(env, 'DELIVERY_PRICE_RUB', 500, 0, 100_000) * 100,
    freeDeliveryFromKop: int(env, 'FREE_DELIVERY_FROM_RUB', 10_000, 0, 10_000_000) * 100,
    shopPhone: env.SHOP_PHONE ?? '8 (800) 250-70-23',
    rules: {
      timezone,
      firstHour,
      lastHour,
      defaultOpenHours,
      horizonDays: int(env, 'HORIZON_DAYS', 2, 0, 14),
      bookingDays: int(env, 'BOOKING_DAYS', 365, 0, 3650),
      closedIsoWeekdays: intList(env, 'CLOSED_WEEKDAYS', '6,7', 1, 7),
      sameDayLeadMinutes: int(env, 'SAME_DAY_LEAD_MINUTES', 60, 0, 600),
      capacity: int(env, 'SLOT_CAPACITY', 3, 1, 1000),
    },
  };
}
