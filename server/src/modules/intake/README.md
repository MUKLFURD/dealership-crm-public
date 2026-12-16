# intake
Public webhook `POST /api/intake/:token` (JSON or form fields). Each project has its own secret token.
`extractContact` understands common field names (first_name, fname, name, email, phone, vehicle, year/make/model, message...).
Every raw payload is kept in `inquiries`.
