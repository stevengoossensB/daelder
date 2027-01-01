import type { Metadata } from 'next';
import Link from 'next/link';
import { PageHeader } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { directCodeRefusal } from '@/core/bank-booking';
import { hasPrivateBooking } from '@/core/legal-form-profiles';
import { allLedgerAccounts, allVatCodes } from '@/lib/lookups';
import { requireSessionCtx, sessionCan } from '@/lib/session';
import { listBookingRules } from '@/services/bank';
import { getLegalFormProfile } from '@/services/legal-form';
import { listPartners } from '@/services/partners';
import { listRuleSuggestions } from '@/services/rule-suggestions';
import { getVatPeriod } from '@/services/vat-period';
import { RulesManager } from './rules-manager';

export const metadata: Metadata = { title: 'Boekingsregels' };

export default async function RegelsPage() {
  const ctx = await requireSessionCtx();
  const [rules, ledger, vatCodes, profile, vatPeriod, partners, suggestions] = await Promise.all([listBookingRules(ctx), allLedgerAccounts(ctx), allVatCodes(ctx, true), getLegalFormProfile(ctx), getVatPeriod(ctx), listPartners(ctx), listRuleSuggestions(ctx)]);
  const canConfirm = await sessionCan('bank_transaction.confirm_proposals');
  return (
    <div className="flex max-w-5xl flex-col">
      <PageHeader
        title="Boekingsregels"
        description={`Een regel vult een voorstel in voor een transactie; de eerste passende regel (laagste volgnummer) wint.${canConfirm ? ' Je bevestigt het voorstel zelf, of alles in één keer op de bankpagina.' : ''}`}
        actions={<Button variant="link" className="px-0" nativeButton={false} render={<Link href="/bank" />}>Terug naar bank</Button>}
      />
      <RulesManager
        rules={rules.items}
        suggestions={suggestions.items}
        privateLabel={profile.words.private}
        withVat={vatPeriod !== 'none'}
        canBookPrivate={hasPrivateBooking(profile)}
        partners={partners.items.map((p) => ({ id: p.id, name: p.name }))}
        ledgerAccounts={ledger.filter((a) => !a.archived && !(a.systemRole && ['debtors', 'creditors', 'vat_payable', 'vat_receivable', 'advances_payable'].includes(a.systemRole))).map((a) => ({ id: a.id, code: a.code, name: a.name }))}
        vatCodes={vatCodes.map((v) => ({ id: v.id, code: v.code, name: v.name, archived: v.archived, refusal: directCodeRefusal(v, 'any') }))}
      />
    </div>
  );
}
