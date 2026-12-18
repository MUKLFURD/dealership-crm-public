-- New stage "Potential": leads worth following up on, between Working and Ongoing deal.
alter table leads drop constraint if exists leads_status_check;
alter table leads add constraint leads_status_check check (status in ('new', 'working', 'potential', 'deal', 'sold', 'lost'));
