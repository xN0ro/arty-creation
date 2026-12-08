ALTER TABLE arty_crm.sales_quote ADD COLUMN website_user_id text;
ALTER TABLE arty_crm.sales_quote_version ADD COLUMN contract jsonb;
ALTER TABLE arty_crm.sales_quote_version ADD COLUMN agreement jsonb;
ALTER TABLE arty_crm.sales_quote_version ADD COLUMN change_request text;
CREATE INDEX sales_quote_website_user ON arty_crm.sales_quote (website_user_id, id)
  WHERE website_user_id IS NOT NULL;
