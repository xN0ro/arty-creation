CREATE TABLE arty_crm.sales_record (
  id uuid PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('company','contact','lead','opportunity')),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 180),
  owner_user_id text,
  company_id uuid,
  contact_id uuid,
  converted_from_id uuid UNIQUE,
  merged_into_id uuid,
  legacy_kind text CHECK (legacy_kind IN ('manual','event')),
  legacy_id text,
  website_user_id text,
  details jsonb NOT NULL DEFAULT '{}' CHECK (jsonb_typeof(details)='object'),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  archived_at timestamptz,
  company_kind text GENERATED ALWAYS AS ('company') STORED,
  contact_kind text GENERATED ALWAYS AS ('contact') STORED,
  lead_kind text GENERATED ALWAYS AS ('lead') STORED,
  UNIQUE (id, kind),
  UNIQUE (legacy_kind, legacy_id),
  FOREIGN KEY (company_id, company_kind) REFERENCES arty_crm.sales_record(id, kind),
  FOREIGN KEY (contact_id, contact_kind) REFERENCES arty_crm.sales_record(id, kind),
  FOREIGN KEY (converted_from_id, lead_kind) REFERENCES arty_crm.sales_record(id, kind),
  FOREIGN KEY (merged_into_id, kind) REFERENCES arty_crm.sales_record(id, kind),
  CHECK ((legacy_kind IS NULL) = (legacy_id IS NULL)),
  CHECK (legacy_id IS NULL OR kind='opportunity'),
  CHECK (website_user_id IS NULL OR kind='contact'),
  CHECK (converted_from_id IS NULL OR kind='opportunity'),
  CHECK (merged_into_id IS NULL OR (id<>merged_into_id AND archived_at IS NOT NULL)),
  CHECK (kind<>'company' OR (company_id IS NULL AND contact_id IS NULL)),
  CHECK (kind<>'contact' OR contact_id IS NULL)
);

CREATE INDEX sales_record_owner ON arty_crm.sales_record (owner_user_id, kind, archived_at, updated_at DESC);
CREATE INDEX sales_record_company ON arty_crm.sales_record (company_id) WHERE company_id IS NOT NULL;
CREATE INDEX sales_record_contact ON arty_crm.sales_record (contact_id) WHERE contact_id IS NOT NULL;
CREATE INDEX sales_record_website ON arty_crm.sales_record (website_user_id) WHERE website_user_id IS NOT NULL;
CREATE INDEX sales_record_email ON arty_crm.sales_record ((details->>'email')) WHERE kind='contact' AND archived_at IS NULL;
CREATE INDEX sales_record_name ON arty_crm.sales_record (kind, (details->>'nameKey')) WHERE archived_at IS NULL;

CREATE TABLE arty_crm.sales_history (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  record_id uuid NOT NULL REFERENCES arty_crm.sales_record(id),
  actor_user_id text NOT NULL,
  action text NOT NULL,
  value text NOT NULL DEFAULT '',
  happened_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sales_history_record ON arty_crm.sales_history (record_id, id DESC);

CREATE TABLE arty_crm.sales_attachment (
  id uuid PRIMARY KEY,
  record_id uuid NOT NULL REFERENCES arty_crm.sales_record(id),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 140),
  content_type text NOT NULL CHECK (content_type IN ('application/pdf','image/png','image/jpeg')),
  contents bytea NOT NULL CHECK (octet_length(contents) BETWEEN 1 AND 2097152),
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX sales_attachment_record ON arty_crm.sales_attachment (record_id, created_at DESC);
