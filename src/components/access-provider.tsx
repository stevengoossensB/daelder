'use client';

import { createContext, use } from 'react';
import { type Action, type MembershipRole, canNow } from '@/services/permissions';

const RightsContext = createContext<{ role: MembershipRole; readOnly: boolean } | null>(null);

/** The role of the user and the state of the active administration, for leaving out what cannot be done. */
export function AccessProvider({ role, readOnly, children }: { role: MembershipRole; readOnly: boolean; children: React.ReactNode }) {
  return <RightsContext value={{ role, readOnly }}>{children}</RightsContext>;
}

/** Whether to show a button. Only for the screen: the services refuse by themselves (src/services/run.ts). */
export function useCan(): (action: Action) => boolean {
  const rights = use(RightsContext);
  return (action) => rights !== null && canNow(rights, action);
}

/** Whether nothing can be changed in the administration, whatever the role. */
export const useReadOnly = (): boolean => use(RightsContext)?.readOnly ?? false;
