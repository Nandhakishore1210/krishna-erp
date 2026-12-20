-- Phase 2: customers, trips, invoices, payments, outstanding, driver-scoped RLS

-- Business-local "today" (India). DB timezone is UTC; trip dates and FY must follow the business calendar.
CREATE FUNCTION biz_today() RETURNS date LANGUAGE sql STABLE AS $$ SELECT (now() AT TIME ZONE 'Asia/Kolkata')::date $$;

-- Phase 1 fixes ---------------------------------------------------------------
-- Views run with the owner's rights (bypassing RLS) unless security_invoker is set.
ALTER VIEW v_stock_on_hand SET (security_invoker = true);
-- Balance upkeep is system logic: run it as owner so a driver's narrower RLS cannot interfere with the cache update.
CREATE OR REPLACE FUNCTION apply_movement_to_balance() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  LOOP
    UPDATE stock_balances SET qty = qty + NEW.qty
     WHERE item_id = NEW.item_id AND location_id = NEW.location_id AND batch_id IS NOT DISTINCT FROM NEW.batch_id
       AND business_id = NEW.business_id;
    IF FOUND THEN RETURN NEW; END IF;
    BEGIN
      INSERT INTO stock_balances (business_id, item_id, location_id, batch_id, qty)
      VALUES (NEW.business_id, NEW.item_id, NEW.location_id, NEW.batch_id, NEW.qty);
      RETURN NEW;
    EXCEPTION WHEN unique_violation THEN
    END;
  END LOOP;
END $$;

INSERT INTO permissions (code, description) VALUES
 ('customers.manage','Create/edit customers and move them between areas'),
 ('trips.manage','Plan trips, load and close them'),
 ('sales.bill','Create invoices from the office (quick billing) and cancel them'),
 ('payments.collect','Record and cancel customer payments'),
 ('credit.override','Bill above a customer credit limit; change credit limits'),
 ('price.approve','Approve below-minimum price overrides');

-- Customers ---------------------------------------------------------------------
CREATE TYPE customer_type AS ENUM ('SHOP','INDIVIDUAL');
CREATE TABLE customers (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id),
  type customer_type NOT NULL,
  name TEXT NOT NULL, owner_name TEXT,
  phone TEXT CHECK (phone IS NULL OR phone ~ '^[0-9+]{8,15}$'),
  address TEXT,
  area_id UUID NOT NULL REFERENCES areas(id),
  default_driver_id UUID REFERENCES users(id),
  credit_limit NUMERIC(14,2) NOT NULL DEFAULT 0 CHECK (credit_limit >= 0),   -- 0 = no limit enforced
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (business_id, phone)
);
CREATE INDEX ON customers (business_id, area_id);
CREATE TABLE customer_area_history (
  id BIGSERIAL PRIMARY KEY, business_id UUID NOT NULL REFERENCES businesses(id),
  customer_id UUID NOT NULL REFERENCES customers(id), from_area UUID NOT NULL, to_area UUID NOT NULL,
  moved_by UUID, moved_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- Trips -------------------------------------------------------------------------
CREATE TYPE trip_status AS ENUM ('ASSIGNED','STOCK_LOADED','STARTED','IN_PROGRESS','COMPLETED','CANCELLED');
CREATE TABLE trips (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id),
  trip_no TEXT NOT NULL, trip_date DATE NOT NULL, sequence SMALLINT NOT NULL,
  driver_id UUID NOT NULL REFERENCES users(id),
  vehicle_location_id UUID NOT NULL REFERENCES locations(id),
  source_location_id UUID NOT NULL REFERENCES locations(id),
  destination_text TEXT, instructions TEXT,
  status trip_status NOT NULL DEFAULT 'ASSIGNED',
  planned_start TIMESTAMPTZ, started_at TIMESTAMPTZ, completed_at TIMESTAMPTZ,
  created_by UUID, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (business_id, trip_no), UNIQUE (driver_id, trip_date, sequence)
);
CREATE TABLE trip_areas (trip_id UUID NOT NULL REFERENCES trips(id), area_id UUID NOT NULL REFERENCES areas(id), PRIMARY KEY (trip_id, area_id));
CREATE TABLE trip_customers (trip_id UUID NOT NULL REFERENCES trips(id), customer_id UUID NOT NULL REFERENCES customers(id), visit_order SMALLINT, PRIMARY KEY (trip_id, customer_id));

-- Invoices ----------------------------------------------------------------------
CREATE TABLE invoices (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id),
  invoice_no TEXT NOT NULL, provisional_no TEXT,
  client_txn_id UUID NOT NULL,
  invoice_date TIMESTAMPTZ NOT NULL,
  customer_id UUID NOT NULL REFERENCES customers(id),
  area_id UUID NOT NULL REFERENCES areas(id),                      -- snapshot: stays correct after the customer moves
  trip_id UUID REFERENCES trips(id), driver_id UUID REFERENCES users(id),
  stock_location_id UUID NOT NULL REFERENCES locations(id),
  subtotal NUMERIC(14,2) NOT NULL, tax_total NUMERIC(14,2) NOT NULL DEFAULT 0,
  round_off NUMERIC(6,2) NOT NULL DEFAULT 0, grand_total NUMERIC(14,2) NOT NULL CHECK (grand_total >= 0),
  paid_amount NUMERIC(14,2) NOT NULL DEFAULT 0,                    -- cache of active allocations
  status TEXT NOT NULL DEFAULT 'POSTED' CHECK (status IN ('POSTED','CANCELLED')),
  payment_status TEXT NOT NULL DEFAULT 'UNPAID' CHECK (payment_status IN ('PAID','PARTIAL','UNPAID')),
  credit_limit_exceeded BOOLEAN NOT NULL DEFAULT false,
  cancel_reason TEXT, created_by UUID, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CONSTRAINT paid_within_total CHECK (paid_amount >= 0 AND paid_amount <= grand_total),
  UNIQUE (business_id, invoice_no), UNIQUE (business_id, client_txn_id)
);
CREATE INDEX ON invoices (business_id, customer_id, invoice_date);
CREATE INDEX ON invoices (trip_id);
CREATE TABLE invoice_lines (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id),
  invoice_id UUID NOT NULL REFERENCES invoices(id),
  item_id UUID NOT NULL REFERENCES items(id), pack_id UUID NOT NULL REFERENCES item_packs(id), batch_id UUID REFERENCES batches(id),
  qty_entered NUMERIC(14,3) NOT NULL CHECK (qty_entered > 0),      -- 2.5 (kg loose) or 3 (packs)
  qty_base NUMERIC(14,3) NOT NULL CHECK (qty_base > 0),            -- what leaves stock
  list_price NUMERIC(14,2) NOT NULL, sold_price NUMERIC(14,2) NOT NULL CHECK (sold_price >= 0),
  gst_rate NUMERIC(5,2) NOT NULL DEFAULT 0, line_total NUMERIC(14,2) NOT NULL,
  unit_cost NUMERIC(14,4) NOT NULL DEFAULT 0                       -- weighted-average cost per base unit at sale time (COGS)
);
CREATE INDEX ON invoice_lines (invoice_id);
CREATE TABLE price_overrides (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id),
  invoice_line_id UUID NOT NULL REFERENCES invoice_lines(id),
  original_price NUMERIC(14,2) NOT NULL, modified_price NUMERIC(14,2) NOT NULL,
  changed_by UUID, changed_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  approval_status TEXT NOT NULL CHECK (approval_status IN ('NOT_REQUIRED','PENDING','APPROVED','REJECTED')),
  decided_by UUID, decided_at TIMESTAMPTZ, decision_note TEXT
);

-- Payments ----------------------------------------------------------------------
CREATE TABLE customer_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id),
  receipt_no TEXT NOT NULL, client_txn_id UUID,
  customer_id UUID NOT NULL REFERENCES customers(id), trip_id UUID REFERENCES trips(id),
  invoice_id UUID REFERENCES invoices(id),                         -- set when taken at the time of sale
  collected_by UUID, amount NUMERIC(14,2) NOT NULL CHECK (amount > 0),
  mode TEXT NOT NULL CHECK (mode IN ('CASH','UPI','BANK')), reference TEXT,
  paid_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  status TEXT NOT NULL DEFAULT 'POSTED' CHECK (status IN ('POSTED','CANCELLED')), cancel_reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (business_id, receipt_no), UNIQUE (business_id, client_txn_id)
);
CREATE INDEX ON customer_payments (business_id, customer_id);
CREATE TABLE payment_allocations (
  id BIGSERIAL PRIMARY KEY, business_id UUID NOT NULL REFERENCES businesses(id),
  payment_id UUID NOT NULL REFERENCES customer_payments(id), invoice_id UUID NOT NULL REFERENCES invoices(id),
  amount NUMERIC(14,2) NOT NULL CHECK (amount > 0), reversed_at TIMESTAMPTZ
);
CREATE INDEX ON payment_allocations (payment_id); CREATE INDEX ON payment_allocations (invoice_id);

-- Payment allocation: oldest open invoice first. SECURITY DEFINER because a driver collecting money must settle the
-- customer's older invoices created by other people, which the driver's own RLS (rightly) hides. The function itself
-- re-checks the tenant and only ever touches the payment's own customer.
CREATE FUNCTION allocate_payment(p_payment UUID, p_first_invoice UUID DEFAULT NULL) RETURNS NUMERIC
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE pay customer_payments%ROWTYPE; remaining NUMERIC; r RECORD; alloc NUMERIC;
BEGIN
  SELECT * INTO pay FROM customer_payments WHERE id = p_payment AND status = 'POSTED';
  IF NOT FOUND OR pay.business_id IS DISTINCT FROM nullif(current_setting('app.business_id', true), '')::uuid THEN
    RAISE EXCEPTION 'not permitted' USING ERRCODE = '42501';
  END IF;
  remaining := pay.amount - COALESCE((SELECT SUM(amount) FROM payment_allocations WHERE payment_id = p_payment AND reversed_at IS NULL), 0);
  FOR r IN SELECT id, grand_total - paid_amount AS due FROM invoices
           WHERE customer_id = pay.customer_id AND business_id = pay.business_id AND status = 'POSTED' AND grand_total > paid_amount
           ORDER BY (id = p_first_invoice) DESC, invoice_date, created_at FOR UPDATE LOOP
    EXIT WHEN remaining <= 0;
    alloc := LEAST(remaining, r.due);
    INSERT INTO payment_allocations (business_id, payment_id, invoice_id, amount) VALUES (pay.business_id, p_payment, r.id, alloc);
    UPDATE invoices SET paid_amount = paid_amount + alloc,
      payment_status = CASE WHEN paid_amount + alloc >= grand_total THEN 'PAID' ELSE 'PARTIAL' END WHERE id = r.id;
    remaining := remaining - alloc;
  END LOOP;
  RETURN remaining;                                             -- >0 means an advance (stays as customer credit in the ledger)
END $$;

CREATE FUNCTION release_payment(p_payment UUID) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
DECLARE a RECORD;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM customer_payments WHERE id = p_payment AND business_id = nullif(current_setting('app.business_id', true), '')::uuid) THEN
    RAISE EXCEPTION 'not permitted' USING ERRCODE = '42501';
  END IF;
  FOR a IN SELECT * FROM payment_allocations WHERE payment_id = p_payment AND reversed_at IS NULL FOR UPDATE LOOP
    UPDATE payment_allocations SET reversed_at = now() WHERE id = a.id;
    UPDATE invoices SET paid_amount = paid_amount - a.amount,
      payment_status = CASE WHEN paid_amount - a.amount <= 0 THEN 'UNPAID' WHEN paid_amount - a.amount >= grand_total THEN 'PAID' ELSE 'PARTIAL' END
    WHERE id = a.invoice_id;
  END LOOP;
END $$;
REVOKE ALL ON FUNCTION allocate_payment, release_payment FROM PUBLIC;

-- Reporting views (security_invoker so RLS still applies) ---------------------------
CREATE VIEW v_customer_outstanding WITH (security_invoker = true) AS
  SELECT c.id AS customer_id, c.business_id, c.name, c.type, c.area_id, c.phone, c.credit_limit,
         COALESCE(l.balance, 0) AS outstanding,
         (SELECT max(p.paid_at) FROM customer_payments p WHERE p.customer_id = c.id AND p.status = 'POSTED') AS last_payment_at,
         (SELECT min(i.invoice_date) FROM invoices i WHERE i.customer_id = c.id AND i.status = 'POSTED' AND i.grand_total > i.paid_amount) AS oldest_unpaid_at
  FROM customers c
  LEFT JOIN (SELECT party_id, SUM(debit - credit) AS balance FROM party_ledger WHERE party_type = 'CUSTOMER' GROUP BY party_id) l ON l.party_id = c.id;

-- Vehicle reconciliation straight from the ledger: loaded - sold - unloaded = closing for the trip
CREATE VIEW v_trip_reconciliation WITH (security_invoker = true) AS
  SELECT m.business_id, m.trip_id, m.item_id,
    COALESCE(SUM(m.qty) FILTER (WHERE m.reason = 'TRIP_LOAD'), 0)          AS loaded,
    COALESCE(-SUM(m.qty) FILTER (WHERE m.reason = 'SALE'), 0)              AS sold,
    COALESCE(SUM(m.qty) FILTER (WHERE m.reason = 'SALE_RETURN'), 0)        AS sale_reversed,
    COALESCE(-SUM(m.qty) FILTER (WHERE m.reason = 'TRIP_UNLOAD'), 0)       AS unloaded,
    SUM(m.qty) AS closing
  FROM stock_movements m JOIN locations l ON l.id = m.location_id AND l.type = 'VEHICLE'
  WHERE m.trip_id IS NOT NULL GROUP BY m.business_id, m.trip_id, m.item_id;

-- Row-Level Security --------------------------------------------------------------
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['customers','customer_area_history','trips','invoices','invoice_lines','price_overrides','customer_payments','payment_allocations'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I USING (business_id = nullif(current_setting('app.business_id', true),'')::uuid)
                      WITH CHECK (business_id = nullif(current_setting('app.business_id', true),'')::uuid)$p$, t);
  END LOOP;
END $$;
ALTER TABLE trip_areas ENABLE ROW LEVEL SECURITY;
CREATE POLICY via_parent ON trip_areas USING (EXISTS (SELECT 1 FROM trips p WHERE p.id = trip_id));
ALTER TABLE trip_customers ENABLE ROW LEVEL SECURITY;
CREATE POLICY via_parent ON trip_customers USING (EXISTS (SELECT 1 FROM trips p WHERE p.id = trip_id));

-- RESTRICTIVE policies are AND-ed with the tenant policy: they can only narrow access, never widen it.
-- A driver: only customers in areas of their own live trips today; only their own trips/invoices/payments; only their vehicle's stock.
CREATE POLICY driver_trips ON trips AS RESTRICTIVE FOR SELECT
  USING (COALESCE(current_setting('app.role', true), '') <> 'DRIVER' OR driver_id = nullif(current_setting('app.user_id', true), '')::uuid);
CREATE POLICY driver_customers ON customers AS RESTRICTIVE FOR SELECT
  USING (COALESCE(current_setting('app.role', true), '') <> 'DRIVER' OR area_id IN (
    SELECT ta.area_id FROM trip_areas ta JOIN trips t ON t.id = ta.trip_id
    WHERE t.trip_date = biz_today() AND t.status NOT IN ('CANCELLED','COMPLETED')));      -- trips already narrowed to own by driver_trips
CREATE POLICY driver_invoices ON invoices AS RESTRICTIVE FOR SELECT
  USING (COALESCE(current_setting('app.role', true), '') <> 'DRIVER'
         OR (driver_id = nullif(current_setting('app.user_id', true), '')::uuid AND created_at >= now() - interval '7 days'));
CREATE POLICY driver_invoice_lines ON invoice_lines AS RESTRICTIVE FOR SELECT
  USING (COALESCE(current_setting('app.role', true), '') <> 'DRIVER' OR EXISTS (SELECT 1 FROM invoices i WHERE i.id = invoice_id));
CREATE POLICY driver_payments ON customer_payments AS RESTRICTIVE FOR SELECT
  USING (COALESCE(current_setting('app.role', true), '') <> 'DRIVER' OR (collected_by = nullif(current_setting('app.user_id', true), '')::uuid AND created_at >= now() - interval '7 days'));
CREATE POLICY driver_stock ON stock_balances AS RESTRICTIVE FOR SELECT
  USING (COALESCE(current_setting('app.role', true), '') <> 'DRIVER' OR location_id IN (SELECT vehicle_location_id FROM trips WHERE status NOT IN ('CANCELLED','COMPLETED')));
CREATE POLICY driver_ledger ON party_ledger AS RESTRICTIVE FOR SELECT
  USING (COALESCE(current_setting('app.role', true), '') <> 'DRIVER' OR (party_type = 'CUSTOMER' AND party_id IN (SELECT id FROM customers)));
-- Drivers have no business reading these at all (defence in depth; the API also blocks them)
DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['vendors','purchase_invoices','vendor_payments','stock_adjustments','stock_transfers','stock_movements','audit_logs'] LOOP
    CONTINUE WHEN to_regclass(t) IS NULL;
    EXECUTE format($p$CREATE POLICY no_driver_read ON %I AS RESTRICTIVE FOR SELECT USING (COALESCE(current_setting('app.role', true), '') <> 'DRIVER')$p$, t);
  END LOOP;
END $$;

-- Grants for the runtime role (invoices/payments are updated only for cached status fields)
GRANT SELECT, INSERT, UPDATE ON ALL TABLES IN SCHEMA public TO erp_app;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO erp_app;
GRANT EXECUTE ON FUNCTION allocate_payment, release_payment, biz_today TO erp_app;
REVOKE UPDATE ON stock_movements, party_ledger, audit_logs, payment_allocations, invoice_lines FROM erp_app;
