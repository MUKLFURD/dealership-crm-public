-- The day (US Eastern) someone took the lead off the Follow-up list with ×. It is off for that day only, for the whole team.
alter table leads add column followup_off_on date;
