CREATE TABLE arty_crm.sales_target (
  user_id text NOT NULL,
  period date NOT NULL CHECK (extract(day FROM period)=1),
  target_cents bigint CHECK (target_cents BETWEEN 1 AND 10000000000),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  updated_by text NOT NULL,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(user_id,period)
);
