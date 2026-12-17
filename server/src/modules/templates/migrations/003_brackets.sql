-- Signatures: pick one of 4 styles made from the project's details, or write your own ('custom').
alter table project_signatures add column style text not null default 'custom';
update project_signatures set style = case when trim(body) = '' then 'simple' else 'custom' end;

-- Default templates use [bracket] variables. Untouched defaults get new wording; anything edited just has its variables renamed.
update templates set subject = 'Your inquiry about the [year] [car]', body = E'Hi [customer first name],\n\nThank you for reaching out about the [year] [car] [trim]. [confirmed availability]\n\nIt has [mileage], [exterior color] outside and [interior color] inside, with the [engine] and [transmission]. The price is [price], and you can see the full listing here: [listing URL]\n\n[verified condition]\n\n[confirmed warranty information]\n\nWould you like to come see it in person? We are at [dealership street address], [dealership city], [dealership state or region]. What day and time works best for you?'
  where project_id is null and name = 'First reply to a new inquiry' and body like 'Hi {{first_name}},%Thank you for reaching out about the {{vehicle}}. It is available%';
update templates set subject = 'Following up on the [year] [car]', body = E'Hi [customer first name],\n\nI wanted to follow up on your interest in the [year] [car]. Do you have any questions I can answer, about the car, financing or a trade-in?\n\n[confirmed financing options]\n\nYou can reach me here or call us at [dealership phone].'
  where project_id is null and name = 'Follow up, no answer' and body like 'Hi {{first_name}},%I wanted to follow up%';
update templates set subject = 'See you soon', body = E'Hi [customer first name],\n\nThis confirms your visit. We will have the [year] [car] ready for you at [dealership street address], [dealership city]. Reply here or call [dealership phone] if anything changes.'
  where project_id is null and name = 'Appointment confirmation' and body like 'Hi {{first_name}},%This confirms your visit.%';
-- Untouched project copies follow their default.
update templates c set subject = b.subject, body = b.body from templates b
  where c.copied_from = b.id and not c.customized;
update templates set
  subject = replace(replace(replace(replace(subject, '{{first_name}}', '[customer first name]'), '{{vehicle}}', '[car]'), '{{salesperson}}', '[salesperson name]'), '{{dealership}}', '[dealership name]'),
  body = replace(replace(replace(replace(replace(body, '{{first_name}}', '[customer first name]'), '{{vehicle}}', '[car]'), '{{salesperson}}', '[salesperson name]'), '{{dealership}}', '[dealership name]'), '{{website}}', '[dealership website]')
  where subject like '%{{%' or body like '%{{%';
