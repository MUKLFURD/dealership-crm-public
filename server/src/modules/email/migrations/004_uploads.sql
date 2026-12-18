-- Pictures uploaded from the computer for one email (not saved to any car).
create table email_uploads (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects(id) on delete cascade,
  lead_id uuid not null references leads(id) on delete cascade,
  file_name text not null,
  stored_name text not null,
  mime text not null,
  size_bytes integer not null,
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);
create index email_uploads_lead on email_uploads (lead_id);
