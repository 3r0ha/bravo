// Создать менеджера или сменить ему пароль:
//   pnpm manager:create <логин> "<Имя Фамилия>"
// Пароль спрашивается в терминале (или передаётся в MANAGER_PASSWORD для автоматизации).
import { createInterface } from 'node:readline/promises';
import { upsertManager } from '../auth.ts';
import { createPool } from '../db/pool.ts';

const [login, name] = process.argv.slice(2);
if (!login || !name) {
  console.error('Использование: pnpm manager:create <логин> "<Имя>"');
  process.exit(1);
}
const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL не задан');

let password = process.env.MANAGER_PASSWORD ?? '';
if (!password) {
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  password = await rl.question('Пароль (мин. 10 символов): ');
  rl.close();
}
if (password.length < 10) {
  console.error('Пароль слишком короткий — нужно не меньше 10 символов');
  process.exit(1);
}

const db = createPool(url);
const manager = await upsertManager(db, { login, name, password });
console.log(`Менеджер сохранён: ${manager.login} (${manager.name}), id=${manager.id}`);
await db.end();
