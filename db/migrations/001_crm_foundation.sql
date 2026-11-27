CREATE SCHEMA IF NOT EXISTS arty_crm;

-- Each import is a read-only rehearsal generation. The web app does not query these tables.
CREATE TABLE arty_crm.legacy_snapshot (
  source_hash text PRIMARY KEY CHECK (source_hash ~ '^[a-f0-9]{64}$'),
  imported_at timestamptz NOT NULL DEFAULT now(),
  root_fields jsonb NOT NULL,
  manifest jsonb NOT NULL
);

CREATE TABLE arty_crm.legacy_record (
  source_hash text NOT NULL REFERENCES arty_crm.legacy_snapshot,
  collection text NOT NULL,
  position integer NOT NULL CHECK (position >= 0),
  legacy_id text,
  payload jsonb NOT NULL,
  PRIMARY KEY (source_hash, collection, position)
);
CREATE INDEX legacy_record_id ON arty_crm.legacy_record (source_hash, collection, legacy_id);

CREATE TABLE arty_crm.import_issue (
  source_hash text NOT NULL REFERENCES arty_crm.legacy_snapshot,
  collection text NOT NULL,
  position integer NOT NULL,
  code text NOT NULL,
  PRIMARY KEY (source_hash, collection, position, code)
);

CREATE TABLE arty_crm.staff_principal (
  source_hash text NOT NULL REFERENCES arty_crm.legacy_snapshot,
  user_id text NOT NULL,
  email text NOT NULL,
  role text NOT NULL CHECK (role IN ('admin', 'staff')),
  active boolean NOT NULL,
  team_id text,
  permissions text[] NOT NULL,
  PRIMARY KEY (source_hash, user_id)
);
CREATE INDEX staff_team ON arty_crm.staff_principal (source_hash, team_id) WHERE active;

CREATE TABLE arty_crm.lead (
  source_hash text NOT NULL REFERENCES arty_crm.legacy_snapshot,
  kind text NOT NULL CHECK (kind IN ('event', 'manual')),
  legacy_id text NOT NULL,
  owner_user_id text,
  legacy_owner text,
  stage text NOT NULL,
  revision integer NOT NULL CHECK (revision >= 0),
  archived boolean NOT NULL,
  archived_at timestamptz,
  converted_event_id text,
  PRIMARY KEY (source_hash, kind, legacy_id),
  FOREIGN KEY (source_hash, owner_user_id) REFERENCES arty_crm.staff_principal
);
CREATE INDEX lead_owner_stage ON arty_crm.lead (source_hash, owner_user_id, stage) WHERE NOT archived;

CREATE TABLE arty_crm.lead_activity (
  source_hash text NOT NULL,
  lead_kind text NOT NULL,
  lead_id text NOT NULL,
  entry_type text NOT NULL CHECK (entry_type IN ('task', 'activity')),
  legacy_id text NOT NULL,
  status text,
  due_local timestamp,
  payload jsonb NOT NULL,
  PRIMARY KEY (source_hash, lead_kind, lead_id, entry_type, legacy_id),
  FOREIGN KEY (source_hash, lead_kind, lead_id) REFERENCES arty_crm.lead
);
CREATE INDEX lead_task_due ON arty_crm.lead_activity (source_hash, due_local)
  WHERE entry_type = 'task' AND status = 'open';

CREATE TABLE arty_crm.customer_assignment (
  source_hash text NOT NULL REFERENCES arty_crm.legacy_snapshot,
  customer_key text NOT NULL,
  account_user_id text,
  owner_user_id text NOT NULL,
  PRIMARY KEY (source_hash, customer_key),
  FOREIGN KEY (source_hash, owner_user_id) REFERENCES arty_crm.staff_principal
);
CREATE INDEX customer_assignment_owner ON arty_crm.customer_assignment (source_hash, owner_user_id);

CREATE TABLE arty_crm.audit_event (
  source_hash text NOT NULL REFERENCES arty_crm.legacy_snapshot,
  event_id text NOT NULL,
  occurred_at timestamptz NOT NULL,
  actor_user_id text,
  action text NOT NULL,
  target text NOT NULL,
  details jsonb NOT NULL,
  PRIMARY KEY (source_hash, event_id)
);
CREATE INDEX audit_event_time ON arty_crm.audit_event (source_hash, occurred_at DESC);
