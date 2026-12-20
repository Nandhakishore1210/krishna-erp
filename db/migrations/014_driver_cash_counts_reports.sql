-- Driver end-of-day cash count by note/coin, and a permission for downloading reports.
CREATE TABLE driver_cash_counts (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id),
  driver_id UUID NOT NULL REFERENCES users(id), count_date DATE NOT NULL, trip_id UUID REFERENCES trips(id),
  denominations JSONB NOT NULL,                       -- {"500":3,"100":12,...}: number of notes / coins of each value
  counted_total NUMERIC(14,2) NOT NULL CHECK (counted_total >= 0),
  expected_cash NUMERIC(14,2) NOT NULL, expected_upi NUMERIC(14,2) NOT NULL DEFAULT 0,
  difference NUMERIC(14,2) NOT NULL,                  -- counted - expected: negative = shortage
  billed_today NUMERIC(14,2) NOT NULL DEFAULT 0, credit_given NUMERIC(14,2) NOT NULL DEFAULT 0,
  notes TEXT, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  voided_at TIMESTAMPTZ, voided_by UUID, void_reason TEXT
);
CREATE UNIQUE INDEX one_live_cash_count ON driver_cash_counts (business_id, driver_id, count_date) WHERE voided_at IS NULL;
ALTER TABLE driver_cash_counts ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON driver_cash_counts USING (business_id = nullif(current_setting('app.business_id', true),'')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.business_id', true),'')::uuid);
CREATE POLICY driver_own_counts ON driver_cash_counts AS RESTRICTIVE FOR SELECT
  USING (COALESCE(current_setting('app.role', true), '') <> 'DRIVER' OR driver_id = nullif(current_setting('app.user_id', true), '')::uuid);
GRANT SELECT, INSERT, UPDATE ON driver_cash_counts TO erp_app;

INSERT INTO permissions (code, description) VALUES ('reports.export','Download daily, monthly and yearly business reports');
