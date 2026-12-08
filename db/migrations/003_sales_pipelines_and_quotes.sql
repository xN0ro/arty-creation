CREATE TABLE arty_crm.sales_pipeline (
  id text PRIMARY KEY CHECK (id IN ('partnership','product','event')),
  name_en text NOT NULL,
  name_fr text NOT NULL,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1)
);

CREATE TABLE arty_crm.sales_stage (
  pipeline_id text NOT NULL REFERENCES arty_crm.sales_pipeline(id),
  id text NOT NULL,
  name_en text NOT NULL,
  name_fr text NOT NULL,
  position integer NOT NULL CHECK (position >= 0),
  outcome text NOT NULL CHECK (outcome IN ('open','won','lost')),
  PRIMARY KEY (pipeline_id,id),
  UNIQUE (pipeline_id,position) DEFERRABLE INITIALLY DEFERRED
);

INSERT INTO arty_crm.sales_pipeline (id,name_en,name_fr) VALUES
  ('partnership','Partnerships','Partenariats'),
  ('product','Products and wholesale','Produits et vente en gros'),
  ('event','Private and corporate events','Événements privés et corporatifs');

INSERT INTO arty_crm.sales_stage (pipeline_id,id,name_en,name_fr,position,outcome) VALUES
  ('partnership','prospecting','Prospecting','Prospection',0,'open'),
  ('partnership','contacted','Contacted','Contacté',1,'open'),
  ('partnership','interested','Interested','Intéressé',2,'open'),
  ('partnership','meeting','Meeting scheduled','Rencontre planifiée',3,'open'),
  ('partnership','proposed','Proposal sent','Proposition envoyée',4,'open'),
  ('partnership','negotiation','Negotiation','Négociation',5,'open'),
  ('partnership','signed','Agreement signed','Entente signée',6,'open'),
  ('partnership','won','Won','Gagné',7,'won'),
  ('partnership','lost','Lost','Perdu',8,'lost'),
  ('product','new','New prospect','Nouveau prospect',0,'open'),
  ('product','contacted','Contacted','Contacté',1,'open'),
  ('product','qualified','Qualified','Qualifié',2,'open'),
  ('product','quoted','Quote sent','Devis envoyé',3,'open'),
  ('product','negotiation','Negotiation','Négociation',4,'open'),
  ('product','confirmed','Order confirmed','Commande confirmée',5,'open'),
  ('product','payment','Awaiting payment','En attente de paiement',6,'open'),
  ('product','won','Won','Gagné',7,'won'),
  ('product','lost','Lost','Perdu',8,'lost'),
  ('event','new','New inquiry','Nouvelle demande',0,'open'),
  ('event','contacted','Contacted','Contacté',1,'open'),
  ('event','qualified','Qualified','Qualifié',2,'open'),
  ('event','quoted','Quote sent','Devis envoyé',3,'open'),
  ('event','payment','Awaiting payment','En attente de paiement',4,'open'),
  ('event','booked','Booked','Réservé',5,'won'),
  ('event','lost','Lost','Perdu',6,'lost');

ALTER TABLE arty_crm.sales_record ADD COLUMN pipeline_id text,
  ADD COLUMN stage_id text,
  ADD CONSTRAINT sales_record_pipeline_stage FOREIGN KEY (pipeline_id,stage_id)
    REFERENCES arty_crm.sales_stage(pipeline_id,id) MATCH FULL,
  ADD CONSTRAINT sales_record_opportunity_pipeline CHECK (pipeline_id IS NULL OR kind='opportunity');
CREATE INDEX sales_board_scope ON arty_crm.sales_record(pipeline_id,stage_id,owner_user_id,updated_at DESC)
  WHERE archived_at IS NULL;

CREATE TABLE arty_crm.sales_quote (
  id uuid PRIMARY KEY,
  opportunity_id uuid NOT NULL,
  opportunity_kind text GENERATED ALWAYS AS ('opportunity') STORED,
  FOREIGN KEY (opportunity_id,opportunity_kind) REFERENCES arty_crm.sales_record(id,kind),
  pipeline_id text NOT NULL REFERENCES arty_crm.sales_pipeline(id),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','issued','accepted','declined')),
  token_hash text UNIQUE CHECK (token_hash ~ '^[a-f0-9]{64}$'),
  linked_event_id text,
  issue_time timestamptz,
  decision_time timestamptz,
  decided_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status='draft' OR (token_hash IS NOT NULL AND issue_time IS NOT NULL)),
  CHECK ((status IN ('accepted','declined')) = (decision_time IS NOT NULL AND decided_by IS NOT NULL))
);
CREATE INDEX sales_quote_opportunity ON arty_crm.sales_quote(opportunity_id,created_at DESC,id);

CREATE TABLE arty_crm.sales_quote_version (
  quote_id uuid NOT NULL REFERENCES arty_crm.sales_quote(id),
  revision integer NOT NULL CHECK (revision >= 1),
  snapshot jsonb NOT NULL CHECK (jsonb_typeof(snapshot)='object'),
  actor_user_id text NOT NULL,
  issued_at timestamptz,
  decision text CHECK (decision IN ('accepted','declined')),
  decided_at timestamptz,
  decided_by text,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (quote_id,revision)
);

CREATE TABLE arty_crm.sales_agreement (
  opportunity_id uuid NOT NULL,
  opportunity_kind text GENERATED ALWAYS AS ('opportunity') STORED,
  FOREIGN KEY (opportunity_id,opportunity_kind) REFERENCES arty_crm.sales_record(id,kind),
  revision integer NOT NULL CHECK (revision >= 1),
  title text NOT NULL,
  status text NOT NULL CHECK (status IN ('draft','signed','ended')),
  signed_on date,
  effective_on date,
  ends_on date,
  renew_on date,
  attachment_id uuid REFERENCES arty_crm.sales_attachment(id),
  notes text NOT NULL DEFAULT '',
  actor_user_id text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (opportunity_id,revision),
  CHECK (status<>'signed' OR (signed_on IS NOT NULL AND attachment_id IS NOT NULL)),
  CHECK (ends_on IS NULL OR effective_on IS NULL OR ends_on >= effective_on)
);
CREATE INDEX sales_agreement_renewal ON arty_crm.sales_agreement(renew_on) WHERE status='signed';
