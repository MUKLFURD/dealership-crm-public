-- AI helper chats and the web search setting are per workspace, so the general admin's chats about one never show in another.
alter table assistant_chats add column workspace_id uuid references workspaces(id) on delete cascade;
update assistant_chats set workspace_id = (select id from workspaces order by created_at limit 1);
alter table assistant_chats alter column workspace_id set not null;
insert into workspace_settings (workspace_id, key, value)
  select (select id from workspaces order by created_at limit 1), key, value from crm_settings where key = 'assistant_web';
delete from crm_settings where key = 'assistant_web';
