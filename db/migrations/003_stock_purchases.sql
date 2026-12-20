-- Phase 1: stock ledger, balances, transfers, adjustments, vendors, purchases
CREATE TABLE batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id),
  item_id UUID NOT NULL REFERENCES items(id),
  batch_no TEXT NOT NULL, mfg_date DATE, expiry_date DATE, unit_cost NUMERIC(14,4),
  UNIQUE (item_id, batch_no)
);
CREATE TYPE movement_reason AS ENUM
 ('OPENING','PURCHASE','PRODUCTION_IN','PRODUCTION_OUT','TRANSFER_OUT','TRANSFER_IN',
  'TRIP_LOAD','TRIP_UNLOAD','SALE','SALE_RETURN','DAMAGE','EXPIRY','WASTAGE','ADJUSTMENT');

CREATE TABLE stock_movements (
  id BIGSERIAL PRIMARY KEY,
  business_id UUID NOT NULL REFERENCES businesses(id),
  item_id UUID NOT NULL REFERENCES items(id),
  batch_id UUID REFERENCES batches(id),
  location_id UUID NOT NULL REFERENCES locations(id),
  qty NUMERIC(14,3) NOT NULL CHECK (qty <> 0),      -- + in, - out, base unit
  unit_cost NUMERIC(14,4),
  reason movement_reason NOT NULL,
  ref_type TEXT NOT NULL, ref_id UUID NOT NULL,
  ref_line_id UUID NOT NULL,                         -- NOT NULL so the unique key really blocks double posting
  trip_id UUID,
  moved_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  created_by UUID,
  UNIQUE (ref_type, ref_line_id, location_id, reason)
);
CREATE INDEX ON stock_movements (item_id, location_id, moved_at);
CREATE INDEX ON stock_movements (business_id, ref_type, ref_id);
CREATE TRIGGER stock_movements_append_only BEFORE UPDATE OR DELETE ON stock_movements
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE TABLE stock_balances (
  id BIGSERIAL PRIMARY KEY,
  business_id UUID NOT NULL REFERENCES businesses(id),
  item_id UUID NOT NULL REFERENCES items(id),
  location_id UUID NOT NULL REFERENCES locations(id),
  batch_id UUID REFERENCES batches(id),
  qty NUMERIC(14,3) NOT NULL DEFAULT 0,
  CONSTRAINT stock_never_negative CHECK (qty >= 0)
);
-- null batch collapses to one row per item/location
CREATE UNIQUE INDEX stock_balances_key ON stock_balances
  (item_id, location_id, COALESCE(batch_id, '00000000-0000-0000-0000-000000000000'::uuid));

-- The cache can never drift: every ledger insert updates it in the same statement/transaction.
CREATE FUNCTION apply_movement_to_balance() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  -- NOTE: INSERT .. ON CONFLICT cannot be used: CHECK (qty >= 0) is evaluated on the proposed row
  -- before conflict resolution, which would reject every outgoing movement. Update first, insert if absent.
  LOOP
    UPDATE stock_balances SET qty = qty + NEW.qty
     WHERE item_id = NEW.item_id AND location_id = NEW.location_id AND batch_id IS NOT DISTINCT FROM NEW.batch_id;   -- row lock
    IF FOUND THEN RETURN NEW; END IF;
    BEGIN
      INSERT INTO stock_balances (business_id, item_id, location_id, batch_id, qty)
      VALUES (NEW.business_id, NEW.item_id, NEW.location_id, NEW.batch_id, NEW.qty);   -- negative qty => CHECK rejects (nothing to take from)
      RETURN NEW;
    EXCEPTION WHEN unique_violation THEN
      -- a concurrent transaction created the row first: loop and update it
    END;
  END LOOP;
END $$;
CREATE TRIGGER stock_movements_balance AFTER INSERT ON stock_movements
  FOR EACH ROW EXECUTE FUNCTION apply_movement_to_balance();

CREATE VIEW v_stock_on_hand AS
  SELECT business_id, item_id, location_id, batch_id, SUM(qty) AS qty
  FROM stock_movements GROUP BY 1,2,3,4;

-- Transfers (dispatch -> in transit -> receive)
CREATE TABLE stock_transfers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id),
  transfer_no TEXT NOT NULL,
  from_location UUID NOT NULL REFERENCES locations(id),
  to_location UUID NOT NULL REFERENCES locations(id),
  transit_location UUID NOT NULL REFERENCES locations(id),
  status TEXT NOT NULL DEFAULT 'DISPATCHED' CHECK (status IN ('DISPATCHED','RECEIVED','CANCELLED')),
  dispatched_by UUID, dispatched_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  received_by UUID, received_at TIMESTAMPTZ, notes TEXT,
  UNIQUE (business_id, transfer_no), CHECK (from_location <> to_location)
);
CREATE TABLE stock_transfer_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  transfer_id UUID NOT NULL REFERENCES stock_transfers(id),
  item_id UUID NOT NULL REFERENCES items(id),
  batch_id UUID REFERENCES batches(id),
  qty_sent NUMERIC(14,3) NOT NULL CHECK (qty_sent > 0),
  qty_received NUMERIC(14,3) CHECK (qty_received >= 0), remarks TEXT
);

CREATE TABLE stock_adjustments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id),
  adj_no TEXT NOT NULL, location_id UUID NOT NULL REFERENCES locations(id),
  item_id UUID NOT NULL REFERENCES items(id), batch_id UUID REFERENCES batches(id),
  qty_delta NUMERIC(14,3) NOT NULL CHECK (qty_delta <> 0),
  reason movement_reason NOT NULL CHECK (reason IN ('OPENING','DAMAGE','EXPIRY','WASTAGE','ADJUSTMENT')),
  note TEXT NOT NULL, created_by UUID, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (business_id, adj_no)
);

-- Party ledger (single source of outstanding)
CREATE TABLE party_ledger (
  id BIGSERIAL PRIMARY KEY,
  business_id UUID NOT NULL REFERENCES businesses(id),
  party_type TEXT NOT NULL CHECK (party_type IN ('CUSTOMER','VENDOR','EMPLOYEE')),
  party_id UUID NOT NULL, entry_date DATE NOT NULL,
  debit NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (debit >= 0),
  credit NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (credit >= 0),
  ref_type TEXT NOT NULL, ref_id UUID NOT NULL, narration TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (ref_type, ref_id, party_id),
  CHECK ((debit = 0) <> (credit = 0))
);
CREATE INDEX ON party_ledger (party_type, party_id, entry_date);
CREATE TRIGGER party_ledger_append_only BEFORE UPDATE OR DELETE ON party_ledger
  FOR EACH ROW EXECUTE FUNCTION forbid_mutation();

CREATE TABLE vendors (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id),
  name TEXT NOT NULL, phone TEXT, gstin TEXT, address TEXT, is_active BOOLEAN NOT NULL DEFAULT true,
  UNIQUE (business_id, name)
);
CREATE TABLE purchase_invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id),
  purchase_no TEXT NOT NULL, vendor_id UUID NOT NULL REFERENCES vendors(id),
  bill_no TEXT NOT NULL, bill_date DATE NOT NULL,
  location_id UUID NOT NULL REFERENCES locations(id),
  total NUMERIC(14,2) NOT NULL CHECK (total >= 0),
  status TEXT NOT NULL DEFAULT 'POSTED' CHECK (status IN ('POSTED','CANCELLED')),
  cancel_reason TEXT, client_txn_id UUID,
  created_by UUID, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (business_id, purchase_no), UNIQUE (business_id, vendor_id, bill_no),
  UNIQUE (business_id, client_txn_id)
);
CREATE TABLE purchase_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_id UUID NOT NULL REFERENCES purchase_invoices(id),
  item_id UUID NOT NULL REFERENCES items(id),
  qty_base NUMERIC(14,3) NOT NULL CHECK (qty_base > 0),
  rate NUMERIC(14,4) NOT NULL CHECK (rate >= 0),
  gst_rate NUMERIC(5,2) NOT NULL DEFAULT 0,
  line_total NUMERIC(14,2) NOT NULL
);
CREATE TABLE vendor_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id),
  vendor_id UUID NOT NULL REFERENCES vendors(id),
  amount NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  mode TEXT NOT NULL CHECK (mode IN ('CASH','UPI','BANK')),
  reference TEXT, paid_at TIMESTAMPTZ NOT NULL DEFAULT now(), created_by UUID
);

-- ===== Row-Level Security: tenant isolation on every business table =====
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['users','items','item_packs','price_list_items','areas','vehicles','locations',
    'batches','stock_movements','stock_balances','stock_transfers','stock_adjustments','party_ledger',
    'vendors','purchase_invoices','vendor_payments','audit_logs','number_series'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I USING (business_id = nullif(current_setting('app.business_id', true),'')::uuid)
                      WITH CHECK (business_id = nullif(current_setting('app.business_id', true),'')::uuid)$p$, t);
  END LOOP;
END $$;
