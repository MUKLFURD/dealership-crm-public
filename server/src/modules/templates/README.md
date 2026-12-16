# templates
Basic templates (project_id null, admin only) are copied into each new project on `project.created`.
Deleting a project's copy removes it from that project only. Also holds the one signature per project.

Default templates are live: a project copy nobody has edited (`customized = false`) follows the default when the admin changes it.
Any project can "Restore defaults" (`POST /api/projects/:id/templates/restore-defaults`): default copies are reset, deleted ones come back, the project's own templates stay.
