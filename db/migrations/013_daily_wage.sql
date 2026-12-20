-- Daily-wage staff are paid a different amount on different days: the amount is entered with the attendance mark.
ALTER TABLE attendance ADD COLUMN wage NUMERIC(10,2) CHECK (wage IS NULL OR wage >= 0);
