-- Phase 0: core, security, audit, numbering
CREATE EXTENSION IF NOT EXISTS pgcrypto;

CREATE TABLE businesses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL, gstin TEXT, phone TEXT, address TEXT,
  fy_start_month SMALLINT NOT NULL DEFAULT 4 CHECK (fy_start_month BETWEEN 1 AND 12),
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TYPE user_role AS ENUM ('ADMIN','MANAGER','DRIVER');
CREATE TABLE users (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id),
  name TEXT NOT NULL,
  phone TEXT NOT NULL CHECK (phone ~ '^[0-9+]{8,15}$'),
  password_hash TEXT NOT NULL,
  role user_role NOT NULL,
  is_active BOOLEAN NOT NULL DEFAULT true,
  failed_logins INT NOT NULL DEFAULT 0,
  locked_until TIMESTAMPTZ,
  token_version INT NOT NULL DEFAULT 0,       -- bump to revoke all sessions
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (business_id, phone)
);

CREATE TABLE permissions (code TEXT PRIMARY KEY, description TEXT NOT NULL);
CREATE TABLE user_permissions (
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  permission_code TEXT NOT NULL REFERENCES permissions(code),
  PRIMARY KEY (user_id, permission_code)
);

-- refresh tokens: hashed, rotated, family-based reuse detection
CREATE TABLE refresh_tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  family_id UUID NOT NULL,
  token_hash TEXT NOT NULL UNIQUE,
  expires_at TIMESTAMPTZ NOT NULL,
  used_at TIMESTAMPTZ,
  revoked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  ip INET, user_agent TEXT
);
CREATE INDEX ON refresh_tokens (user_id);

CREATE TABLE number_series (
  business_id UUID NOT NULL REFERENCES businesses(id),
  doc_type TEXT NOT NULL, prefix TEXT NOT NULL, fy TEXT NOT NULL,
  next_no INT NOT NULL DEFAULT 1,
  PRIMARY KEY (business_id, doc_type, prefix, fy)
);

CREATE TABLE audit_logs (
  id BIGSERIAL PRIMARY KEY,
  business_id UUID, user_id UUID,
  action TEXT NOT NULL, table_name TEXT, record_id TEXT,
  old_data JSONB, new_data JSONB, device TEXT, ip INET,
  at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX ON audit_logs (business_id, at DESC);

-- Append-only guard reused by ledgers and audit log
CREATE FUNCTION forbid_mutation() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN RAISE EXCEPTION '% on % is not allowed (append-only)', TG_OP, TG_TABLE_NAME USING ERRCODE = '55000'; END $$;
CREATE TRIGGER audit_logs_append_only BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

-- Financial year label, e.g. 2026-12-19 with FY start April -> '2627'
CREATE FUNCTION fy_label(d DATE, start_month INT) RETURNS TEXT LANGUAGE sql IMMUTABLE AS $$
  SELECT lpad(((CASE WHEN extract(month FROM d) >= start_month THEN extract(year FROM d) ELSE extract(year FROM d)-1 END)::int % 100)::text, 2, '0')
      || lpad((((CASE WHEN extract(month FROM d) >= start_month THEN extract(year FROM d) ELSE extract(year FROM d)-1 END)::int + 1) % 100)::text, 2, '0')
$$;

-- Gapless-per-series number allocator; row lock serialises concurrent callers
CREATE FUNCTION next_doc_no(p_business UUID, p_doc TEXT, p_prefix TEXT, p_date DATE DEFAULT current_date)
RETURNS TEXT LANGUAGE plpgsql AS $$
DECLARE v_fy TEXT; v_no INT; v_start INT;
BEGIN
  SELECT fy_start_month INTO v_start FROM businesses WHERE id = p_business;
  v_fy := fy_label(p_date, v_start);
  INSERT INTO number_series (business_id, doc_type, prefix, fy, next_no)
  VALUES (p_business, p_doc, p_prefix, v_fy, 2)
  ON CONFLICT (business_id, doc_type, prefix, fy)
  DO UPDATE SET next_no = number_series.next_no + 1
  RETURNING next_no - 1 INTO v_no;
  RETURN p_prefix || '-' || v_fy || '-' || lpad(v_no::text, 6, '0');
END $$;

INSERT INTO permissions (code, description) VALUES
 ('masters.manage','Create/edit items, packs, prices'),
 ('stock.adjust','Post stock adjustments'),
 ('stock.transfer','Dispatch/receive transfers'),
 ('purchase.manage','Create purchase bills and vendor payments'),
 ('reports.margins','See cost, margin and profit figures'),
 ('users.manage','Manage users');
