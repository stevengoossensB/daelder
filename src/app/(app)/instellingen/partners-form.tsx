'use client';

import { useState, useTransition } from 'react';
import { FormError, FormSuccess } from '@/components/form-bits';
import { PartnerFields, type PartnerRow } from '@/components/partner-fields';
import { Button } from '@/components/ui/button';
import type { Partner } from '@/services/partners';
import { savePartners } from './actions';
import { SettingsSection } from './section';

const toRows = (partners: Partner[]): PartnerRow[] => partners.map((p) => ({ key: p.id, id: p.id, name: p.name, percentage: p.profitSharePercentage }));

export function PartnersForm({ partners }: { partners: Partner[] }) {
  const [rows, setRows] = useState(() => toRows(partners));
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSaved(null);
    start(async () => {
      const r = await savePartners(rows.map(({ id, name, percentage }) => ({ id, name, percentage })));
      if (!r.ok) return setError(r.error);
      setRows(toRows(r.data));
      setSaved('Vennoten opgeslagen.');
    });
  }

  return (
    <SettingsSection
      title="Vennoten"
      description="Een vennoot kun je niet verwijderen: zijn of haar rekeningen staan in de boekhouding. Is iemand uitgetreden, zet het aandeel dan op 0%. Nieuwe percentages gelden alleen voor jaren die nog niet zijn afgesloten."
    >
      <form onSubmit={submit} noValidate className="flex flex-col gap-4" data-testid="partners-form">
        {/* Only a row that is not saved yet can be taken away again. */}
        <PartnerFields rows={rows} onChange={setRows} canRemove={(r) => r.id === undefined} />
        <FormError error={error} />
        <FormSuccess message={saved} />
        <div>
          <Button type="submit" disabled={pending}>{pending ? 'Bezig met opslaan...' : 'Vennoten opslaan'}</Button>
        </div>
      </form>
    </SettingsSection>
  );
}
