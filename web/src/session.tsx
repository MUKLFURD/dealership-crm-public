import { createContext, useContext } from 'react';
import type { ProjectRef, User } from './api';

export interface Session {
  user: User; projects: ProjectRef[]; reload: () => Promise<void>;
  /** The one project the app is showing. Null only when the user has no projects. */
  projectId: string | null; setProjectId: (id: string) => void;
}
export const SessionContext = createContext<Session | null>(null);
export function useSession(): Session {
  const s = useContext(SessionContext);
  if (!s) throw new Error('No session');
  return s;
}
