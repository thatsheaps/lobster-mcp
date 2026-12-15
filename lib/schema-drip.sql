CREATE TABLE IF NOT EXISTS lobster_send_plans (
  user_id integer PRIMARY KEY,
  daily_limit integer NOT NULL DEFAULT 20,
  state text NOT NULL DEFAULT 'active',
  reason text,
  tz text,
  window_start integer NOT NULL DEFAULT 8,
  window_end integer NOT NULL DEFAULT 17,
  track_opens boolean NOT NULL DEFAULT true,
  last_eval_at timestamptz,
  report_sent_on date,
  tick_lock_until timestamptz,
  updated_at timestamptz DEFAULT now()
);
CREATE TABLE IF NOT EXISTS lobster_plan_events (
  id serial PRIMARY KEY,
  user_id integer NOT NULL,
  kind text,
  message text,
  created_at timestamptz DEFAULT now(),
  seen_at timestamptz
);
ALTER TABLE lobster_copy ADD COLUMN IF NOT EXISTS followup_body text;
ALTER TABLE lobster_copy ADD COLUMN IF NOT EXISTS followup_days integer DEFAULT 3;
ALTER TABLE lobster_invites ADD COLUMN IF NOT EXISTS kind text DEFAULT 'initial';
ALTER TABLE lobster_invites ADD COLUMN IF NOT EXISTS rfc_message_id text;
ALTER TABLE lobster_prospects ADD COLUMN IF NOT EXISTS followup_sent_at timestamptz;
CREATE UNIQUE INDEX IF NOT EXISTS lobster_invites_live_once ON lobster_invites (prospect_id) WHERE live AND kind = 'initial';  -- replaces the earlier WHERE live index
ALTER TABLE lobster_send_plans ADD COLUMN IF NOT EXISTS calls_target integer;
ALTER TABLE lobster_invites ADD COLUMN IF NOT EXISTS sender_email text;
