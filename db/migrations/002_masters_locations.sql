-- Phase 1: masters, areas, locations
CREATE TYPE item_kind AS ENUM ('RAW','PACKAGING','FINISHED');
CREATE TABLE items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id),
  name TEXT NOT NULL, kind item_kind NOT NULL,
  base_unit TEXT NOT NULL CHECK (base_unit IN ('kg','l','pcs')),
  hsn_code TEXT, gst_rate NUMERIC(5,2) NOT NULL DEFAULT 0 CHECK (gst_rate BETWEEN 0 AND 100),
  allow_loose BOOLEAN NOT NULL DEFAULT false,
  shelf_life_days INT CHECK (shelf_life_days > 0),
  track_batch BOOLEAN NOT NULL DEFAULT false,
  min_stock NUMERIC(14,3) NOT NULL DEFAULT 0,
  avg_cost NUMERIC(14,4) NOT NULL DEFAULT 0,
  is_active BOOLEAN NOT NULL DEFAULT true,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(), updated_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (business_id, name)
);
CREATE TABLE item_packs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id),
  item_id UUID NOT NULL REFERENCES items(id),
  name TEXT NOT NULL,
  conversion_qty NUMERIC(14,3) NOT NULL CHECK (conversion_qty > 0),
  is_loose BOOLEAN NOT NULL DEFAULT false,
  sku TEXT, barcode TEXT, is_active BOOLEAN NOT NULL DEFAULT true,
  UNIQUE (item_id, name)
);
CREATE TABLE price_list_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id),
  pack_id UUID NOT NULL REFERENCES item_packs(id),
  customer_type TEXT CHECK (customer_type IN ('SHOP','INDIVIDUAL')),
  price NUMERIC(14,2) NOT NULL CHECK (price >= 0),
  min_price NUMERIC(14,2) CHECK (min_price >= 0),
  max_discount_pct NUMERIC(5,2) CHECK (max_discount_pct BETWEEN 0 AND 100),
  effective_from DATE NOT NULL DEFAULT current_date,
  created_by UUID, created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  CHECK (min_price IS NULL OR min_price <= price)
);
CREATE INDEX ON price_list_items (pack_id, effective_from DESC);

CREATE TABLE areas (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id),
  name TEXT NOT NULL, is_active BOOLEAN NOT NULL DEFAULT true,
  UNIQUE (business_id, name)
);
CREATE TABLE vehicles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id),
  reg_no TEXT NOT NULL, description TEXT, is_active BOOLEAN NOT NULL DEFAULT true,
  UNIQUE (business_id, reg_no)
);
CREATE TYPE location_type AS ENUM
 ('WAREHOUSE','FACTORY','DEPOT','VEHICLE','IN_TRANSIT','DAMAGED','EXPIRED','INSPECTION','WASTAGE');
CREATE TABLE locations (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id),
  name TEXT NOT NULL, type location_type NOT NULL,
  area_id UUID REFERENCES areas(id),
  vehicle_id UUID REFERENCES vehicles(id),
  is_active BOOLEAN NOT NULL DEFAULT true,
  UNIQUE (business_id, name),
  CHECK ((type = 'VEHICLE') = (vehicle_id IS NOT NULL))
);
