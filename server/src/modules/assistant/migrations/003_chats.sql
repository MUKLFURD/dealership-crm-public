-- Several saved chats per user. Each can have notes on what the chat is for; the AI reads them.
create table assistant_chats (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  title text not null default '',
  instructions text not null default '',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index assistant_chats_user on assistant_chats(user_id, updated_at desc);

alter table assistant_messages add column chat_id uuid references assistant_chats(id) on delete cascade;

-- Everyone's existing conversation becomes their first chat.
insert into assistant_chats (user_id, title, created_at, updated_at)
  select user_id, 'My first chat', min(created_at), max(created_at) from assistant_messages group by user_id;
update assistant_messages m set chat_id = c.id from assistant_chats c where c.user_id = m.user_id;

alter table assistant_messages alter column chat_id set not null;
drop index assistant_messages_user;
create index assistant_messages_chat on assistant_messages(chat_id, created_at);
