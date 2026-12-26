'use client';

import { createContext, use } from 'react';
import { type Action, type MembershipRole, can } from '@/services/permissions';

const RoleContext = createContext<MembershipRole | null>(null);

/** The role of the user in the active administration, for leaving out what they may not do. */
export function AccessProvider({ role, children }: { role: MembershipRole; children: React.ReactNode }) {
  return <RoleContext value={role}>{children}</RoleContext>;
}

/** Whether to show a button. Only for the screen: the services refuse by themselves (src/services/run.ts). */
export function useCan(): (action: Action) => boolean {
  const role = use(RoleContext);
  return (action) => role !== null && can(role, action);
}
