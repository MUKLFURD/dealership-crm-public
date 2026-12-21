create table contacts (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references projects(id) on delete cascade,
  first_name text not null default '',
  last_name text not null default '',
  email text,
  phone text,
  comment text not null default '',
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index contacts_project on contacts(project_id, lower(last_name), lower(first_name));
create index contacts_email on contacts(project_id, email);
create index contacts_phone on contacts(project_id, phone);
