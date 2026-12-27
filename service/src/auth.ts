import { randomBytes, scrypt, timingSafeEqual, type ScryptOptions } from 'node:crypto';
import type { Db } from './db/pool.ts';

const SCRYPT = { N: 2 ** 15, r: 8, p: 1, keyLen: 64, maxmem: 64 * 1024 * 1024 };

function scryptAsync(password: string, salt: Buffer, keyLen: number, options: ScryptOptions): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    scrypt(password, salt, keyLen, options, (err, key) => (err ? reject(err) : resolve(key)));
  });
}

/** Формат: scrypt$N$r$p$<salt base64>$<hash base64> */
export async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const { N, r, p, keyLen, maxmem } = SCRYPT;
  const hash = await scryptAsync(password, salt, keyLen, { N, r, p, maxmem });
  return ['scrypt', N, r, p, salt.toString('base64'), hash.toString('base64')].join('$');
}

export async function verifyPassword(password: string, stored: string): Promise<boolean> {
  const [algo, n, r, p, saltB64, hashB64] = stored.split('$');
  if (algo !== 'scrypt' || !saltB64 || !hashB64) return false;
  const expected = Buffer.from(hashB64, 'base64');
  const actual = await scryptAsync(password, Buffer.from(saltB64, 'base64'), expected.length, {
    N: Number(n),
    r: Number(r),
    p: Number(p),
    maxmem: SCRYPT.maxmem,
  });
  return timingSafeEqual(actual, expected);
}

// Хэш-пустышка: при неизвестном логине всё равно считаем scrypt, чтобы время ответа
// не выдавало, существует ли такой менеджер.
const DUMMY_HASH = hashPassword(randomBytes(16).toString('hex'));

export interface Manager {
  id: number;
  login: string;
  name: string;
}

export async function authenticate(db: Db, login: string, password: string): Promise<Manager | null> {
  const { rows } = await db.query<Manager & { password_hash: string }>(
    'SELECT id::int AS id, login, name, password_hash FROM managers WHERE login = $1 AND is_active',
    [login.trim().toLowerCase()],
  );
  const row = rows[0];
  const ok = await verifyPassword(password, row?.password_hash ?? (await DUMMY_HASH));
  return row && ok ? { id: row.id, login: row.login, name: row.name } : null;
}

export async function findActiveManager(db: Db, id: number): Promise<Manager | null> {
  const { rows } = await db.query<Manager>(
    'SELECT id::int AS id, login, name FROM managers WHERE id = $1 AND is_active',
    [id],
  );
  return rows[0] ?? null;
}

export async function upsertManager(db: Db, input: { login: string; name: string; password: string }): Promise<Manager> {
  const { rows } = await db.query<Manager>(
    `INSERT INTO managers (login, name, password_hash) VALUES ($1, $2, $3)
     ON CONFLICT (login) DO UPDATE SET name = EXCLUDED.name, password_hash = EXCLUDED.password_hash, is_active = true
     RETURNING id::int AS id, login, name`,
    [input.login.trim().toLowerCase(), input.name.trim(), await hashPassword(input.password)],
  );
  return rows[0]!;
}
