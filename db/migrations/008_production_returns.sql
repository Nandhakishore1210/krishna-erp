-- Phase 3: production (recipes, batches, packaging, cost), returns with inspection + credit notes, driver cash settlement.
INSERT INTO permissions (code, description) VALUES
 ('production.manage','Create recipes and post production batches'),
 ('returns.inspect','Record and inspect customer returns; issue credit notes'),
 ('cash.settle','Record end-of-day driver cash settlements');

-- A credit note is posted as a special receipt so invoice balances and the customer ledger stay consistent.
DO $$ DECLARE cn TEXT; BEGIN
  SELECT conname INTO cn FROM pg_constraint WHERE conrelid='customer_payments'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%UPI%';
  IF cn IS NOT NULL THEN EXECUTE format('ALTER TABLE customer_payments DROP CONSTRAINT %I', cn); END IF;
END $$;
ALTER TABLE customer_payments ADD CONSTRAINT customer_payments_mode_check CHECK (mode IN ('CASH','UPI','BANK','CREDIT_NOTE'));

-- Production -----------------------------------------------------------------------
CREATE TABLE recipes (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id),
  output_item_id UUID NOT NULL REFERENCES items(id),
  name TEXT NOT NULL, output_qty NUMERIC(14,3) NOT NULL CHECK (output_qty > 0),   -- base units produced by ONE recipe batch (e.g. 100 kg)
  version INT NOT NULL DEFAULT 1, is_active BOOLEAN NOT NULL DEFAULT true, notes TEXT,
  created_by UUID, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (business_id, output_item_id, version)
);
CREATE TABLE recipe_lines (
  recipe_id UUID NOT NULL REFERENCES recipes(id), item_id UUID NOT NULL REFERENCES items(id),
  qty NUMERIC(14,3) NOT NULL CHECK (qty > 0), PRIMARY KEY (recipe_id, item_id)
);
CREATE TABLE recipe_packaging (          -- consumed per finished pack: 1 pouch + 1 label for each 1 kg pack
  recipe_id UUID NOT NULL REFERENCES recipes(id), pack_id UUID NOT NULL REFERENCES item_packs(id), item_id UUID NOT NULL REFERENCES items(id),
  qty_per_pack NUMERIC(14,3) NOT NULL CHECK (qty_per_pack > 0), PRIMARY KEY (recipe_id, pack_id, item_id)
);
CREATE TABLE production_batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id),
  batch_no TEXT NOT NULL, client_txn_id UUID,
  production_date DATE NOT NULL, recipe_id UUID NOT NULL REFERENCES recipes(id),
  location_id UUID NOT NULL REFERENCES locations(id),
  output_item_id UUID NOT NULL REFERENCES items(id),
  scale NUMERIC(14,3) NOT NULL CHECK (scale > 0),
  planned_output NUMERIC(14,3) NOT NULL, actual_output NUMERIC(14,3) NOT NULL CHECK (actual_output > 0),
  wastage_qty NUMERIC(14,3) NOT NULL DEFAULT 0,
  overhead_cost NUMERIC(14,2) NOT NULL DEFAULT 0, material_cost NUMERIC(14,2) NOT NULL DEFAULT 0, packaging_cost NUMERIC(14,2) NOT NULL DEFAULT 0,
  total_cost NUMERIC(14,2) NOT NULL DEFAULT 0, unit_cost NUMERIC(14,4) NOT NULL DEFAULT 0,
  finished_batch_id UUID REFERENCES batches(id),
  status TEXT NOT NULL DEFAULT 'POSTED' CHECK (status IN ('POSTED','CANCELLED')), cancel_reason TEXT, notes TEXT,
  created_by UUID, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (business_id, batch_no), UNIQUE (business_id, client_txn_id)
);
CREATE TABLE production_consumption (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id),
  production_id UUID NOT NULL REFERENCES production_batches(id), item_id UUID NOT NULL REFERENCES items(id), batch_id UUID REFERENCES batches(id),
  kind TEXT NOT NULL CHECK (kind IN ('MATERIAL','PACKAGING')),
  standard_qty NUMERIC(14,3) NOT NULL, actual_qty NUMERIC(14,3) NOT NULL CHECK (actual_qty > 0), unit_cost NUMERIC(14,4) NOT NULL DEFAULT 0
);
CREATE INDEX ON production_consumption (production_id);
CREATE TABLE production_output (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id),
  production_id UUID NOT NULL REFERENCES production_batches(id), pack_id UUID NOT NULL REFERENCES item_packs(id),
  packs_count NUMERIC(14,3) NOT NULL CHECK (packs_count > 0), base_qty NUMERIC(14,3) NOT NULL CHECK (base_qty > 0), finished_batch_id UUID REFERENCES batches(id)
);
CREATE INDEX ON production_output (production_id);

-- Returns --------------------------------------------------------------------------
CREATE TABLE returns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id),
  return_no TEXT NOT NULL, client_txn_id UUID,
  customer_id UUID NOT NULL REFERENCES customers(id), trip_id UUID REFERENCES trips(id), invoice_id UUID REFERENCES invoices(id),
  return_type TEXT NOT NULL CHECK (return_type IN ('DAMAGED','EXPIRED','UNSOLD','OTHER')),
  status TEXT NOT NULL DEFAULT 'PENDING_INSPECTION' CHECK (status IN ('PENDING_INSPECTION','INSPECTED','CANCELLED')),
  credit_amount NUMERIC(14,2) NOT NULL DEFAULT 0, credit_payment_id UUID REFERENCES customer_payments(id),
  reason TEXT, cancel_reason TEXT,
  created_by UUID, created_at TIMESTAMPTZ NOT NULL DEFAULT now(), inspected_by UUID, inspected_at TIMESTAMPTZ,
  UNIQUE (business_id, return_no), UNIQUE (business_id, client_txn_id)
);
CREATE INDEX ON returns (business_id, status, created_at);
CREATE TABLE return_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id),
  return_id UUID NOT NULL REFERENCES returns(id),
  invoice_line_id UUID REFERENCES invoice_lines(id),
  item_id UUID NOT NULL REFERENCES items(id), pack_id UUID REFERENCES item_packs(id), batch_id UUID REFERENCES batches(id),
  qty_entered NUMERIC(14,3) NOT NULL CHECK (qty_entered > 0), qty_base NUMERIC(14,3) NOT NULL CHECK (qty_base > 0),
  proposed_credit NUMERIC(14,2) NOT NULL DEFAULT 0,                    -- from the invoice line price
  condition TEXT CHECK (condition IN ('SALEABLE','DAMAGED','EXPIRED')),-- set at inspection
  credit NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (credit >= 0)          -- final credit, never above proposed
);
CREATE INDEX ON return_lines (return_id);
CREATE INDEX ON return_lines (invoice_line_id);

-- Driver cash settlement -----------------------------------------------------------
CREATE TABLE driver_cash_settlements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id),
  driver_id UUID NOT NULL REFERENCES users(id), settle_date DATE NOT NULL,
  expected_cash NUMERIC(14,2) NOT NULL, expected_upi NUMERIC(14,2) NOT NULL DEFAULT 0,
  cash_handed NUMERIC(14,2) NOT NULL CHECK (cash_handed >= 0),
  difference NUMERIC(14,2) NOT NULL,                                   -- handed - expected: negative = shortage
  received_by UUID NOT NULL REFERENCES users(id), notes TEXT,
  voided_at TIMESTAMPTZ, voided_by UUID, void_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX one_live_settlement ON driver_cash_settlements (business_id, driver_id, settle_date) WHERE voided_at IS NULL;

-- Vehicle reconciliation: add what left the vehicle as damage/expiry/wastage (columns appended)
CREATE OR REPLACE VIEW v_trip_reconciliation WITH (security_invoker = true) AS
  SELECT m.business_id, m.trip_id, m.item_id,
    COALESCE(SUM(m.qty) FILTER (WHERE m.reason = 'TRIP_LOAD'), 0)          AS loaded,
    COALESCE(-SUM(m.qty) FILTER (WHERE m.reason = 'SALE'), 0)              AS sold,
    COALESCE(SUM(m.qty) FILTER (WHERE m.reason = 'SALE_RETURN'), 0)        AS sale_reversed,
    COALESCE(-SUM(m.qty) FILTER (WHERE m.reason = 'TRIP_UNLOAD'), 0)       AS unloaded,
    SUM(m.qty) AS closing,
    COALESCE(-SUM(m.qty) FILTER (WHERE m.reason IN ('WASTAGE','DAMAGE','EXPIRY')), 0) AS lost
  FROM stock_movements m JOIN locations l ON l.id = m.location_id AND l.type = 'VEHICLE'
  WHERE m.trip_id IS NOT NULL GROUP BY m.business_id, m.trip_id, m.item_id;

-- Row-Level Security ---------------------------------------------------------------
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['recipes','production_batches','production_consumption','production_output','returns','return_lines','driver_cash_settlements'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I USING (business_id = nullif(current_setting('app.business_id', true),'')::uuid)
                      WITH CHECK (business_id = nullif(current_setting('app.business_id', true),'')::uuid)$p$, t);
  END LOOP;
  FOREACH t IN ARRAY ARRAY['recipe_lines','recipe_packaging'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('CREATE POLICY via_parent ON %I USING (EXISTS (SELECT 1 FROM recipes p WHERE p.id = recipe_id))', t);
  END LOOP;
  -- drivers never read production data
  FOREACH t IN ARRAY ARRAY['recipes','recipe_lines','recipe_packaging','production_batches','production_consumption','production_output'] LOOP
    EXECUTE format($p$CREATE POLICY no_driver_read ON %I AS RESTRICTIVE FOR SELECT USING (COALESCE(current_setting('app.role', true), '') <> 'DRIVER')$p$, t);
  END LOOP;
END $$;
-- a driver sees only the returns and settlements that are theirs
CREATE POLICY driver_returns ON returns AS RESTRICTIVE FOR SELECT
  USING (COALESCE(current_setting('app.role', true), '') <> 'DRIVER' OR created_by = nullif(current_setting('app.user_id', true), '')::uuid);
CREATE POLICY driver_return_lines ON return_lines AS RESTRICTIVE FOR SELECT
  USING (COALESCE(current_setting('app.role', true), '') <> 'DRIVER' OR EXISTS (SELECT 1 FROM returns r WHERE r.id = return_id));
CREATE POLICY driver_settlements ON driver_cash_settlements AS RESTRICTIVE FOR SELECT
  USING (COALESCE(current_setting('app.role', true), '') <> 'DRIVER' OR driver_id = nullif(current_setting('app.user_id', true), '')::uuid);

GRANT SELECT, INSERT, UPDATE ON recipes, recipe_lines, recipe_packaging, production_batches, production_consumption, production_output,
  returns, return_lines, driver_cash_settlements TO erp_app;
