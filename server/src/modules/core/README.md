# core
Workspaces, users, logins (argon2 passwords, cookie sessions), projects, project members, workspace settings, audit log.

Workspaces: each has its own projects (and so leads, emails, contacts, cars), members, car library, default templates, AI settings and AI helper chats. Nothing is shared.
- Everyone belongs to one workspace, except the one **general admin** (`users.general`), who can open any of them. The open one is kept per login (`sessions.workspace_id`).
- A **local admin** is a user with role `admin`: admin rights inside their own workspace only.
- On a request, `req.user.workspace_id` is the workspace the person is in; use `workspaceOf(user)`. New code must limit what admins see with `projectIdsFor`, `assertProjectAccess`, `managedUser` or `workspaceOf`: role `admin` alone never means "everything".
- `user_last_project` remembers the project each person was in last, per workspace (`PUT /api/me/last-project`, `lastProjectId` in `/api/me`). The CRM opens there after login; the general admin also gets back the workspace they were in.
- Per-workspace settings: `getWorkspaceSetting` / `setWorkspaceSetting`. `crm_settings` is only for things about the whole CRM.
- The web app sends the workspace it is showing as `X-Workspace`; if the general admin switched in another tab, the server answers 409 `workspace_changed`.
- `test/workspaces.test.ts` tries every address with another workspace's ids. Add new routes there.
- `projects.ceo_name` and `projects.airport` are for the project bar on top of every page. An empty airport shows the closest one to the address (weather module, `/closest-airport`, which also gives the straight-line miles from the project's city to the airport shown); the bar's agent and email come from the project's mailbox.
- Public interface: `CoreService` in `service.ts`.
- Other modules ask core "can this user see this project?" (`assertProjectAccess`) and never read these tables directly.
- Events: emits `workspace.created`, `project.created`, `project.deleted`.
