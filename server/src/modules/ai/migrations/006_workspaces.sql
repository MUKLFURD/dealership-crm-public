-- The AI key, model and instructions for all projects are now set per workspace. The current ones stay with the first workspace.
insert into workspace_settings (workspace_id, key, value)
  select (select id from workspaces order by created_at limit 1), key, value from crm_settings where key in ('ai', 'ai_global_instructions');
delete from crm_settings where key in ('ai', 'ai_global_instructions');
