create table leads (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects(id) on delete cascade,
  first_name text not null default '',
  last_name text not null default '',
  email text,
  phone text,
  status text not null default 'new' check (status in ('new', 'working', 'appointment', 'sold', 'lost')),
  assigned_to uuid references users(id) on delete set null,
  source text not null default '',
  vehicle_interest text not null default '',
  is_spam boolean not null default false,
  created_at timestamptz not null default now(),
  last_activity_at timestamptz not null default now()
);
create index leads_project on leads(project_id, last_activity_at desc);
create index leads_email on leads(project_id, email);
create index leads_phone on leads(project_id, phone);
create index leads_assigned on leads(assigned_to);

create table lead_events (
  id bigserial primary key,
  lead_id uuid not null references leads(id) on delete cascade,
  kind text not null,
  body jsonb not null default '{}',
  user_id uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index lead_events_lead on lead_events(lead_id, created_at);

create table assignment_state (
  project_id uuid primary key references projects(id) on delete cascade,
  last_user_id uuid
);
