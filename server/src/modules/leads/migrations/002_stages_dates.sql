-- Stages are now New, Working, Ongoing deal, Sold, Lost. "Appointment" leads become "Ongoing deal".
alter table leads drop constraint if exists leads_status_check;
update leads set status = 'deal' where status = 'appointment';
alter table leads add constraint leads_status_check check (status in ('new', 'working', 'deal', 'sold', 'lost'));

-- Set by hand when the customer picked up the phone.
alter table leads add column answered_phone_at timestamptz;
-- When the customer first opened an email from us (open tracking).
alter table leads add column email_opened_at timestamptz;
-- For sold leads.
alter table leads add column pickup_date date;
alter table leads add column delivery_date date;
create index leads_pickup on leads(pickup_date) where pickup_date is not null;
create index leads_delivery on leads(delivery_date) where delivery_date is not null;
