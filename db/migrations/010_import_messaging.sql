-- Phase 5: bulk import, WhatsApp messaging outbox, customer consent.
INSERT INTO permissions (code, description) VALUES
 ('data.import','Bulk-import customer details and opening balances'),
 ('messages.send','Send invoices and reminders to customers on WhatsApp');

-- A customer must have agreed before any WhatsApp message is queued for them.
ALTER TABLE customers ADD COLUMN whatsapp_opt_in BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE customers ADD COLUMN whatsapp_opt_in_at TIMESTAMPTZ;

CREATE TABLE message_outbox (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  business_id UUID NOT NULL REFERENCES businesses(id),
  channel TEXT NOT NULL DEFAULT 'WHATSAPP' CHECK (channel IN ('WHATSAPP')),
  customer_id UUID REFERENCES customers(id),
  to_phone TEXT NOT NULL, template TEXT NOT NULL, params JSONB NOT NULL DEFAULT '[]',
  ref_type TEXT NOT NULL, ref_id UUID NOT NULL,
  status TEXT NOT NULL DEFAULT 'QUEUED' CHECK (status IN ('QUEUED','SENDING','SENT','FAILED')),
  attempts INT NOT NULL DEFAULT 0, last_error TEXT, provider_message_id TEXT,
  created_by UUID REFERENCES users(id), created_at TIMESTAMPTZ NOT NULL DEFAULT now(), sent_at TIMESTAMPTZ,
  UNIQUE (business_id, ref_type, ref_id, template)            -- the same invoice is never sent twice with the same template
);
CREATE INDEX ON message_outbox (business_id, status, created_at);

ALTER TABLE message_outbox ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON message_outbox USING (business_id = nullif(current_setting('app.business_id', true),'')::uuid)
  WITH CHECK (business_id = nullif(current_setting('app.business_id', true),'')::uuid);
CREATE POLICY no_driver_read ON message_outbox AS RESTRICTIVE FOR SELECT USING (COALESCE(current_setting('app.role', true), '') <> 'DRIVER');
GRANT SELECT, INSERT, UPDATE ON message_outbox TO erp_app;
