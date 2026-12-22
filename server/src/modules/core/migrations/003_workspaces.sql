-- Workspaces: each has its own projects, members, car library, AI settings and default templates. Nothing is shared between them.
create table workspaces (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  created_at timestamptz not null default now()
);
create unique index workspaces_name on workspaces(lower(name));
-- Everything from before goes into the first workspace.
insert into workspaces (name) values ('Main');

-- general: the admin over every workspace. They have no workspace of their own; everyone else is in exactly one.
alter table users add column general boolean not null default false;
alter table users add column workspace_id uuid references workspaces(id);
-- The first admin (made when the CRM was set up) becomes the general admin. Other admins run the first workspace.
update users set general = true where id = (select id from users where role = 'admin' order by active desc, created_at, id limit 1);
update users set workspace_id = (select id from workspaces) where not general;
alter table users add constraint users_workspace check ((general and role = 'admin' and workspace_id is null) or (not general and workspace_id is not null));
create index users_workspace_id on users(workspace_id);

alter table projects add column workspace_id uuid references workspaces(id);
update projects set workspace_id = (select id from workspaces);
alter table projects alter column workspace_id set not null;
create index projects_workspace_id on projects(workspace_id);

-- The workspace the general admin has open in this login. Null means the first one.
alter table sessions add column workspace_id uuid references workspaces(id) on delete set null;

-- Settings each workspace has for itself. crm_settings stays for the few that are about the whole CRM.
create table workspace_settings (
  workspace_id uuid not null references workspaces(id) on delete cascade,
  key text not null,
  value jsonb not null,
  updated_at timestamptz not null default now(),
  primary key (workspace_id, key)
);
