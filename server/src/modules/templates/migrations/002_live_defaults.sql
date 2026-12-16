-- A project copy that nobody has edited follows its default template when the admin changes it.
alter table templates add column customized boolean not null default false;
update templates set customized = true where project_id is not null and updated_by is not null;
