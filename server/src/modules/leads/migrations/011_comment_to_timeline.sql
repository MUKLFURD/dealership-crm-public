-- The list's Comment cell now shows and adds the lead's timeline comments.
-- Comments typed in that cell before are kept as the lead's newest comment on its timeline.
insert into lead_events (lead_id, kind, body, created_at)
select l.id, 'note', jsonb_build_object('text', btrim(l.comment), 'fromList', true), now()
from leads l
where btrim(l.comment) <> ''
  and not exists (select 1 from lead_events e where e.lead_id = l.id and e.kind = 'note' and e.body->>'text' = btrim(l.comment));
