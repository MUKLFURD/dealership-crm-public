-- Values each project gives for the {{variables}} used in the global AI instructions, templates and guides.
create table project_variables (
  project_id uuid not null references projects(id) on delete cascade,
  name text not null,
  value text not null default '',
  updated_at timestamptz not null default now(),
  primary key (project_id, name)
);
