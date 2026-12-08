CREATE TABLE arty_crm.sales_task_rule (
  user_id text NOT NULL,
  trigger text NOT NULL CHECK (trigger IN ('followup_due','quote_expiring','agreement_renewal')),
  enabled boolean NOT NULL,
  lead_days smallint NOT NULL CHECK (lead_days BETWEEN 0 AND 30),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  last_run_on date,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY(user_id,trigger)
);

CREATE TABLE arty_crm.sales_task_rule_run (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  user_id text NOT NULL,
  trigger text NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  mode text NOT NULL CHECK (mode IN ('manual','scheduled')),
  tasks_created integer NOT NULL CHECK (tasks_created >= 0),
  FOREIGN KEY(user_id,trigger) REFERENCES arty_crm.sales_task_rule(user_id,trigger)
);
CREATE INDEX sales_task_rule_run_owner ON arty_crm.sales_task_rule_run(user_id,id DESC);
