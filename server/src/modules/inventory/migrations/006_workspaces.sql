-- Each workspace has its own car library.
alter table library_cars add column workspace_id uuid references workspaces(id);
update library_cars set workspace_id = (select id from workspaces order by created_at limit 1);
alter table library_cars alter column workspace_id set not null;
create index library_cars_workspace on library_cars(workspace_id);
