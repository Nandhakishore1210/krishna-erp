-- Phase 4: employees & payroll, attendance, salary advances, expenses, profit & loss.
INSERT INTO permissions (code, description) VALUES
 ('attendance.manage','Mark daily staff attendance'),
 ('expenses.manage','Record and void business expenses'),
 ('reports.view','View profit & loss and other financial reports');

-- Employees: a person on the payroll. May be linked to a login (users) but most staff have none.
CREATE TABLE employees (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id),
  name TEXT NOT NULL, phone TEXT, designation TEXT,
  user_id UUID REFERENCES users(id),
  pay_type TEXT NOT NULL DEFAULT 'MONTHLY' CHECK (pay_type IN ('MONTHLY','DAILY')),
  monthly_salary NUMERIC(12,2) CHECK (monthly_salary >= 0),       -- NULL until known
  daily_rate NUMERIC(10,2) CHECK (daily_rate >= 0),
  joined_on DATE, left_on DATE, is_active BOOLEAN NOT NULL DEFAULT true, notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX employees_phone_uq ON employees (business_id, phone) WHERE phone IS NOT NULL;
CREATE UNIQUE INDEX employees_user_uq ON employees (business_id, user_id) WHERE user_id IS NOT NULL;

CREATE TABLE attendance (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id),
  employee_id UUID NOT NULL REFERENCES employees(id),
  work_date DATE NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('PRESENT','HALF_DAY','ABSENT','PAID_LEAVE')),
  note TEXT, marked_by UUID NOT NULL REFERENCES users(id), marked_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (employee_id, work_date)
);

CREATE TABLE salary_advances (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id),
  employee_id UUID NOT NULL REFERENCES employees(id),
  advance_date DATE NOT NULL, amount NUMERIC(12,2) NOT NULL CHECK (amount > 0), reason TEXT,
  created_by UUID NOT NULL REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  voided_at TIMESTAMPTZ, voided_by UUID, void_reason TEXT
);

-- One payslip per employee per month (a voided one can be regenerated).
CREATE TABLE payslips (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id),
  employee_id UUID NOT NULL REFERENCES employees(id),
  month CHAR(7) NOT NULL CHECK (month ~ '^\d{4}-(0[1-9]|1[0-2])$'),
  pay_type TEXT NOT NULL, rate NUMERIC(12,2) NOT NULL,                -- snapshot of the salary / daily rate used
  days_in_month INT NOT NULL, payable_days NUMERIC(5,1) NOT NULL, unmarked_days INT NOT NULL DEFAULT 0,
  gross NUMERIC(12,2) NOT NULL CHECK (gross >= 0),
  advance_deduction NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (advance_deduction >= 0),
  other_deduction NUMERIC(12,2) NOT NULL DEFAULT 0 CHECK (other_deduction >= 0),
  net NUMERIC(12,2) NOT NULL CHECK (net >= 0),
  status TEXT NOT NULL DEFAULT 'DRAFT' CHECK (status IN ('DRAFT','PAID','VOID')),
  notes TEXT, paid_on DATE, paid_mode TEXT CHECK (paid_mode IN ('CASH','UPI','BANK')), paid_by UUID,
  created_by UUID NOT NULL REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  voided_at TIMESTAMPTZ, voided_by UUID, void_reason TEXT,
  CHECK (status <> 'PAID' OR (paid_on IS NOT NULL AND paid_mode IS NOT NULL))
);
CREATE UNIQUE INDEX payslip_live_uq ON payslips (business_id, employee_id, month) WHERE status <> 'VOID';

CREATE TABLE expense_categories (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id),
  name TEXT NOT NULL, is_active BOOLEAN NOT NULL DEFAULT true, UNIQUE (business_id, name)
);
CREATE TABLE expenses (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id),
  client_txn_id UUID NOT NULL, expense_date DATE NOT NULL,
  category_id UUID NOT NULL REFERENCES expense_categories(id),
  amount NUMERIC(12,2) NOT NULL CHECK (amount > 0),
  mode TEXT NOT NULL CHECK (mode IN ('CASH','UPI','BANK')),
  payee TEXT, note TEXT, trip_id UUID REFERENCES trips(id),
  created_by UUID NOT NULL REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  voided_at TIMESTAMPTZ, voided_by UUID, void_reason TEXT,
  UNIQUE (business_id, client_txn_id)
);
CREATE INDEX ON expenses (business_id, expense_date);
CREATE INDEX ON attendance (business_id, work_date);

DO $$
DECLARE t TEXT;
BEGIN
  FOREACH t IN ARRAY ARRAY['employees','attendance','salary_advances','payslips','expense_categories','expenses'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY tenant_isolation ON %I USING (business_id = nullif(current_setting('app.business_id', true),'')::uuid)
                      WITH CHECK (business_id = nullif(current_setting('app.business_id', true),'')::uuid)$p$, t);
    -- drivers never see payroll or expense data
    EXECUTE format($p$CREATE POLICY no_driver_read ON %I AS RESTRICTIVE FOR SELECT USING (COALESCE(current_setting('app.role', true), '') <> 'DRIVER')$p$, t);
  END LOOP;
END $$;
GRANT SELECT, INSERT, UPDATE ON employees, attendance, salary_advances, payslips, expense_categories, expenses TO erp_app;
