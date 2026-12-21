# intake
Public webhook `POST /api/intake/:token`. Each project has its own secret token.

No inquiry is turned away because of its format: the webhook reads any body as text (JSON, form fields, ADF/XML from
car lead providers, plain "Name: ..." text, even cut-off JSON) and `parse.ts` turns it into fields. `extractContact`
understands common field names (first_name, fname, your-name, "Phone Number (required)", email, vehicle, year/make/model,
message...), nested objects (`lead.customer.email`) and field lists (`[{label: "Email", value: "..."}]`).

Every inquiry is saved in `inquiries` first, with the raw body, before the lead is made:
- `lead`: a lead was made or updated (`lead_id`). A lead that is later deleted leaves `lead_id` empty.
- `no_contact`: no email or phone at all. Kept for someone to look at.
- `failed`: making the lead failed. Retried every poll interval for 72 hours (`retryFailed`).
- `dismissed`: someone said it is not a lead.

A short phone (7 digits) or a badly typed email still makes a lead; what was sent is noted on its timeline.

Lead-provider emails (ADF) that reach the project mailbox come through `receive` too, so they are in the log.

`GET /api/projects/:id/inquiries` lists the ones to check (`view=all&days=N` for the log of every inquiry);
`POST /api/inquiries/:id/lead` makes a lead by hand, `POST /api/inquiries/:id/dismiss` marks it not a lead.
The web app shows these under **Not in leads**.
