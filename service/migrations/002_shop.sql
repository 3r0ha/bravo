-- Демо-витрина «Надув шаров»: наборы, корзина, заказы.
-- Как на brav-o.ru: набор продаётся уже надутым (цена включает гелий и надув),
-- к каждому набору автоматически добавляются грузик и пакет для транспортировки.
-- Цены — в копейках (integer), чтобы не терять точность на округлениях.

CREATE TABLE product_sections (
  id   bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  slug text    NOT NULL UNIQUE,
  name text    NOT NULL,
  sort integer NOT NULL DEFAULT 0
);

CREATE TABLE products (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  slug       text    NOT NULL UNIQUE,
  section_id bigint  REFERENCES product_sections (id),
  name       text    NOT NULL,
  article    text,
  size       text,
  price_kop  integer NOT NULL CHECK (price_kop >= 0),
  image_url  text,
  sort       integer NOT NULL DEFAULT 0,
  is_active  boolean NOT NULL DEFAULT true
);
CREATE INDEX products_section_idx ON products (section_id) WHERE is_active;

-- Корзина гостя: id лежит в cookie (аналог FUSER_ID / cookie inflate_cart на сайте).
CREATE TABLE carts (
  id         uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE cart_items (
  cart_id    uuid        NOT NULL REFERENCES carts (id) ON DELETE CASCADE,
  product_id bigint      NOT NULL REFERENCES products (id),
  qty        integer     NOT NULL CHECK (qty BETWEEN 1 AND 99),
  added_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (cart_id, product_id)
);

CREATE SEQUENCE order_number_seq START WITH 1001;

CREATE TABLE orders (
  id                    bigint      PRIMARY KEY DEFAULT nextval('order_number_seq'),
  -- Непредсказуемый id для страницы «Спасибо за заказ»: номер заказа перебирается, uuid — нет.
  public_id             uuid        NOT NULL UNIQUE DEFAULT gen_random_uuid(),
  status                text        NOT NULL DEFAULT 'new'
                                    CHECK (status IN ('new', 'confirmed', 'delivered', 'cancelled')),
  customer_name         text        NOT NULL,
  phone                 text        NOT NULL,
  email                 text,
  address               text        NOT NULL,
  comment               text,
  delivery_date         date        NOT NULL,
  delivery_hour         smallint    NOT NULL,
  reservation_id        uuid        REFERENCES reservations (id),
  items_total_kop       integer     NOT NULL,
  accessories_total_kop integer     NOT NULL,
  delivery_price_kop    integer     NOT NULL,
  total_kop             integer     NOT NULL,
  created_at            timestamptz NOT NULL DEFAULT now()
);
ALTER SEQUENCE order_number_seq OWNED BY orders.id;
CREATE INDEX orders_delivery_idx ON orders (delivery_date, delivery_hour);

CREATE TABLE order_items (
  order_id   bigint  NOT NULL REFERENCES orders (id) ON DELETE CASCADE,
  -- Наборы ссылаются на products; аксессуары (грузик, пакет) — product_id NULL
  product_id bigint  REFERENCES products (id),
  kind       text    NOT NULL CHECK (kind IN ('set', 'accessory')),
  name       text    NOT NULL,
  article    text,
  price_kop  integer NOT NULL,
  qty        integer NOT NULL,
  line_no    integer NOT NULL,
  PRIMARY KEY (order_id, line_no)
);

-- Настройки приложения (в т.ч. «демо-часы» для презентации).
CREATE TABLE app_settings (
  key        text        PRIMARY KEY,
  value      jsonb       NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now()
);
