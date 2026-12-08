CREATE TABLE arty_crm.sales_task (
  id uuid PRIMARY KEY,
  record_id uuid REFERENCES arty_crm.sales_record(id),
  assignee_user_id text NOT NULL,
  created_by text NOT NULL,
  title text NOT NULL CHECK (length(title) BETWEEN 1 AND 180),
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 2000),
  due_on date NOT NULL,
  completed_at timestamptz,
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0),
  source_key text UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX sales_task_assignee_due ON arty_crm.sales_task(assignee_user_id,due_on,id)
  WHERE completed_at IS NULL;
CREATE INDEX sales_task_record ON arty_crm.sales_task(record_id,due_on,id)
  WHERE record_id IS NOT NULL;

ALTER TABLE arty_crm.workspace_meeting ADD COLUMN sync_enabled boolean NOT NULL DEFAULT true;
