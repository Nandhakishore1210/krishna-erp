-- A driver may not read the stock ledger, but may see the loaded / sold / on-vehicle figures of his OWN trip.
-- The function checks, from the session settings the API sets, that the trip belongs to the signed-in driver.
CREATE FUNCTION driver_trip_stock(p_trip UUID)
RETURNS TABLE (item TEXT, unit TEXT, loaded TEXT, sold TEXT, returned_by_customers TEXT, unloaded TEXT, lost TEXT, closing TEXT)
LANGUAGE sql SECURITY DEFINER SET search_path = public AS $$
  SELECT i.name, i.base_unit, r.loaded::text, r.sold::text, r.sale_reversed::text, r.unloaded::text, r.lost::text, r.closing::text
  FROM v_trip_reconciliation r JOIN items i ON i.id = r.item_id JOIN trips t ON t.id = r.trip_id
  WHERE r.trip_id = p_trip
    AND t.driver_id = nullif(current_setting('app.user_id', true), '')::uuid
    AND t.business_id = nullif(current_setting('app.business_id', true), '')::uuid
  ORDER BY i.name
$$;
REVOKE ALL ON FUNCTION driver_trip_stock(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION driver_trip_stock(UUID) TO erp_app;
