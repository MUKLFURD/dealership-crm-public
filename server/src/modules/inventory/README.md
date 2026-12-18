# inventory
Cars per project. The AI sees only cars marked available. Photos come in a later phase.

Photos: `POST /api/cars/:id/photos` (multipart). Each picture is shrunk to 1600px JPEG plus a 320x240 preview, stored under `UPLOAD_DIR/cars/<project>/`.
`matchCar` finds the car a lead asked about (make+model or model+year). `carForPhotos` is looser (also a model only one car has, else the project's only car); its photos go on every first email by default (10 MB limit).
Photos only ever attach to emails in their own project.
