import { useSession } from '../session';

/** One list for both: projects grouped under their workspace. Only the general admin sees more than one workspace. */
export default function ProjectPicker({ onProject }: { onProject: (id: string) => void }) {
  const { user, workspace, workspaces, projects, projectId, openWorkspace } = useSession();
  // the open workspace's own project list is the freshest
  const groups = user.general
    ? workspaces.map((w) => (w.id === workspace.id ? { ...w, projects } : w))
    : [{ ...workspace, projects }];
  const pick = (value: string) => {
    const [workspaceId, project] = value.split('/');
    if (workspaceId !== workspace.id) openWorkspace(workspaceId, project || undefined);
    else if (project) onProject(project);
  };
  return (
    <select className="project-pick" aria-label="Workspace and project" title={workspace.name}
      value={`${workspace.id}/${projectId ?? ''}`} onChange={(e) => pick(e.target.value)}>
      {groups.map((w) => (
        <optgroup key={w.id} label={w.name}>
          {w.projects.map((p) => <option key={p.id} value={`${w.id}/${p.id}`}>{p.name}</option>)}
          {w.projects.length === 0 && <option value={`${w.id}/`}>{w.name} (no projects yet)</option>}
        </optgroup>
      ))}
    </select>
  );
}
