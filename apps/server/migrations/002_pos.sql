-- Retail POS bounded context. No customer data is captured; card/mobile references are opaque.

CREATE TABLE IF NOT EXISTS stores (
  code VARCHAR(32) NOT NULL PRIMARY KEY,
  label VARCHAR(80) NOT NULL,
  currency CHAR(3) NOT NULL,
  tax_mode ENUM('INCLUSIVE', 'EXCLUSIVE') NOT NULL DEFAULT 'INCLUSIVE'
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS registers (
  code VARCHAR(32) NOT NULL PRIMARY KEY,
  store_code VARCHAR(32) NOT NULL,
  CONSTRAINT fk_register_store FOREIGN KEY (store_code) REFERENCES stores (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS tax_rates (
  tax_class VARCHAR(16) NOT NULL PRIMARY KEY,
  rate_bps INT NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS products (
  sku VARCHAR(32) NOT NULL PRIMARY KEY,
  barcode VARCHAR(32) NULL,
  name VARCHAR(120) NOT NULL,
  price BIGINT NOT NULL,
  tax_class VARCHAR(16) NOT NULL,
  category VARCHAR(32) NOT NULL,
  active TINYINT(1) NOT NULL DEFAULT 1,
  UNIQUE KEY uq_product_barcode (barcode),
  CONSTRAINT fk_product_tax FOREIGN KEY (tax_class) REFERENCES tax_rates (tax_class)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS promotions (
  code VARCHAR(32) NOT NULL PRIMARY KEY,
  definition JSON NOT NULL,
  valid_from DATE NOT NULL,
  valid_to DATE NOT NULL
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS shifts (
  id CHAR(36) NOT NULL PRIMARY KEY,
  register_code VARCHAR(32) NOT NULL,
  store_code VARCHAR(32) NOT NULL,
  cashier_id VARCHAR(64) NOT NULL,
  opening_float BIGINT NOT NULL,
  opened_at DATETIME(3) NOT NULL,
  closed_at DATETIME(3) NULL,
  expected_cash BIGINT NULL,
  counted_cash BIGINT NULL,
  variance BIGINT NULL,
  -- Generated column + unique key: at most one OPEN shift per register.
  open_guard VARCHAR(32) AS (IF(closed_at IS NULL, register_code, NULL)) STORED,
  UNIQUE KEY uq_one_open_shift (open_guard),
  CONSTRAINT fk_shift_register FOREIGN KEY (register_code) REFERENCES registers (code)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sales (
  id CHAR(36) NOT NULL PRIMARY KEY,
  receipt_no VARCHAR(40) NOT NULL,
  shift_id CHAR(36) NOT NULL,
  store_code VARCHAR(32) NOT NULL,
  subtotal BIGINT NOT NULL,
  discount BIGINT NOT NULL,
  tax BIGINT NOT NULL,
  total BIGINT NOT NULL,
  cash_in BIGINT NOT NULL,
  change_given BIGINT NOT NULL,
  price_mismatch TINYINT(1) NOT NULL DEFAULT 0,
  completed_at DATETIME(3) NOT NULL,
  synced_at DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
  UNIQUE KEY uq_receipt (receipt_no),
  KEY idx_sale_store_date (store_code, completed_at),
  CONSTRAINT fk_sale_shift FOREIGN KEY (shift_id) REFERENCES shifts (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sale_lines (
  sale_id CHAR(36) NOT NULL,
  sku VARCHAR(32) NOT NULL,
  qty INT NOT NULL,
  unit_price BIGINT NOT NULL,
  gross BIGINT NOT NULL,
  discount BIGINT NOT NULL,
  net BIGINT NOT NULL,
  tax BIGINT NOT NULL,
  tax_class VARCHAR(16) NOT NULL,
  promo_codes JSON NOT NULL,
  refunded_qty INT NOT NULL DEFAULT 0,
  PRIMARY KEY (sale_id, sku),
  CONSTRAINT fk_line_sale FOREIGN KEY (sale_id) REFERENCES sales (id),
  CONSTRAINT chk_refund_qty CHECK (refunded_qty <= qty)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS sale_payments (
  sale_id CHAR(36) NOT NULL,
  seq TINYINT UNSIGNED NOT NULL,
  method ENUM('CASH', 'CARD', 'MOBILE_MONEY') NOT NULL,
  amount BIGINT NOT NULL,
  reference VARCHAR(32) NULL,
  PRIMARY KEY (sale_id, seq),
  CONSTRAINT fk_payment_sale FOREIGN KEY (sale_id) REFERENCES sales (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS refunds (
  id CHAR(36) NOT NULL PRIMARY KEY,
  sale_id CHAR(36) NOT NULL,
  shift_id CHAR(36) NOT NULL,
  amount BIGINT NOT NULL,
  refund_lines JSON NOT NULL,
  reason VARCHAR(32) NOT NULL,
  approved_by VARCHAR(64) NOT NULL,
  refunded_at DATETIME(3) NOT NULL,
  CONSTRAINT fk_refund_sale FOREIGN KEY (sale_id) REFERENCES sales (id),
  CONSTRAINT fk_refund_shift FOREIGN KEY (shift_id) REFERENCES shifts (id)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
