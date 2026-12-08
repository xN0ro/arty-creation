CREATE TABLE arty_crm.workspace_connection (
  user_id text PRIMARY KEY,
  google_sub text NOT NULL UNIQUE,
  email text NOT NULL,
  generation uuid NOT NULL,
  features text[] NOT NULL CHECK (features <@ ARRAY['send','sync','calendar']::text[]),
  credential text,
  revoke_lease_until timestamptz,
  status text NOT NULL CHECK (status IN ('connected','reconnect','revoking','disconnected')),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (status='disconnected' OR credential IS NOT NULL)
);

CREATE TABLE arty_crm.workspace_oauth_state (
  user_id text PRIMARY KEY,
  state_hash text NOT NULL UNIQUE,
  session_hash text NOT NULL,
  nonce_hash text NOT NULL,
  verifier text NOT NULL,
  features text[] NOT NULL,
  expires_at timestamptz NOT NULL,
  used_at timestamptz
);
CREATE INDEX workspace_oauth_expiry ON arty_crm.workspace_oauth_state(expires_at);

CREATE TABLE arty_crm.workspace_template (
  user_id text NOT NULL,
  id uuid NOT NULL,
  title text NOT NULL,
  subject text NOT NULL,
  html text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(user_id,id)
);

CREATE TABLE arty_crm.workspace_watch (
  user_id text NOT NULL,
  opportunity_id uuid NOT NULL REFERENCES arty_crm.sales_record(id),
  contact_id uuid NOT NULL REFERENCES arty_crm.sales_record(id),
  contact_email text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  last_synced_at timestamptz,
  next_sync_at timestamptz NOT NULL DEFAULT now(),
  lease_until timestamptz,
  lease_token uuid,
  sync_state text NOT NULL DEFAULT 'pending' CHECK (sync_state IN ('pending','healthy','ambiguous','attention','paused')),
  PRIMARY KEY(user_id,opportunity_id)
);
CREATE INDEX workspace_watch_queue ON arty_crm.workspace_watch(next_sync_at) WHERE active;

CREATE TABLE arty_crm.workspace_thread (
  user_id text NOT NULL,
  provider_id text NOT NULL,
  opportunity_id uuid NOT NULL,
  subject text NOT NULL DEFAULT '',
  unread boolean NOT NULL DEFAULT false,
  last_synced_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(user_id,provider_id),
  FOREIGN KEY(user_id,opportunity_id) REFERENCES arty_crm.workspace_watch(user_id,opportunity_id)
);
CREATE INDEX workspace_thread_opportunity ON arty_crm.workspace_thread(user_id,opportunity_id,updated_at DESC);

CREATE TABLE arty_crm.workspace_message (
  user_id text NOT NULL,
  provider_id text NOT NULL,
  thread_id text NOT NULL,
  direction text NOT NULL CHECK (direction IN ('incoming','outgoing')),
  provider_date timestamptz NOT NULL,
  headers jsonb NOT NULL,
  snippet text NOT NULL,
  attachments jsonb NOT NULL DEFAULT '[]',
  PRIMARY KEY(user_id,provider_id),
  FOREIGN KEY(user_id,thread_id) REFERENCES arty_crm.workspace_thread(user_id,provider_id)
);
CREATE INDEX workspace_message_thread ON arty_crm.workspace_message(user_id,thread_id,provider_date DESC);

CREATE TABLE arty_crm.workspace_draft (
  user_id text NOT NULL,
  id uuid NOT NULL,
  opportunity_id uuid NOT NULL REFERENCES arty_crm.sales_record(id),
  contact_id uuid NOT NULL REFERENCES arty_crm.sales_record(id),
  contact_email text NOT NULL,
  content jsonb NOT NULL,
  rfc_message_id text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','queued','sending','sent','failed','uncertain','cancelled')),
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  send_at timestamptz,
  attempt_at timestamptz,
  provider_id text,
  thread_id text,
  error_code text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(user_id,id),
  UNIQUE(user_id,provider_id)
);
CREATE INDEX workspace_draft_queue ON arty_crm.workspace_draft(send_at) WHERE status='queued';
CREATE INDEX workspace_draft_opportunity ON arty_crm.workspace_draft(user_id,opportunity_id,updated_at DESC);

CREATE TABLE arty_crm.workspace_meeting (
  id uuid PRIMARY KEY,
  user_id text NOT NULL,
  opportunity_id uuid NOT NULL REFERENCES arty_crm.sales_record(id),
  title text NOT NULL,
  details text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('meeting','followup','reminder')),
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  reminder_minutes integer NOT NULL CHECK (reminder_minutes BETWEEN 0 AND 10080),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active','cancelled')),
  sync_state text NOT NULL DEFAULT 'pending' CHECK (sync_state IN ('pending','synced','attention','paused')),
  provider_id text NOT NULL UNIQUE,
  provider_link text,
  revision integer NOT NULL DEFAULT 1 CHECK (revision >= 1),
  updated_at timestamptz NOT NULL DEFAULT now(),
  next_sync_at timestamptz NOT NULL DEFAULT now(),
  lease_until timestamptz,
  lease_token uuid,
  CHECK (ends_at > starts_at)
);
CREATE INDEX workspace_meeting_record ON arty_crm.workspace_meeting(opportunity_id,starts_at);
CREATE INDEX workspace_meeting_queue ON arty_crm.workspace_meeting(next_sync_at) WHERE sync_state='pending';
