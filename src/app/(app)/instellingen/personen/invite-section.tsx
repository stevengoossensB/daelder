'use client';

import { useState } from 'react';
import { useCan } from '@/components/access-provider';
import { Field, FieldSheet, FormError, FormSuccess } from '@/components/form-bits';
import { RemoveIcon } from '@/components/icons';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Choice } from '@/components/ui/choice';
import { Input } from '@/components/ui/input';
import type { ErrorDetail } from '@/lib/action';
import { DEFAULT_INVITED_ROLE, INVITABLE_ROLES, type MembershipRole, ROLE_DESCRIPTIONS, ROLE_NAMES } from '@/services/permissions';
import { ConfirmBox } from '../../toegang/confirm-box';
import { Row } from '../../toegang/row';
import { SettingsSection } from '../section';
import { inviteMemberAction, revokeInvitationAction } from './actions';
import { needsRecentSignIn, useConfirmIdentity } from './confirm-identity';

export interface InvitationRow {
  id: string;
  name: string;
  email: string;
  role: MembershipRole;
  expiresOn: string;
  expired: boolean;
}

interface Made {
  id: string;
  name: string;
  url: string;
  expiresOn: string;
}

export function InviteSection({ administration, invitations, sessionId }: { administration: { id: string; name: string }; invitations: InvitationRow[]; sessionId: string }) {
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<MembershipRole>(DEFAULT_INVITED_ROLE);
  const [made, setMade] = useState<Made | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [details, setDetails] = useState<ErrorDetail[] | undefined>();
  const [pending, setPending] = useState(false);
  const [revoking, setRevoking] = useState<string | null>(null);
  const [revokeError, setRevokeError] = useState<string | null>(null);
  const mayInvite = useCan()('member.invite');
  const identity = useConfirmIdentity(sessionId);

  async function invite(values: { name: string; email: string; role: MembershipRole }): Promise<void> {
    setPending(true);
    setError(null);
    setDetails(undefined);
    setMade(null);
    setCopied(null);
    try {
      const r = await inviteMemberAction(administration.id, values);
      if (!r.ok) {
        if (needsRecentSignIn(r)) return identity.ask(() => invite(values));
        setDetails(r.details);
        return setError(r.error);
      }
      setMade({ ...r.data, name: values.name.trim() });
      setName('');
      setEmail('');
      setRole(DEFAULT_INVITED_ROLE);
    } catch {
      setError('Uitnodigen is niet gelukt. Probeer het opnieuw.');
    } finally {
      setPending(false);
    }
  }

  async function revoke(id: string) {
    setPending(true);
    setRevokeError(null);
    try {
      const r = await revokeInvitationAction(administration.id, id);
      if (!r.ok) return setRevokeError(r.error);
      setRevoking(null);
      // Its link does not work any more.
      if (made?.id === id) setMade(null);
    } catch {
      setRevokeError('Intrekken is niet gelukt. Probeer het opnieuw.');
    } finally {
      setPending(false);
    }
  }

  async function copy(url: string) {
    try {
      await navigator.clipboard.writeText(url);
      setCopied('Link gekopieerd.');
    } catch {
      setCopied('Kopiëren lukt hier niet. Selecteer de link en kopieer hem zelf.');
    }
  }

  return (
    <>
      {mayInvite && (
        <SettingsSection
          title="Iemand uitnodigen"
          description="Geef je iemand buiten je bedrijf toegang, bijvoorbeeld je boekhouder, dan kan een verwerkersovereenkomst nodig zijn."
        >
          <div className="flex flex-col gap-4">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                identity.cancel();
                void invite({ name, email, role });
              }}
              className="flex flex-col gap-4"
            >
              <FieldSheet>
                <Field label="Naam" htmlFor="invite-name" className="flex-[1_1_14rem]"><Input id="invite-name" value={name} onChange={(e) => setName(e.target.value)} maxLength={200} autoComplete="off" required /></Field>
                <Field label="E-mailadres" htmlFor="invite-email" className="flex-[1_1_14rem]"><Input id="invite-email" type="email" value={email} onChange={(e) => setEmail(e.target.value)} maxLength={320} autoComplete="off" required /></Field>
              </FieldSheet>
              <fieldset className="flex flex-col gap-1">
                <legend className="mb-1 text-sm font-medium">Rol</legend>
                {INVITABLE_ROLES.map((r) => (
                  <label key={r} className="flex min-h-11 items-start gap-3 py-1.5">
                    <Choice type="radio" name="role" value={r} checked={role === r} onChange={() => setRole(r)} className="mt-1 size-4 shrink-0 accent-primary" aria-describedby={`role-${r}`} aria-label={ROLE_NAMES[r]} />
                    <span className="flex flex-col">
                      <span className="font-semibold">{ROLE_NAMES[r]}</span>
                      <span id={`role-${r}`} className="text-sm text-muted-foreground">{ROLE_DESCRIPTIONS[r]}</span>
                    </span>
                  </label>
                ))}
              </fieldset>
              <div className="flex flex-col gap-3">
                <FormError error={error} details={details} />
                <div><Button type="submit" disabled={pending}>{pending ? 'Bezig...' : 'Uitnodigen'}</Button></div>
              </div>
            </form>
            {identity.box}
            {made && (
              <div className="flex flex-col gap-3 border-t border-rule pt-4" data-testid="invite-result">
                <p>
                  Uitnodiging van {made.name} voor {administration.name} gemaakt. De app verstuurt geen e-mail: stuur deze link zelf, en alleen aan deze persoon. Hij werkt één keer, tot en met {made.expiresOn}, en je ziet hem hierna niet meer.
                </p>
                <Input aria-label="Uitnodigingslink" value={made.url} readOnly onFocus={(e) => e.target.select()} />
                <div className="flex flex-wrap items-center gap-3">
                  <Button type="button" variant="outline" onClick={() => void copy(made.url)}>Link kopiëren</Button>
                  <FormSuccess message={copied} />
                </div>
              </div>
            )}
          </div>
        </SettingsSection>
      )}
      <SettingsSection title="Open uitnodigingen" description="Nog niet geaccepteerd.">
        <div className="flex flex-col gap-3">
          {invitations.length === 0 ? (
            <p className="text-sm text-muted-foreground">Er staan geen uitnodigingen open.</p>
          ) : (
            <ul className="border-t border-rule">
              {invitations.map((i) => (
                <Row
                  key={i.id}
                  testId="invitation-row"
                  title={
                    <span className="flex flex-wrap items-center gap-2">
                      {i.name}
                      {i.expired && <Badge variant="outline">Verlopen</Badge>}
                    </span>
                  }
                  facts={
                    <>
                      <span>{i.email}</span>
                      <span>{ROLE_NAMES[i.role]}</span>
                      <span>{i.expired ? 'Verlopen op' : 'Geldig tot en met'} {i.expiresOn}</span>
                    </>
                  }
                  action={
                    <Button type="button" variant="remove" size="sm" disabled={pending} onClick={() => setRevoking(i.id)}>
                      <RemoveIcon className="size-4.5" /> Intrekken
                    </Button>
                  }
                >
                  {revoking === i.id && (
                    <ConfirmBox
                      testId="confirm-revoke-invitation"
                      question={`Uitnodiging van ${i.name} voor ${administration.name} intrekken? De link werkt dan niet meer.`}
                      confirmLabel="Ja, uitnodiging intrekken"
                      pending={pending}
                      onConfirm={() => void revoke(i.id)}
                      onCancel={() => setRevoking(null)}
                    />
                  )}
                </Row>
              ))}
            </ul>
          )}
          <FormError error={revokeError} />
        </div>
      </SettingsSection>
    </>
  );
}
