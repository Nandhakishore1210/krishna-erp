-- Vehicle make/model so trips and reports can tell the fleet apart. Older vehicles may have none.
ALTER TABLE vehicles ADD COLUMN vehicle_type TEXT
  CHECK (vehicle_type IN ('Jeeto','Jeeto (Strong)','Ashok Leyland','Supro'));
