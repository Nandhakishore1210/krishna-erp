-- Expenses entered by a Manager wait for the Admin; only APPROVED, unvoided expenses count in reports and profit.
-- Everything recorded before this change was already accepted, so it stays APPROVED.
INSERT INTO permissions (code, description) VALUES ('expenses.approve','Approve or reject submitted expenses') ON CONFLICT DO NOTHING;
ALTER TABLE expenses
  ADD COLUMN approval_status TEXT NOT NULL DEFAULT 'APPROVED' CHECK (approval_status IN ('PENDING','APPROVED','REJECTED')),
  ADD COLUMN payment_status  TEXT NOT NULL DEFAULT 'PAID' CHECK (payment_status IN ('PAID','UNPAID')),
  ADD COLUMN decided_by UUID REFERENCES users(id), ADD COLUMN decided_at TIMESTAMPTZ, ADD COLUMN decision_note TEXT;
CREATE INDEX ON expenses (business_id, approval_status) WHERE approval_status = 'PENDING';

-- One receipt picture/PDF per expense (kept in the database so it is backed up with everything else).
CREATE TABLE expense_receipts (
  expense_id UUID PRIMARY KEY REFERENCES expenses(id),
  business_id UUID NOT NULL REFERENCES businesses(id),
  filename TEXT NOT NULL, mime TEXT NOT NULL CHECK (mime IN ('image/jpeg','image/png','application/pdf')),
  data BYTEA NOT NULL CHECK (octet_length(data) <= 2097152), uploaded_by UUID NOT NULL REFERENCES users(id), uploaded_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
ALTER TABLE expense_receipts ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON expense_receipts USING (business_id = nullif(current_setting('app.business_id', true),'')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.business_id', true),'')::uuid);
CREATE POLICY no_driver_read ON expense_receipts AS RESTRICTIVE FOR SELECT USING (COALESCE(current_setting('app.role', true), '') <> 'DRIVER');
GRANT SELECT, INSERT, UPDATE ON expense_receipts TO erp_app;
