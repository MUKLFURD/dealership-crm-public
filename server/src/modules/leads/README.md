# leads
Lead records and the lead timeline (`lead_events`).
- Leads belong to their project, not to a salesperson: new leads arrive unassigned and everyone with access to the project works them.
  `assigned_to` is an optional label set by hand (a lead added by hand gets the person who added it).
- Matching: same email or phone in the same project = same lead.
- Repeat inquiry: Lost reopens as Working, Sold stays Sold; the timeline notes what happened. `returned_at` is set so the list shows the lead on top, marked as returning (also under In work when Sold), until `PATCH {returning:false}` or an email to them clears it.
- Deleting a user (`DELETE /api/users/:id`) first takes their name off their open leads; the leads stay in the project.
- Events: emits `lead.created`, `lead.repeat`, `lead.assigned`, `lead.status_changed`, `lead.spam_changed`.

Stages: new, working, deal (Ongoing deal), sold, lost. Sold leads can have `pickup_date` and `delivery_date` (plain dates).
Marking a lead as lost needs a short comment: `PATCH { status: 'lost', lost_reason }`. It is added to the lead's comments as "Why it's lost: ..."; without it the lead keeps its stage (400).
`day1_note`..`day5_note` are short notes typed straight into the leads list (PATCH like any field; Day 1 is the day the lead came in). The list's Comment cell is the lead's newest timeline comment (`last_comment`): the web adds to it with `POST /notes`, and `PATCH { comment }` also adds a note (unless empty or the same as the newest). The `comment` column is no longer shown; migration 011 copied its text into each lead's timeline.
`email_sent_at` is the list's Sent tick: the email module sets it on the first email out, and `PATCH {email_sent}` ticks or clears it. `message_edit` overrides the customer's message shown in the list (null = latest inquiry).
`answered_phone_at` is set by hand; `email_opened_at` is set by the email module's open tracking (`markOpened`).
Admin only: `GET /api/admin/metrics?days=7|30|90|all` (`metrics`: leads received in the period and where they are now, per project;
`deals`: what was sold and lost in the period whenever the lead came in, and active deals right now, with a `project_id: null` row for all projects;
`dealsByUser`: the same per user, by the lead's salesperson or else whoever moved it to its stage).
The Metrics page also reads `/api/admin/metrics/email` (email module) and `/api/admin/metrics/phone` (phone module).
Everyone: `GET /api/attention`, for every project (admins) or the projects the user is in
(due to-dos, pick-ups and deliveries today/tomorrow in US Eastern, sold leads without a pick-up date, ongoing deals, upcoming pick-ups).

Matching repeat inquiries: the same email or the same phone in the project is the same lead, even under another name. The lead keeps
its own name, email and phone; different ones in the new inquiry are noted on the timeline. Inquiries are matched one at a time per
project (advisory lock), so two that arrive together cannot make two leads. Changing a lead's email or phone to one that another lead
in the project has is refused (400).

- `GET /api/leads?followup=true`: the leads to follow up today, most urgent first, each with `followup: { level, reason, done }`. The rules are in `followup.ts`: potential leads on top, then who wrote and waits for an answer, then to-dos and days named in the newest comment, then urgent words in it, then the rest. Left out: lost and sold leads, 3 follow-ups done since the latest inquiry (filled day notes, or days we wrote or called after the first contact), a comment that says 407, wanna come or full loan, a comment since the latest inquiry that says not interested, bought elsewhere or wrong number, leads worked on or received today, a comment that names a later day, and inquiries older than 14 days with nothing due (potential leads stay). Ongoing deals only show when something is due.
- Leads with an email but no phone number get follow-up emails instead of calls (`emailFollowUpDue()` in `followup.ts`; the AI module writes them): due 2 days (US Eastern dates) after our last email while they have not answered, at most 3 since they last wrote, and stopped by the same comments, by a comment that names a later day, and by × for that day. Leads whose last email is over 14 days old are left alone (potential leads stay). In between, a regular follow-up for them stays off the Follow-up list too.
- `PUT /api/leads/:id/followup` `{ off }`: takes a lead off that list for today (US Eastern), for everyone, or puts it back.
- `GET /api/leads/columns?projectId=` and `PUT /api/leads/columns` `{ projectId, widths }`: the leads-table column widths each user dragged, kept per project (`lead_column_widths`).
- `PUT /api/leads/:id/place` `{ id, side: 'above'|'below' }`: the user dragged a row in the leads table next to lead `id` (`lead_places`, per user). All other rows keep the automatic order, and new leads still come in on top. The place ends when the lead moves to or from Deal or Potential, asks again (returning) or gets pinned. `DELETE /api/leads/places?projectId=` puts the user's rows back in the automatic order. Rows with a place have `placed: true` in `GET /api/leads?order=created`.
