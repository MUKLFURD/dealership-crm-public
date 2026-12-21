# contacts
The contacts book: one card per person with only their contact details (first name, last name, email, phone)
and a comment that stays with the contact. Nothing else from a lead is kept, and a contact is not tied to a lead,
so it stays when the lead is lost, sold or deleted.

Contacts belong to a project, like leads, and anyone with access to the project can see and change them.
Email and phone are stored like leads store them (lowercase email, 10-digit phone).

- `GET /api/projects/:id/contacts?q=` the book by last name; `q` matches name, email, phone or comment.
- `GET /api/projects/:id/contacts/match?email=&phone=` the saved contact with that email or phone, or null.
- `POST /api/projects/:id/contacts`, `PATCH /api/contacts/:id`, `DELETE /api/contacts/:id`.
