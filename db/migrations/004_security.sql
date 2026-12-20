-- Login must find a user before a tenant is known: a narrow SECURITY DEFINER lookup,
-- so the app role never needs to bypass RLS on users.
CREATE FUNCTION auth_find_user(p_phone TEXT, p_business UUID DEFAULT NULL)
RETURNS TABLE (id UUID, business_id UUID, name TEXT, role user_role, password_hash TEXT,
               is_active BOOLEAN, failed_logins INT, locked_until TIMESTAMPTZ, token_version INT)
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  SELECT u.id, u.business_id, u.name, u.role, u.password_hash, u.is_active, u.failed_logins, u.locked_until, u.token_version
  FROM users u WHERE u.phone = p_phone AND (p_business IS NULL OR u.business_id = p_business)
$$;
CREATE FUNCTION auth_record_login(p_user UUID, p_success BOOLEAN, p_max INT, p_lock_minutes INT)
RETURNS void LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  UPDATE users SET
    failed_logins = CASE WHEN p_success THEN 0 ELSE failed_logins + 1 END,
    locked_until  = CASE WHEN p_success THEN NULL
                         WHEN failed_logins + 1 >= p_max THEN now() + make_interval(mins => p_lock_minutes)
                         ELSE locked_until END
  WHERE id = p_user
$$;
CREATE FUNCTION auth_user_by_id(p_user UUID)
RETURNS TABLE (id UUID, business_id UUID, role user_role, is_active BOOLEAN, token_version INT)
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  SELECT id, business_id, role, is_active, token_version FROM users WHERE id = p_user
$$;
REVOKE ALL ON FUNCTION auth_find_user, auth_record_login, auth_user_by_id FROM PUBLIC;

-- Child tables inherit tenant isolation through their parent
ALTER TABLE stock_transfer_lines ENABLE ROW LEVEL SECURITY;
CREATE POLICY via_parent ON stock_transfer_lines USING (EXISTS (SELECT 1 FROM stock_transfers p WHERE p.id = transfer_id));
ALTER TABLE purchase_lines ENABLE ROW LEVEL SECURITY;
CREATE POLICY via_parent ON purchase_lines USING (EXISTS (SELECT 1 FROM purchase_invoices p WHERE p.id = purchase_id));

-- Least-privilege runtime role (created by scripts/setup-db with a password). Superusers bypass RLS, so the API must not use one.
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'erp_app') THEN CREATE ROLE erp_app LOGIN; END IF;
END $$;
GRANT USAGE ON SCHEMA public TO erp_app;
GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO erp_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO erp_app;
GRANT EXECUTE ON FUNCTION auth_find_user, auth_record_login, auth_user_by_id, next_doc_no, fy_label TO erp_app;
-- ledgers are insert-only for the app; no DELETE anywhere
REVOKE UPDATE ON stock_movements, party_ledger, audit_logs FROM erp_app;
