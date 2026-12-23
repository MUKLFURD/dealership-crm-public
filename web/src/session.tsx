import { createContext, useContext } from 'react';
import type { ProjectRef, User, WorkspaceRef, WorkspaceWithProjects } from './api';

export interface Session {
  user: User; projects: ProjectRef[]; reload: () => Promise<void>;
  /** The workspace the app is showing. */
  workspace: WorkspaceRef;
  /** Every workspace and its projects, for the general admin only; empty for everyone else. */
  workspaces: WorkspaceWithProjects[]; openWorkspace: (id: string, projectId?: string) => Promise<void>;
  /** The one project the app is showing. Null only when the user has no projects. */
  projectId: string | null; setProjectId: (id: string) => void;
}
export const SessionContext = createContext<Session | null>(null);
export function useSession(): Session {
  const s = useContext(SessionContext);
  if (!s) throw new Error('No session');
  return s;
}
