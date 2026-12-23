-- Daily report opt-outs, one row per plan and person (Jeff, 24 Dec 2026). Stops only the daily report.
CREATE TABLE IF NOT EXISTS lobster_report_optouts (
  user_id integer NOT NULL,
  email text NOT NULL,
  opted_out boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, email)
);
