-- 府城派車 初始資料表

CREATE TABLE users (
  id            BIGSERIAL PRIMARY KEY,
  role          TEXT NOT NULL CHECK (role IN ('passenger', 'driver', 'admin')),
  phone         TEXT UNIQUE,
  username      TEXT UNIQUE,
  password_hash TEXT,
  name          TEXT NOT NULL DEFAULT '',
  disabled      BOOLEAN NOT NULL DEFAULT FALSE,
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE otp_codes (
  id         BIGSERIAL PRIMARY KEY,
  phone      TEXT NOT NULL,
  code_hash  TEXT NOT NULL,
  attempts   INT NOT NULL DEFAULT 0,
  used       BOOLEAN NOT NULL DEFAULT FALSE,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX otp_codes_phone_idx ON otp_codes (phone, created_at DESC);

-- 司機資料：證件、車輛、狀態、點數
CREATE TABLE drivers (
  user_id           BIGINT PRIMARY KEY REFERENCES users(id),
  plate             TEXT NOT NULL UNIQUE,
  car_model         TEXT NOT NULL DEFAULT '',
  car_color         TEXT NOT NULL DEFAULT '',
  license_no        TEXT NOT NULL DEFAULT '',   -- 職業駕照號碼
  permit_no         TEXT NOT NULL DEFAULT '',   -- 計程車駕駛人執業登記證號碼
  permit_expires_on DATE,
  insurance_expires_on DATE,                    -- 旅客責任保險到期日
  status            TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'suspended')),
  review_note       TEXT NOT NULL DEFAULT '',
  points            INT NOT NULL DEFAULT 0,
  rating_sum        INT NOT NULL DEFAULT 0,
  rating_count      INT NOT NULL DEFAULT 0,
  online            BOOLEAN NOT NULL DEFAULT FALSE,
  current_order_id  BIGINT,
  lat               DOUBLE PRECISION,
  lng               DOUBLE PRECISION,
  heading           DOUBLE PRECISION,
  location_at       TIMESTAMPTZ,
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX drivers_available_idx ON drivers (online, status) WHERE current_order_id IS NULL;

CREATE TABLE orders (
  id               BIGSERIAL PRIMARY KEY,
  passenger_id     BIGINT REFERENCES users(id),
  passenger_name   TEXT NOT NULL DEFAULT '',
  passenger_phone  TEXT NOT NULL DEFAULT '',
  driver_id        BIGINT REFERENCES users(id),
  created_by_admin BIGINT REFERENCES users(id),
  status           TEXT NOT NULL CHECK (status IN ('dispatching', 'accepted', 'arrived', 'on_trip', 'completed', 'cancelled', 'no_driver')),
  dispatch_mode    TEXT NOT NULL CHECK (dispatch_mode IN ('broadcast', 'nearest')),
  dispatch_deadline TIMESTAMPTZ NOT NULL,
  pickup_lat       DOUBLE PRECISION NOT NULL,
  pickup_lng       DOUBLE PRECISION NOT NULL,
  pickup_address   TEXT NOT NULL,
  dropoff_lat      DOUBLE PRECISION,
  dropoff_lng      DOUBLE PRECISION,
  dropoff_address  TEXT NOT NULL DEFAULT '',
  note             TEXT NOT NULL DEFAULT '',
  est_distance_m   INT,
  est_duration_s   INT,
  est_fare         INT,
  final_fare       INT,
  payment_method   TEXT NOT NULL DEFAULT 'cash' CHECK (payment_method IN ('cash', 'card', 'line_pay', 'jko')),
  commission_points INT,
  rating           SMALLINT CHECK (rating BETWEEN 1 AND 5),
  rating_comment   TEXT,
  cancel_reason    TEXT,
  cancelled_by     TEXT,
  created_at       TIMESTAMPTZ NOT NULL DEFAULT now(),
  accepted_at      TIMESTAMPTZ,
  arrived_at       TIMESTAMPTZ,
  started_at       TIMESTAMPTZ,
  completed_at     TIMESTAMPTZ,
  cancelled_at     TIMESTAMPTZ
);
CREATE INDEX orders_status_idx ON orders (status);
CREATE INDEX orders_created_idx ON orders (created_at DESC);
CREATE INDEX orders_passenger_idx ON orders (passenger_id, created_at DESC);
CREATE INDEX orders_driver_idx ON orders (driver_id, created_at DESC);

ALTER TABLE drivers ADD CONSTRAINT drivers_current_order_fk FOREIGN KEY (current_order_id) REFERENCES orders(id);

-- 每一筆推播給司機的派單
CREATE TABLE order_offers (
  order_id     BIGINT NOT NULL REFERENCES orders(id),
  driver_id    BIGINT NOT NULL REFERENCES users(id),
  distance_m   INT NOT NULL,
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  expires_at   TIMESTAMPTZ NOT NULL,
  response     TEXT CHECK (response IN ('accepted', 'declined', 'expired', 'closed')),
  responded_at TIMESTAMPTZ,
  PRIMARY KEY (order_id, driver_id)
);
CREATE INDEX order_offers_pending_idx ON order_offers (expires_at) WHERE response IS NULL;
CREATE INDEX order_offers_driver_idx ON order_offers (driver_id) WHERE response IS NULL;

-- 訂單事件紀錄（法規要求保存派遣資料）
CREATE TABLE order_events (
  id         BIGSERIAL PRIMARY KEY,
  order_id   BIGINT NOT NULL REFERENCES orders(id),
  type       TEXT NOT NULL,
  actor_id   BIGINT REFERENCES users(id),
  data       JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX order_events_order_idx ON order_events (order_id, id);

-- 司機點數帳本
CREATE TABLE point_ledger (
  id            BIGSERIAL PRIMARY KEY,
  driver_id     BIGINT NOT NULL REFERENCES users(id),
  delta         INT NOT NULL,
  balance_after INT NOT NULL,
  reason        TEXT NOT NULL CHECK (reason IN ('topup', 'commission', 'adjust', 'refund')),
  order_id      BIGINT REFERENCES orders(id),
  admin_id      BIGINT REFERENCES users(id),
  note          TEXT NOT NULL DEFAULT '',
  created_at    TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX point_ledger_driver_idx ON point_ledger (driver_id, id DESC);

-- 司機定位紀錄（數據派遣須記錄車號、時間、載客狀態、定位座標）
CREATE TABLE location_logs (
  id          BIGSERIAL PRIMARY KEY,
  driver_id   BIGINT NOT NULL REFERENCES users(id),
  order_id    BIGINT REFERENCES orders(id),
  occupied    BOOLEAN NOT NULL,
  lat         DOUBLE PRECISION NOT NULL,
  lng         DOUBLE PRECISION NOT NULL,
  recorded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX location_logs_driver_idx ON location_logs (driver_id, recorded_at DESC);
CREATE INDEX location_logs_order_idx ON location_logs (order_id) WHERE order_id IS NOT NULL;

-- 申訴案件（法規要求編號並記錄處理結果）
CREATE TABLE complaints (
  id          BIGSERIAL PRIMARY KEY,
  order_id    BIGINT REFERENCES orders(id),
  reporter_id BIGINT REFERENCES users(id),
  contact     TEXT NOT NULL DEFAULT '',
  content     TEXT NOT NULL,
  status      TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  resolution  TEXT NOT NULL DEFAULT '',
  handled_by  BIGINT REFERENCES users(id),
  created_at  TIMESTAMPTZ NOT NULL DEFAULT now(),
  closed_at   TIMESTAMPTZ
);

-- 常用地點（沒有 Google 地圖金鑰時，乘客可從這裡選）
CREATE TABLE places (
  id        SERIAL PRIMARY KEY,
  name      TEXT NOT NULL,
  address   TEXT NOT NULL DEFAULT '',
  lat       DOUBLE PRECISION NOT NULL,
  lng       DOUBLE PRECISION NOT NULL,
  sort      INT NOT NULL DEFAULT 0
);

-- 後台操作紀錄（點數調整、司機審核、設定修改）
CREATE TABLE admin_audit (
  id         BIGSERIAL PRIMARY KEY,
  admin_id   BIGINT NOT NULL REFERENCES users(id),
  action     TEXT NOT NULL,
  target     TEXT NOT NULL DEFAULT '',
  data       JSONB NOT NULL DEFAULT '{}',
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE settings (
  key        TEXT PRIMARY KEY,
  value      JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- 台南市區常用地點（座標為近似值，可在後台修改）
INSERT INTO places (name, address, lat, lng, sort) VALUES
  ('台南火車站', '臺南市東區北門路二段4號', 22.99714, 120.21262, 1),
  ('新光三越 台南小北門店', '臺南市北區西門路三段72號', 23.00793, 120.20187, 2),
  ('新光三越 台南中山店', '臺南市中西區中山路162號', 22.99406, 120.20966, 3),
  ('台南高鐵站', '臺南市歸仁區歸仁大道100號', 22.92494, 120.28585, 4),
  ('成大醫院', '臺南市北區勝利路138號', 23.00182, 120.21894, 5),
  ('赤崁樓', '臺南市中西區民族路二段212號', 22.99749, 120.20250, 6),
  ('安平古堡', '臺南市安平區國勝路82號', 23.00146, 120.16063, 7),
  ('南紡購物中心', '臺南市東區中華東路一段366號', 22.99091, 120.23379, 8),
  ('林百貨', '臺南市中西區忠義路二段63號', 22.99206, 120.20329, 9),
  ('花園夜市', '臺南市北區海安路三段533號', 23.01104, 120.20562, 10),
  ('台南市政府', '臺南市安平區永華路二段6號', 22.99245, 120.18509, 11);
