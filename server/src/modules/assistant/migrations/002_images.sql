-- Pictures people paste into the AI helper. Deleted with the message (Clear chat) or the user.
create table assistant_images (
  id uuid primary key default gen_random_uuid(),
  message_id uuid not null references assistant_messages(id) on delete cascade,
  user_id uuid not null references users(id) on delete cascade,
  mime text not null,
  data bytea not null,
  created_at timestamptz not null default clock_timestamp() -- keeps paste order within one message
);
create index assistant_images_message on assistant_images(message_id);
