-- Every manager and driver is also a staff record, so attendance (and later payroll) covers everyone with no extra typing.
CREATE FUNCTION users_make_employee() RETURNS trigger LANGUAGE plpgsql SECURITY DEFINER SET search_path = public AS $$
BEGIN
  IF NEW.role <> 'ADMIN' THEN
    INSERT INTO employees (business_id, name, phone, designation, user_id, pay_type, joined_on)
    VALUES (NEW.business_id, NEW.name, NEW.phone, initcap(lower(NEW.role::text)), NEW.id, 'MONTHLY', CURRENT_DATE)
    ON CONFLICT DO NOTHING;
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER users_make_employee AFTER INSERT ON users FOR EACH ROW EXECUTE FUNCTION users_make_employee();
REVOKE ALL ON FUNCTION users_make_employee() FROM PUBLIC;

INSERT INTO employees (business_id, name, phone, designation, user_id, pay_type, joined_on)
SELECT u.business_id, u.name, u.phone, initcap(lower(u.role::text)), u.id, 'MONTHLY', u.created_at::date FROM users u
WHERE u.role <> 'ADMIN' AND NOT EXISTS (SELECT 1 FROM employees e WHERE e.user_id = u.id) ON CONFLICT DO NOTHING;
