# weather
Current weather for each project's location, shown in the sidebar widget.

- `GET/PUT /api/projects/:id/weather-location` — set the place as "City, ST" or a ZIP. It is looked up once (Open-Meteo geocoding) and stored.
- `GET /api/projects/:id/weather` — °F, condition (sunny, rain, fog...) and the place. Cached 15 minutes per project.

Uses Open-Meteo (free, no key). Only this module talks to it; `fetch` is injectable for tests.
