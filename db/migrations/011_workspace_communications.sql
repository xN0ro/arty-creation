CREATE TABLE arty_crm.phone_conversation (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  business_number text NOT NULL CHECK (business_number ~ '^\+1[0-9]{10}$'),
  remote_number text NOT NULL CHECK (remote_number ~ '^\+1[0-9]{10}$'),
  record_id uuid REFERENCES arty_crm.sales_record(id),
  owner_user_id text,
  archived_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now(),
  revision integer NOT NULL DEFAULT 1,
  UNIQUE(business_number,remote_number)
);
CREATE INDEX phone_conversation_scope ON arty_crm.phone_conversation(owner_user_id,updated_at DESC);
CREATE INDEX phone_conversation_record ON arty_crm.phone_conversation(record_id);

CREATE TABLE arty_crm.phone_activity (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES arty_crm.phone_conversation(id),
  kind text NOT NULL CHECK (kind IN ('sms','call','voicemail')),
  direction text NOT NULL CHECK (direction IN ('incoming','outgoing')),
  status text NOT NULL,
  provider_id text UNIQUE,
  actor_id text,
  body text NOT NULL DEFAULT '',
  original_text text,
  duration_seconds integer CHECK (duration_seconds >= 0),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX phone_activity_history ON arty_crm.phone_activity(conversation_id,created_at DESC);
CREATE TABLE arty_crm.phone_consent (
  id bigint PRIMARY KEY GENERATED ALWAYS AS IDENTITY,
  remote_number text NOT NULL,
  kind text NOT NULL CHECK (kind IN ('sms','call')),
  allowed boolean NOT NULL,
  evidence text NOT NULL,
  actor_id text,
  created_at timestamptz NOT NULL DEFAULT now(),
  event_id text UNIQUE
);
CREATE INDEX phone_consent_latest ON arty_crm.phone_consent(remote_number,kind,id DESC);
CREATE TABLE arty_crm.phone_read (
  user_id text NOT NULL,
  conversation_id uuid NOT NULL REFERENCES arty_crm.phone_conversation(id),
  read_through timestamptz NOT NULL,
  PRIMARY KEY(user_id,conversation_id)
);
CREATE TABLE arty_crm.phone_call_intent (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  conversation_id uuid NOT NULL REFERENCES arty_crm.phone_conversation(id),
  user_id text NOT NULL,
  expires_at timestamptz NOT NULL DEFAULT (now()+interval '2 minutes'),
  provider_id text UNIQUE
);
CREATE INDEX phone_call_intent_expiry ON arty_crm.phone_call_intent(expires_at);

CREATE TABLE arty_crm.workspace_thread_state (
  user_id text NOT NULL,
  provider_id text NOT NULL,
  archived boolean NOT NULL DEFAULT false,
  PRIMARY KEY(user_id,provider_id),
  FOREIGN KEY(user_id,provider_id) REFERENCES arty_crm.workspace_thread(user_id,provider_id) ON DELETE CASCADE
);
