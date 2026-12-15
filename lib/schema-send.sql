-- Send pipeline (nitrosend-lobster100, 15 Dec 2026): prospects, sender mailboxes, approved copy, invites.
ALTER TABLE lobster_users ADD COLUMN IF NOT EXISTS send_live boolean DEFAULT false;

CREATE TABLE IF NOT EXISTS lobster_mailboxes (
  id serial PRIMARY KEY,
  user_id integer REFERENCES lobster_users(id),
  campaign text,
  email text NOT NULL,
  from_name text,
  client_id_enc text NOT NULL,
  client_secret_enc text NOT NULL,
  refresh_enc text NOT NULL,
  last_poll_at timestamptz,
  created_at timestamptz DEFAULT now()
);

CREATE TABLE IF NOT EXISTS lobster_prospects (
  id serial PRIMARY KEY,
  campaign text,
  owner_user_id integer,
  name text, first_name text, title text, company text, website text, linkedin text, location text,
  email text, email_status text DEFAULT 'pending',
  est_revenue text, est_volume text, use_case text, fit_score integer, fit_why text,
  stage text DEFAULT 'Found',
  shown_to integer, shown_at timestamptz,
  judged_by integer, judged_at timestamptz, not_fit_reason text,
  sent_at timestamptz, opened_at timestamptz, open_count integer DEFAULT 0,
  replied_at timestamptz, reply_snippet text, positive boolean, bounced_at timestamptz,
  gift_card_sent_at timestamptz, gmail_url text,
  notion_page_id text, notion_synced_at timestamptz, updated_at timestamptz DEFAULT now(),
  created_at timestamptz DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS lobster_prospects_email_uq ON lobster_prospects (lower(email)) WHERE email IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS lobster_prospects_li_uq ON lobster_prospects (coalesce(campaign, owner_user_id::text), lower(linkedin)) WHERE linkedin IS NOT NULL;

CREATE TABLE IF NOT EXISTS lobster_copy (
  id serial PRIMARY KEY,
  user_id integer NOT NULL,
  copy_hash text NOT NULL,
  subject text NOT NULL,
  body text NOT NULL,
  cap integer NOT NULL,
  approved_at timestamptz DEFAULT now()
);

CREATE TABLE IF NOT EXISTS lobster_invites (
  id serial PRIMARY KEY,
  prospect_id integer NOT NULL REFERENCES lobster_prospects(id),
  user_id integer NOT NULL,
  mailbox_id integer,
  live boolean NOT NULL,
  to_email text NOT NULL,
  subject text, body text, copy_hash text,
  token text UNIQUE NOT NULL,
  gmail_msg_id text, gmail_thread_id text,
  sent_at timestamptz DEFAULT now(),
  sender_view_at timestamptz,
  first_open_at timestamptz, open_count integer DEFAULT 0
);
CREATE UNIQUE INDEX IF NOT EXISTS lobster_invites_live_once ON lobster_invites (prospect_id) WHERE live;
