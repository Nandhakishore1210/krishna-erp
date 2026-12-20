-- Phase 2b: user & permission administration.
-- Permissions must be revocable (DELETE), and user_permissions needs tenant isolation of its own
-- (it has no business_id column, so it inherits through users, which is itself under tenant RLS).
GRANT DELETE ON user_permissions TO erp_app;
ALTER TABLE user_permissions ENABLE ROW LEVEL SECURITY;
CREATE POLICY via_parent ON user_permissions USING (EXISTS (SELECT 1 FROM users u WHERE u.id = user_id));

-- Bilingual names + a stable source reference so bulk imports are idempotent (re-running never duplicates).
ALTER TABLE areas     ADD COLUMN name_ta TEXT;
ALTER TABLE customers ADD COLUMN name_ta TEXT, ADD COLUMN source_ref TEXT;
CREATE UNIQUE INDEX customers_source_ref_uq ON customers (business_id, source_ref) WHERE source_ref IS NOT NULL;
