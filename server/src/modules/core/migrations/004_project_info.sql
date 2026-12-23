-- Shown in the project bar at the top of the CRM. An empty airport means: use the closest one to the address.
alter table projects add column ceo_name text not null default '';
alter table projects add column airport text not null default '';
