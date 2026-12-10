ALTER TABLE arty_crm.workspace_draft ALTER COLUMN opportunity_id DROP NOT NULL;
CREATE INDEX workspace_direct_draft_contact ON arty_crm.workspace_draft(user_id,contact_id,updated_at DESC)
  WHERE opportunity_id IS NULL;
ALTER TABLE arty_crm.workspace_meeting ALTER COLUMN opportunity_id DROP NOT NULL;
ALTER TABLE arty_crm.workspace_meeting ADD COLUMN calendar_id text NOT NULL DEFAULT 'primary';
ALTER TABLE arty_crm.workspace_meeting ADD COLUMN provider_etag text;
CREATE INDEX workspace_calendar_range ON arty_crm.workspace_meeting(user_id,starts_at,ends_at)
  WHERE status='active';
ALTER TABLE arty_crm.sales_quote_version ADD COLUMN viewed_at timestamptz;
ALTER TABLE arty_crm.sales_task_rule DROP CONSTRAINT sales_task_rule_trigger_check;
ALTER TABLE arty_crm.sales_task_rule ADD CONSTRAINT sales_task_rule_trigger_check
  CHECK (trigger IN ('followup_due','quote_expiring','agreement_renewal','new_inquiry','customer_reply'));
