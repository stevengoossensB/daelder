'use client';

import { useState } from 'react';
import type { Identity } from '@/components/auth/confirm-sign-in';
import { useCan } from '@/components/access-provider';
import { FormError, FormSuccess } from '@/components/form-bits';
import { RemoveIcon } from '@/components/icons';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/native-select';
import { type MembershipRole, ROLES, ROLE_DESCRIPTIONS, ROLE_NAMES } from '@/services/permissions';
import { ConfirmBox } from '../../toegang/confirm-box';
import { Row } from '../../toegang/row';
import { SettingsSection } from '../section';
import { changeMemberRoleAction, removeMemberAction } from './actions';
import { needsRecentSignIn, useConfirmIdentity } from './confirm-identity';

export interface MemberRow {
  userId: string;
  name: string;
  email: string;
  role: MembershipRole;
  since: string;
  isYou: boolean;
}

/** The change that waits for a yes, one at a time. */
type Asked = { kind: 'role'; userId: string; role: MembershipRole } | { kind: 'remove'; userId: string };

export function MembersSection({ administration, members, sessionId, identity: me }: { administration: { id: string; name: string }; members: MemberRow[]; sessionId: string; identity: Identity }) {
  const [asked, setAsked] = useState<Asked | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const identity = useConfirmIdentity(sessionId, me);
  // In a read-only administration access can still be taken away, but a role stays what it is.
  const mayChangeRole = useCan()('member.change_role');
  const busy = pending || identity.asking;
  const onlyOwner = members.filter((m) => m.role === 'owner').length < 2;

  function ask(next: Asked | null) {
    identity.cancel();
    setError(null);
    setDone(null);
    setAsked(next);
  }

  async function run(change: Asked, name: string): Promise<void> {
    setPending(true);
    setError(null);
    try {
      const r = change.kind === 'role' ? await changeMemberRoleAction(administration.id, change.userId, change.role) : await removeMemberAction(administration.id, change.userId);
      if (!r.ok) {
        if (needsRecentSignIn(r)) return identity.ask(() => run(change, name));
        setAsked(null);
        return setError(r.error);
      }
      // No longer an owner, or no longer here: a full load, so that nothing of the old rights stays on screen.
      if (r.data.self) return window.location.assign(change.kind === 'remove' ? '/administratie-kiezen' : '/');
      setAsked(null);
      setDone(change.kind === 'role' ? `${name} heeft nu de rol ${ROLE_NAMES[change.role]}.` : `${name} heeft geen toegang meer.`);
    } catch {
      setError('Dat is niet gelukt. Probeer het opnieuw.');
    } finally {
      setPending(false);
    }
  }

  return (
    <SettingsSection title="Personen" description={mayChangeRole ? 'Wil je iemand mede-eigenaar maken, wijzig dan de rol nadat die persoon de uitnodiging heeft geaccepteerd.' : undefined}>
      <div className="flex flex-col gap-3">
        <ul className="border-t border-rule">
          {members.map((m) => {
            const locked = m.role === 'owner' && onlyOwner;
            const change = asked?.userId === m.userId ? asked : null;
            return (
              <Row
                key={m.userId}
                testId="member-row"
                title={
                  <span className="flex flex-wrap items-center gap-2">
                    {m.name}
                    {m.isYou && <Badge variant="secondary">jij</Badge>}
                  </span>
                }
                facts={
                  <>
                    <span>{m.email}</span>
                    <span>Sinds {m.since}</span>
                  </>
                }
                action={
                  <div className="flex flex-wrap items-center gap-2.5">
                    {mayChangeRole ? (
                      <NativeSelect
                        aria-label={`Rol van ${m.name}`}
                        className="w-40"
                        value={change?.kind === 'role' ? change.role : m.role}
                        disabled={locked || busy}
                        onChange={(e) => {
                          const role = e.target.value as MembershipRole;
                          ask(role === m.role ? null : { kind: 'role', userId: m.userId, role });
                        }}
                      >
                        {ROLES.toReversed().map((role) => <option key={role} value={role}>{ROLE_NAMES[role]}</option>)}
                      </NativeSelect>
                    ) : (
                      <span>{ROLE_NAMES[m.role]}</span>
                    )}
                    <Button type="button" variant="remove" disabled={locked || busy} onClick={() => ask({ kind: 'remove', userId: m.userId })}>
                      <RemoveIcon className="size-4.5" /> Toegang intrekken
                    </Button>
                  </div>
                }
              >
                {change?.kind === 'role' && (
                  <ConfirmBox
                    testId="confirm-role"
                    question={`${m.isYou ? 'Jouw rol' : `De rol van ${m.name}`} voor ${administration.name} wijzigen van ${ROLE_NAMES[m.role]} naar ${ROLE_NAMES[change.role]}? ${ROLE_DESCRIPTIONS[change.role]}${m.isYou && change.role !== 'owner' ? ' Je kunt daarna zelf de toegang niet meer beheren.' : ''}`}
                    confirmLabel="Ja, rol wijzigen"
                    pending={busy}
                    onConfirm={() => void run(change, m.name)}
                    onCancel={() => ask(null)}
                  />
                )}
                {change?.kind === 'remove' && (
                  <ConfirmBox
                    testId="confirm-remove-member"
                    question={`${m.isYou ? 'Je eigen toegang' : `De toegang van ${m.name}`} tot ${administration.name} intrekken? Dat werkt direct, ook voor wie nu is ingelogd en voor gekoppelde apps. Wat al is geboekt, blijft staan.`}
                    confirmLabel="Ja, toegang intrekken"
                    pending={busy}
                    onConfirm={() => void run(change, m.name)}
                    onCancel={() => ask(null)}
                  />
                )}
              </Row>
            );
          })}
        </ul>
        {onlyOwner && mayChangeRole && <p className="text-sm text-muted-foreground">Er is altijd minstens één eigenaar. Maak eerst iemand anders eigenaar, dan kun je jezelf wijzigen.</p>}
        {identity.box}
        <FormError error={error} />
        <FormSuccess message={done} />
      </div>
    </SettingsSection>
  );
}
