ALTER TABLE arty_crm.sales_record ADD COLUMN pipeline_auto boolean NOT NULL DEFAULT true;

CREATE INDEX sales_history_communication ON arty_crm.sales_history(record_id,happened_at DESC)
  WHERE action IN ('call','email','meeting');
CREATE INDEX workspace_draft_sent_to_contact ON arty_crm.workspace_draft(opportunity_id,updated_at DESC)
  WHERE status='sent' AND (content->'to') ? contact_email;

UPDATE arty_crm.sales_stage SET name_en='Quote available',name_fr='Devis disponible'
  WHERE pipeline_id IN ('product','event') AND id='quoted' AND name_en='Quote sent' AND name_fr='Devis envoyé';
UPDATE arty_crm.sales_stage SET name_en='Proposal available',name_fr='Proposition disponible'
  WHERE pipeline_id='partnership' AND id='proposed' AND name_en='Proposal sent' AND name_fr='Proposition envoyée';
