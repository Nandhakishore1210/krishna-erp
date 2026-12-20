-- Petrol, service and other running costs can be charged to a vehicle. Null = not a vehicle cost.
ALTER TABLE expenses ADD COLUMN vehicle_id UUID REFERENCES vehicles(id);
CREATE INDEX ON expenses (vehicle_id) WHERE vehicle_id IS NOT NULL;
