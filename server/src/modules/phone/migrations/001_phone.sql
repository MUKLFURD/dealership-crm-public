-- Phone accounts of a workspace. More than one is fine, and they can be of different kinds:
-- twilio: through Twilio's API. sip: any provider that offers SIP over WebSocket; the browser connects to it directly.
create table phone_connections (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  kind text not null check (kind in ('twilio', 'sip')),
  label text not null,
  -- twilio
  account_sid text,
  auth_token_enc text,
  api_key_sid text,
  api_key_secret_enc text,
  app_sid text,
  texts_checked_at timestamptz,
  -- sip
  sip_server text,
  sip_domain text,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  check (kind <> 'twilio' or (account_sid is not null and auth_token_enc is not null and api_key_sid is not null and api_key_secret_enc is not null and app_sid is not null)),
  check (kind <> 'sip' or (sip_server is not null and sip_domain is not null))
);
create index phone_connections_workspace on phone_connections(workspace_id);

-- Our own numbers. Phones are stored as +15551234567.
create table phone_numbers (
  id uuid primary key default gen_random_uuid(),
  connection_id uuid not null references phone_connections(id) on delete cascade,
  -- null after its project was deleted: calls are turned away until an admin picks another project
  project_id uuid references projects(id) on delete set null,
  phone text not null,
  label text not null,
  provider_sid text unique,
  -- what the number was set to at Twilio before it came here, put back when it leaves
  previous jsonb,
  sip_username text,
  sip_password_enc text,
  record boolean not null default true,
  notice boolean not null default true,
  ring_rule text not null default 'owner' check (ring_rule in ('owner', 'all')),
  ring_seconds int not null default 25 check (ring_seconds between 10 and 60),
  -- null: always open. Otherwise 7 rows from Monday: {on, from: "09:00", to: "18:00"}
  hours jsonb,
  time_zone text not null default 'America/New_York',
  created_at timestamptz not null default now(),
  unique (connection_id, phone)
);
create index phone_numbers_project on phone_numbers(project_id);

-- Who rings when the number is called, and who can call and text from it.
create table phone_number_users (
  number_id uuid not null references phone_numbers(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  primary key (number_id, user_id)
);
create index phone_number_users_user on phone_number_users(user_id);

create table phone_user_settings (
  user_id uuid primary key references users(id) on delete cascade,
  ring_me boolean not null default true
);

-- One conversation per customer phone and project.
create table phone_threads (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects(id) on delete cascade,
  phone text not null,
  -- the year 9999 is until someone unmutes
  muted_until timestamptz,
  unread int not null default 0,
  -- the last thing was a missed call or a voicemail nobody answered yet
  call_back boolean not null default false,
  -- they texted STOP
  opted_out boolean not null default false,
  created_at timestamptz not null default now(),
  last_at timestamptz not null default now(),
  unique (project_id, phone)
);
create index phone_threads_recent on phone_threads(project_id, last_at desc);

create table phone_calls (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null references phone_threads(id) on delete cascade,
  number_id uuid references phone_numbers(id) on delete set null,
  -- kept for when the number is given up later
  number_label text not null default '',
  direction text not null check (direction in ('in', 'out')),
  -- who called, or who answered
  user_id uuid references users(id) on delete set null,
  claimed_at timestamptz,
  status text not null default 'starting' check (status in ('starting', 'ringing', 'active', 'voicemail', 'ended')),
  result text check (result in ('person', 'voicemail', 'robot', 'hangup', 'no_answer', 'answered', 'missed', 'left_voicemail')),
  -- set when someone corrected the result by hand
  result_by uuid references users(id) on delete set null,
  machine text,
  ended_by text check (ended_by in ('us', 'them')),
  note text not null default '',
  steps jsonb not null default '[]',
  customer_sid text unique,
  agent_sid text,
  conference_sid text,
  started_at timestamptz not null default now(),
  answered_at timestamptz,
  ended_at timestamptz,
  seconds int not null default 0,
  recording_sid text,
  recording_file text,
  recording_mime text,
  recording_seconds int,
  recording_tries int not null default 0
);
create index phone_calls_thread on phone_calls(thread_id, started_at);
create index phone_calls_open on phone_calls(started_at) where status <> 'ended';
create index phone_calls_to_fetch on phone_calls(id) where recording_sid is not null and recording_file is null;

create table phone_texts (
  id uuid primary key default gen_random_uuid(),
  thread_id uuid not null references phone_threads(id) on delete cascade,
  number_id uuid references phone_numbers(id) on delete set null,
  number_label text not null default '',
  direction text not null check (direction in ('in', 'out')),
  user_id uuid references users(id) on delete set null,
  body text not null default '',
  status text not null default 'sending' check (status in ('sending', 'sent', 'delivered', 'failed', 'received')),
  error text,
  provider_sid text unique,
  created_at timestamptz not null default now()
);
create index phone_texts_thread on phone_texts(thread_id, created_at);

-- Pictures and files in texts. text_id is null between uploading and sending.
create table phone_files (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects(id) on delete cascade,
  text_id uuid references phone_texts(id) on delete cascade,
  name text not null,
  mime text not null,
  size_bytes int not null default 0,
  stored_name text,
  remote_url text,
  tries int not null default 0,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index phone_files_text on phone_files(text_id);

-- What callers hear, separate for every project. No row: the starting settings in service.ts.
create table phone_greetings (
  project_id uuid not null references projects(id) on delete cascade,
  kind text not null check (kind in ('welcome', 'notice', 'hold', 'voicemail')),
  is_on boolean not null,
  mode text not null check (mode in ('file', 'text', 'music')),
  body text not null default '',
  file_name text,
  stored_name text,
  updated_by uuid references users(id) on delete set null,
  updated_at timestamptz not null default now(),
  primary key (project_id, kind)
);
