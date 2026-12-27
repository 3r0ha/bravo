import { migrate } from '../db/migrate.ts';
import { createPool } from '../db/pool.ts';

const url = process.env.DATABASE_URL;
if (!url) throw new Error('DATABASE_URL не задан');
const db = createPool(url);
const applied = await migrate(db, console.log);
console.log(applied.length ? `Готово: ${applied.length} миграц.` : 'Схема актуальна');
await db.end();
