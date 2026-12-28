-- The sales library: guides on how to sell, which the AI uses when it writes emails.
create table sales_guides (
  id uuid primary key default gen_random_uuid(),
  workspace_id uuid not null references workspaces(id) on delete cascade,
  -- which ready-made guide this is (builtin.ts); null for an uploaded book
  builtin text,
  title text not null default '',
  -- what the AI gets. Null for a ready-made guide nobody has changed: its text is in the code.
  notes text,
  active boolean not null default true,
  status text not null default 'ready' check (status in ('reading', 'ready', 'failed')),
  error text,
  -- the text of an uploaded book, only until the AI has read it
  book_text text,
  parts int not null default 0,
  parts_done int not null default 0,
  created_at timestamptz not null default now(),
  unique (workspace_id, builtin)
);
