CREATE TABLE IF NOT EXISTS lobster_users (
  id serial PRIMARY KEY,
  email text NOT NULL,
  name text,
  company text,
  status text NOT NULL DEFAULT 'pending',
  personal_key_hash text UNIQUE,
  ns_key_enc text,
  ns_account_id integer UNIQUE,
  ns_account_name text,
  apify_token_enc text,
  apify_spend_usd numeric(10,4) NOT NULL DEFAULT 0,
  apify_cap_usd numeric(10,4) NOT NULL DEFAULT 1.00,
  cold_sends_count integer NOT NULL DEFAULT 0,
  send_cap integer NOT NULL DEFAULT 100,
  unlimited boolean NOT NULL DEFAULT false,
  unlimited_requested_at timestamptz,
  outreach_whitelisted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  approved_at timestamptz
);
CREATE TABLE IF NOT EXISTS lobster_oauth_clients (
  client_id text PRIMARY KEY,
  client_name text,
  redirect_uris jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS lobster_oauth_codes (
  code_hash text PRIMARY KEY,
  client_id text NOT NULL,
  user_id integer NOT NULL REFERENCES lobster_users(id),
  redirect_uri text NOT NULL,
  code_challenge text,
  expires_at timestamptz NOT NULL,
  used boolean NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS lobster_tokens (
  token_hash text PRIMARY KEY,
  user_id integer NOT NULL REFERENCES lobster_users(id),
  client_id text,
  kind text NOT NULL,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS lobster_apify_runs (
  run_id text PRIMARY KEY,
  user_id integer NOT NULL REFERENCES lobster_users(id),
  kind text,
  own_token boolean NOT NULL DEFAULT false,
  status text,
  usd numeric(10,4),
  counted boolean NOT NULL DEFAULT false,
  items integer,
  input jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS lobster_sends (
  id serial PRIMARY KEY,
  user_id integer NOT NULL REFERENCES lobster_users(id),
  ns_outreach_id integer,
  email text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS lobster_events (
  id serial PRIMARY KEY,
  user_id integer,
  kind text NOT NULL,
  detail jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE lobster_users ADD COLUMN IF NOT EXISTS search_lock_until timestamptz;
ALTER TABLE lobster_users ADD COLUMN IF NOT EXISTS linkedin_url text;
ALTER TABLE lobster_users ADD COLUMN IF NOT EXISTS website text;
ALTER TABLE lobster_users ADD COLUMN IF NOT EXISTS brand_color text;
ALTER TABLE lobster_users ADD COLUMN IF NOT EXISTS logo_b64 text;
ALTER TABLE lobster_users ADD COLUMN IF NOT EXISTS footer_html text;
ALTER TABLE lobster_users ADD COLUMN IF NOT EXISTS proof_url text;
-- The job the product does, used in every invite: "how you run <email_topic> today" (Jeff, 15 Dec 14:41).
ALTER TABLE lobster_users ADD COLUMN IF NOT EXISTS email_topic text;
-- How many $100 calls the user wants in the first round; sending and the gift-card offer stop at this many yeses (Jeff, 15 Dec 15:0x).
ALTER TABLE lobster_users ADD COLUMN IF NOT EXISTS calls_goal integer;
ALTER TABLE lobster_users ADD COLUMN IF NOT EXISTS test_fisher_email text;
ALTER TABLE lobster_users ADD COLUMN IF NOT EXISTS ns_from_email text;
ALTER TABLE lobster_users ADD COLUMN IF NOT EXISTS ns_brand_sid text;
ALTER TABLE lobster_users ADD COLUMN IF NOT EXISTS ns_oauth_access_enc text;
ALTER TABLE lobster_users ADD COLUMN IF NOT EXISTS ns_oauth_refresh_enc text;
ALTER TABLE lobster_users ADD COLUMN IF NOT EXISTS ns_oauth_expires_at timestamptz;
ALTER TABLE lobster_users ADD COLUMN IF NOT EXISTS activation_sent_at timestamptz;
CREATE TABLE IF NOT EXISTS lobster_ns_oauth (state text PRIMARY KEY, user_id integer NOT NULL, verifier text NOT NULL, expires_at timestamptz NOT NULL);
ALTER TABLE lobster_users ADD COLUMN IF NOT EXISTS footer_text text;
ALTER TABLE lobster_users ADD COLUMN IF NOT EXISTS setup_preview jsonb;
ALTER TABLE lobster_users ADD COLUMN IF NOT EXISTS fisher_first_name text;
ALTER TABLE lobster_users ADD COLUMN IF NOT EXISTS competitor_input text;
CREATE TABLE IF NOT EXISTS lobster_hunts (
  id serial PRIMARY KEY,
  user_id integer NOT NULL REFERENCES lobster_users(id),
  competitors jsonb NOT NULL DEFAULT '[]',
  titles jsonb,
  steps jsonb NOT NULL,
  step integer NOT NULL DEFAULT 0,
  run_id text,
  people jsonb NOT NULL DEFAULT '[]',
  spent numeric(10,4) NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'running',
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS lobster_fishers (
  user_id integer NOT NULL REFERENCES lobster_users(id),
  linkedin text NOT NULL,
  score integer NOT NULL,
  person jsonb NOT NULL,
  found_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, linkedin)
);
ALTER TABLE lobster_users ADD COLUMN IF NOT EXISTS icp text;
ALTER TABLE lobster_users ADD COLUMN IF NOT EXISTS setup_done_at timestamptz; -- 8 Dec 2026: setup = LinkedIn + website + icp (answered or skipped)
ALTER TABLE lobster_users ADD COLUMN IF NOT EXISTS intake jsonb;
ALTER TABLE lobster_users ADD COLUMN IF NOT EXISTS intake_searches jsonb;
ALTER TABLE lobster_users ADD COLUMN IF NOT EXISTS ui_ok boolean;
ALTER TABLE lobster_users ADD COLUMN IF NOT EXISTS email_verified_at timestamptz;
ALTER TABLE lobster_users ADD COLUMN IF NOT EXISTS email_pending text;
ALTER TABLE lobster_users ADD COLUMN IF NOT EXISTS email_code_hash text;
ALTER TABLE lobster_users ADD COLUMN IF NOT EXISTS email_code_expires timestamptz;
ALTER TABLE lobster_users ADD COLUMN IF NOT EXISTS merged_into integer;
