-- Where each project's weather comes from. One row per project.
create table project_weather_location (
  project_id uuid primary key references projects(id) on delete cascade,
  query text not null,
  label text not null,
  state text not null default '',
  lat double precision not null,
  lon double precision not null,
  updated_at timestamptz not null default now()
);
