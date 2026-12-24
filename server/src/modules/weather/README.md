# weather
Current weather at each project's address, shown in the sidebar widget.

- `GET /api/projects/:id/weather` gives °F, the condition (sunny, rain, fog...) and "City, ST".
  `problem` is `no_address` when the project has no address, or `not_found` when the address can't be placed.
- `GET /api/projects/:id/local-time` gives the time zone of the project's city and "City, ST", or null. The sidebar clock shows it when folded.
- The address ("123 Main St, Dallas, TX 75201") is turned into "Dallas, TX" (or the ZIP), looked up once with
  Open-Meteo geocoding and stored in `project_weather_location` until the address changes. Weather is cached 15 minutes.

Uses Open-Meteo (free, no key). The address comes from the core module through a function passed in; `fetch` is injectable for tests.
