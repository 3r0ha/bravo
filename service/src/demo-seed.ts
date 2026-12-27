import { withTransaction, type Db } from './db/pool.ts';
import { DEMO_PRODUCTS, DEMO_SECTIONS } from './demo-catalog.ts';

/** Заполняет демо-каталог. Идемпотентно: повторный запуск обновляет те же записи по slug. */
export async function seedDemoCatalog(db: Db): Promise<void> {
  await withTransaction(db, async (client) => {
    await client.query(
      `INSERT INTO product_sections (slug, name, sort)
       SELECT x.slug, x.name, x.sort FROM jsonb_to_recordset($1::jsonb) AS x(slug text, name text, sort int)
       ON CONFLICT (slug) DO UPDATE SET name = EXCLUDED.name, sort = EXCLUDED.sort`,
      [JSON.stringify(DEMO_SECTIONS)],
    );
    await client.query(
      `INSERT INTO products (slug, section_id, name, article, size, price_kop, image_url, sort)
       SELECT x.slug, s.id, x.name, x.article, x.size, x."priceRub" * 100, x.image, x.sort
         FROM jsonb_to_recordset($1::jsonb)
           AS x(slug text, section text, name text, article text, size text, "priceRub" int, image text, sort int)
         JOIN product_sections s ON s.slug = x.section
       ON CONFLICT (slug) DO UPDATE SET section_id = EXCLUDED.section_id, name = EXCLUDED.name,
         article = EXCLUDED.article, size = EXCLUDED.size, price_kop = EXCLUDED.price_kop,
         image_url = EXCLUDED.image_url, sort = EXCLUDED.sort, is_active = true`,
      [JSON.stringify(DEMO_PRODUCTS)],
    );
  });
}
