-- The manager picks the areas in the order the driver should visit them.
ALTER TABLE trip_areas ADD COLUMN visit_order SMALLINT NOT NULL DEFAULT 0;
