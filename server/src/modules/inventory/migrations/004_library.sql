-- Car library: one CRM-wide place that keeps every car added to a project, with its details and photos,
-- so it can be assigned to other projects later.
create table library_cars (
  id uuid primary key default gen_random_uuid(),
  year int,
  make text not null default '',
  model text not null default '',
  trim text not null default '',
  price numeric(12,2),
  mileage int,
  stock_number text not null default '',
  vin text not null default '',
  color text not null default '',
  notes text not null default '',
  available boolean not null default true,
  listing_url text not null default '',
  interior_color text not null default '',
  engine text not null default '',
  transmission text not null default '',
  drivetrain text not null default '',
  location text not null default '',
  condition text not null default '',
  history text not null default '',
  details text not null default '',
  warranty text not null default '',
  created_by uuid references users(id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index library_cars_stock on library_cars(stock_number);

create table library_car_photos (
  id uuid primary key default gen_random_uuid(),
  library_car_id uuid not null references library_cars(id) on delete cascade,
  file_name text not null,
  stored_name text not null,
  mime text not null,
  size_bytes int not null,
  width int, height int,
  position int not null default 0,
  created_at timestamptz not null default now()
);
create index library_car_photos_car on library_car_photos(library_car_id, position);

-- Each project car points at its library entry; each project photo at its library copy.
alter table cars add column library_car_id uuid references library_cars(id) on delete set null;
create index cars_library on cars(library_car_id);
alter table car_photos add column library_photo_id uuid references library_car_photos(id) on delete set null;
create index car_photos_library on car_photos(library_photo_id);
