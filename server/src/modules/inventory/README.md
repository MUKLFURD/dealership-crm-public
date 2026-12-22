# inventory
Cars per project. The AI sees only cars marked available. Photos come in a later phase.

Photos: `POST /api/cars/:id/photos` (multipart). Each picture is shrunk to 1600px JPEG plus a 320x240 preview, stored under `UPLOAD_DIR/cars/<project>/`.
`matchCar` finds the car a lead asked about (make+model or model+year). `carForPhotos` is looser (also a model only one car has, else the project's only car); its photos go on every first email by default (10 MB limit).
Photos only ever attach to emails in their own project.

Car library: every car added to a project is also saved in its workspace's library (`library_cars`), with copies of its photos under `UPLOAD_DIR/library/`.
Editing a project car updates its library entry; adding a photo copies it in; deleting one photo removes the library copy unless another project still uses it.
Deleting a car from a project keeps it in the library. `POST /api/library/assign` copies library cars (details + photos) into a project, skipping ones already there.
Admins see their workspace's whole library; users see cars in their projects or saved by them. Cars that existed before the library are saved once on first start (`backfillLibrary`).
Equipment checkboxes (power steering, power brakes, disc brakes, A/C) are booleans on `cars` and `library_cars`; checked ones go to the AI as one "Equipment:" line.
