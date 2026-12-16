# leads
Lead records, the lead timeline (`lead_events`) and round-robin assignment.
- Matching: same email or phone in the same project = same lead.
- Repeat inquiry: Lost reopens as Working, Sold stays Sold; the timeline notes what happened.
- Deleting a user (`DELETE /api/users/:id`) first hands their open leads to the rotation.
- Events: emits `lead.created`, `lead.repeat`, `lead.assigned`, `lead.status_changed`, `lead.spam_changed`.
