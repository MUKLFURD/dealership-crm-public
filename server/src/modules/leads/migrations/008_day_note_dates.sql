-- When each follow-up day note was last written, shown on its cell in the leads list.
alter table leads add column day1_note_at timestamptz;
alter table leads add column day2_note_at timestamptz;
alter table leads add column day3_note_at timestamptz;
-- Notes written before this: best guess is the lead's last activity.
update leads set day1_note_at = last_activity_at where day1_note <> '';
update leads set day2_note_at = last_activity_at where day2_note <> '';
update leads set day3_note_at = last_activity_at where day3_note <> '';
