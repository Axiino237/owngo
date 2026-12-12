CREATE TABLE IF NOT EXISTS admin_accounts (
  email TEXT PRIMARY KEY,
  name TEXT NOT NULL DEFAULT 'Owngo Admin',
  password_hash TEXT NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS admin_password_resets (
  email TEXT PRIMARY KEY,
  otp_hash TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS cash_collections (
  id TEXT PRIMARY KEY,
  driver_id TEXT NOT NULL,
  driver_name TEXT NOT NULL DEFAULT '',
  amount_inr NUMERIC(10, 2) NOT NULL DEFAULT 0,
  rides_count INTEGER NOT NULL DEFAULT 0,
  collected_by_email TEXT NOT NULL,
  collected_by_name TEXT NOT NULL,
  collected_date TEXT NOT NULL,
  collected_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cash_collections_date
  ON cash_collections (collected_date DESC, collected_at DESC);

CREATE TABLE IF NOT EXISTS driver_accounts (
  driver_id TEXT PRIMARY KEY,
  driver_name TEXT NOT NULL,
  vehicle_number TEXT NOT NULL DEFAULT '-',
  phone_number TEXT NOT NULL DEFAULT '',
  pin_hash TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS drivers (
  driver_id TEXT PRIMARY KEY,
  driver_name TEXT NOT NULL,
  vehicle_number TEXT NOT NULL DEFAULT '-',
  accessibility_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  overlay_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  notification_listener_enabled BOOLEAN NOT NULL DEFAULT FALSE,
  battery_pct INTEGER,
  last_seen_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS rides (
  ride_event_id TEXT PRIMARY KEY,
  driver_id TEXT NOT NULL,
  ride_app TEXT NOT NULL,
  amount_inr NUMERIC(10, 2) NOT NULL DEFAULT 0,
  status TEXT NOT NULL,
  detected_by_layers JSONB NOT NULL DEFAULT '[]'::jsonb,
  confidence TEXT NOT NULL,
  raw_snippet TEXT NOT NULL DEFAULT '',
  provider TEXT,
  qr_id TEXT,
  qr_image_url TEXT,
  upi_string TEXT,
  expires_at TIMESTAMPTZ,
  razorpay_payment_id TEXT,
  paid_at TIMESTAMPTZ,
  cash_logged_at TIMESTAMPTZ,
  cash_deposited_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_rides_dedup
  ON rides (driver_id, ride_app, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_rides_qr_id
  ON rides (qr_id);

CREATE INDEX IF NOT EXISTS idx_rides_status
  ON rides (status);

CREATE INDEX IF NOT EXISTS idx_rides_created_desc
  ON rides (created_at DESC);

CREATE INDEX IF NOT EXISTS idx_rides_driver_created
  ON rides (driver_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_cash_collections_driver
  ON cash_collections (driver_id, collected_at DESC);

CREATE TABLE IF NOT EXISTS tamper_alerts (
  id TEXT PRIMARY KEY,
  driver_id TEXT NOT NULL,
  reason TEXT NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_tamper_alerts_created_at
  ON tamper_alerts (created_at DESC);

CREATE TABLE IF NOT EXISTS debug_dumps (
  id TEXT PRIMARY KEY,
  driver_id TEXT NOT NULL DEFAULT 'unknown',
  package_name TEXT NOT NULL DEFAULT 'unknown',
  extracted_text TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_debug_dumps_created_at
  ON debug_dumps (created_at DESC);

CREATE TABLE IF NOT EXISTS parser_rules (
  id INTEGER PRIMARY KEY DEFAULT 1,
  rules JSONB NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
