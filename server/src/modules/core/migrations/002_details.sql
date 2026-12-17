-- Dealership details used by [bracket] variables and signatures.
alter table projects add column phone text not null default '';
alter table projects add column street text not null default '';
alter table projects add column city text not null default '';
alter table projects add column region text not null default '';
alter table projects add column postal_code text not null default '';
alter table projects add column country text not null default 'United States';
alter table projects add column disclaimer text not null default '';
-- Salesperson title, e.g. "Sales Manager".
alter table users add column title text not null default '';

-- Split existing one-line addresses like "123 Main St, Dallas, TX 75201" (best effort; the full text stays in address).
update projects set
  street = trim(split_part(address, ',', 1)),
  city = trim(split_part(address, ',', 2)),
  region = trim(regexp_replace(split_part(address, ',', 3), '\s*\d{5}(-\d{4})?\s*$', '')),
  postal_code = coalesce((regexp_match(address, '(\d{5})(-\d{4})?\s*$'))[1], '')
where address <> '' and array_length(string_to_array(address, ','), 1) >= 3;
update projects set street = address where address <> '' and street = '';
