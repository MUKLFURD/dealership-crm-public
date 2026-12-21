-- Tick "Sent" on leads that already got an email.
update leads l set email_sent_at = e.first_out
from (select lead_id, min(created_at) as first_out from emails where direction = 'out' and lead_id is not null group by lead_id) e
where e.lead_id = l.id and l.email_sent_at is null;
