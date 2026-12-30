-- Rows a user dragged to another place in the leads table. Each keeps a sort key copied from the row it was dropped next to,
-- so everything else stays in the automatic order. seq puts it just above (more) or below (less) that row, which has 0.
create table lead_places (
  user_id uuid not null references users(id) on delete cascade,
  lead_id uuid not null references leads(id) on delete cascade,
  key_rank int not null,
  key_returned boolean not null,
  key_pinned boolean not null,
  key_at timestamptz not null,
  key_tie uuid not null,
  key_seq numeric not null,
  -- how the lead was when it was moved: the place ends when it changes to or from Deal or Potential, asks again, or gets pinned
  was_rank int not null,
  was_pinned boolean not null,
  placed_at timestamptz not null default now(),
  primary key (user_id, lead_id)
);
create index lead_places_lead on lead_places(lead_id);
