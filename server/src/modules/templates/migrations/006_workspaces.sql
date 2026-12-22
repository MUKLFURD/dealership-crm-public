-- Default templates (project_id null) belong to a workspace. A project's own templates follow their project.
alter table templates add column workspace_id uuid references workspaces(id) on delete cascade;
update templates set workspace_id = (select id from workspaces order by created_at limit 1) where project_id is null;
alter table templates add constraint templates_owner check ((project_id is null) <> (workspace_id is null));
create index templates_workspace on templates(workspace_id) where project_id is null;
