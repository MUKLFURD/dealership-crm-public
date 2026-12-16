create table inquiries (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects(id) on delete cascade,
  lead_id uuid references leads(id) on delete set null,
  source text not null default '',
  payload jsonb not null,
  received_at timestamptz not null default now()
);
create index inquiries_project on inquiries(project_id, received_at desc);
