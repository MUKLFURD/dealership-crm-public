-- The project each person was in last, per workspace, so the CRM opens there after a login on any computer.
-- For the general admin, the newest row also says which workspace to open.
create table user_last_project (
  user_id uuid not null references users(id) on delete cascade,
  workspace_id uuid not null references workspaces(id) on delete cascade,
  project_id uuid references projects(id) on delete set null,
  used_at timestamptz not null default now(),
  primary key (user_id, workspace_id)
);
