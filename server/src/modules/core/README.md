# core
Users, logins (argon2 passwords, cookie sessions), projects, project members, CRM settings, audit log.
- Public interface: `CoreService` in `service.ts`.
- Other modules ask core "can this user see this project?" (`assertProjectAccess`) and never read these tables directly.
- Events: emits `project.created`, `project.deleted`.
