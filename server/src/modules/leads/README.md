# leads
Lead records, the lead timeline (`lead_events`) and round-robin assignment.
- Matching: same email or phone in the same project = same lead.
- Repeat inquiry: Lost reopens as Working, Sold stays Sold; the timeline notes what happened.
- Deleting a user (`DELETE /api/users/:id`) first hands their open leads to the rotation.
- Events: emits `lead.created`, `lead.repeat`, `lead.assigned`, `lead.status_changed`, `lead.spam_changed`.

Stages: new, working, deal (Ongoing deal), sold, lost. Sold leads can have `pickup_date` and `delivery_date` (plain dates).
`comment` and `day1_note`..`day3_note` are short notes typed straight into the leads list (PATCH like any field; Day 1 is the day the lead came in).
`email_sent_at` is the list's Sent tick: the email module sets it on the first email out, and `PATCH {email_sent}` ticks or clears it. `message_edit` overrides the customer's message shown in the list (null = latest inquiry).
`answered_phone_at` is set by hand; `email_opened_at` is set by the email module's open tracking (`markOpened`).
Admin only: `GET /api/admin/metrics?days=7|30|90|all` (counts per project) and `GET /api/admin/attention`
(pick-ups and deliveries today/tomorrow in US Eastern, sold leads without a pick-up date, ongoing deals, upcoming pick-ups).

Matching repeat inquiries: same email or phone in the project. If the first names differ (two people sharing a family
email or phone), the inquiry becomes its own lead, with a note naming the other one.
