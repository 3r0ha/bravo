-- Менеджеры, которые управляют слотами.
CREATE TABLE managers (
  id            bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  login         text        NOT NULL UNIQUE,
  name          text        NOT NULL,
  password_hash text        NOT NULL,
  is_active     boolean     NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- Решения менеджера по слотам конкретной даты. Нет строки — действует правило по умолчанию.
CREATE TABLE slot_overrides (
  slot_date  date        NOT NULL,
  slot_hour  smallint    NOT NULL CHECK (slot_hour BETWEEN 0 AND 23),
  is_open    boolean     NOT NULL,
  updated_by bigint      REFERENCES managers (id),
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (slot_date, slot_hour)
);

-- Журнал: кто и когда открыл/закрыл слот.
CREATE TABLE slot_audit (
  id         bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  slot_date  date        NOT NULL,
  slot_hour  smallint    NOT NULL,
  is_open    boolean     NOT NULL,
  manager_id bigint      REFERENCES managers (id),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX slot_audit_date_idx ON slot_audit (slot_date);

-- Брони слотов заказами сайта.
CREATE TABLE reservations (
  id                uuid        PRIMARY KEY DEFAULT gen_random_uuid(),
  slot_date         date        NOT NULL,
  slot_hour         smallint    NOT NULL CHECK (slot_hour BETWEEN 0 AND 23),
  external_order_id text        NOT NULL CHECK (length(external_order_id) BETWEEN 1 AND 100),
  comment           text,
  status            text        NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'cancelled')),
  created_at        timestamptz NOT NULL DEFAULT now(),
  cancelled_at      timestamptz
);
-- У заказа не больше одной активной брони.
CREATE UNIQUE INDEX reservations_active_order_uq ON reservations (external_order_id) WHERE status = 'active';
CREATE INDEX reservations_active_slot_idx ON reservations (slot_date, slot_hour) WHERE status = 'active';
