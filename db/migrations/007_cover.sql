-- Absence cover: a manager (e.g. Neelraj) marks dates he is away and names a covering manager (e.g. Saranya).
-- Only inside that window does the cover inherit his permissions. Everything she does is stamped "acting for".
CREATE TABLE permission_delegations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id),
  from_user_id UUID NOT NULL REFERENCES users(id),     -- the absent manager whose permissions are lent
  to_user_id   UUID NOT NULL REFERENCES users(id),     -- the covering manager
  start_date DATE NOT NULL, end_date DATE NOT NULL,
  note TEXT,
  created_by UUID NOT NULL REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  revoked_at TIMESTAMPTZ, revoked_by UUID REFERENCES users(id),
  CHECK (end_date >= start_date AND end_date - start_date <= 30),
  CHECK (from_user_id <> to_user_id)
);
CREATE INDEX ON permission_delegations (business_id, to_user_id, start_date, end_date);
ALTER TABLE permission_delegations ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON permission_delegations USING (business_id = nullif(current_setting('app.business_id', true),'')::uuid);
GRANT SELECT, INSERT, UPDATE ON permission_delegations TO erp_app;

-- Who a row was done on behalf of (empty for normal actions).
ALTER TABLE audit_logs ADD COLUMN acting_for UUID[];
