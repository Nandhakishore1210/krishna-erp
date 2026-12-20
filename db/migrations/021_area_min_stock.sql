-- Minimum stock for one item at one location (an area depot, the warehouse, a vehicle). Items still keep their overall minimum.
CREATE TABLE location_min_stock (
  business_id UUID NOT NULL REFERENCES businesses(id),
  location_id UUID NOT NULL REFERENCES locations(id),
  item_id UUID NOT NULL REFERENCES items(id),
  min_qty NUMERIC(14,3) NOT NULL CHECK (min_qty > 0),
  updated_by UUID REFERENCES users(id), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (location_id, item_id)
);
ALTER TABLE location_min_stock ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON location_min_stock USING (business_id = nullif(current_setting('app.business_id', true),'')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.business_id', true),'')::uuid);
CREATE POLICY no_driver_read ON location_min_stock AS RESTRICTIVE FOR SELECT USING (COALESCE(current_setting('app.role', true), '') <> 'DRIVER');
GRANT SELECT, INSERT, UPDATE, DELETE ON location_min_stock TO erp_app;
