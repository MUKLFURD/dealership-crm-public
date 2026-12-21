-- Notes typed straight into the leads list: one general comment and one note per follow-up day (days 1 to 3).
alter table leads add column comment text not null default '';
alter table leads add column day1_note text not null default '';
alter table leads add column day2_note text not null default '';
alter table leads add column day3_note text not null default '';
-- "Sent" checkbox: set when the first email goes out, and can be ticked or unticked by hand.
alter table leads add column email_sent_at timestamptz;
-- The customer's message as someone corrected it in the leads list; null shows their latest inquiry as written.
alter table leads add column message_edit text;
