-- Leads table column widths, as each user dragged them, kept per project.
create table lead_column_widths (
  user_id uuid not null references users(id) on delete cascade,
  project_id uuid not null references projects(id) on delete cascade,
  widths jsonb not null default '{}',
  updated_at timestamptz not null default now(),
  primary key (user_id, project_id)
);
