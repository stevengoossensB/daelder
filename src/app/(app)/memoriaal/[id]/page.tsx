import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { PageHeader } from '@/components/form-bits';
import { customerLabel } from '@/lib/customer-label';
import { requireSessionCtx } from '@/lib/session';
import { getContact } from '@/services/contacts';
import { ServiceError } from '@/services/context';
import { getManualEntry } from '@/services/manual-entries';
import { EntryForm } from '../entry-form';
import { loadFormOptions } from '../form-data';

export const metadata: Metadata = { title: 'Memoriaalboeking' };

export default async function MemoriaalDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await requireSessionCtx();
  const entry = await getManualEntry(ctx, id).catch((e: unknown) => {
    if (e instanceof ServiceError && (e.code === 'not_found' || e.code === 'validation')) notFound();
    throw e;
  });
  const options = await loadFormOptions();
  // A contact who is archived by now, or no customer any more, is not in the list, but the entry still names them.
  const asksCustomer = new Set(options.vatCodes.filter((c) => c.needsCustomer).map((c) => c.id));
  for (const l of entry.lines) {
    const list = l.vatCodeId && asksCustomer.has(l.vatCodeId) ? options.customers : options.people;
    if (!l.contactId || !list || list.some((c) => c.id === l.contactId)) continue;
    const contact = await getContact(ctx, l.contactId);
    list.push({ id: l.contactId, label: list === options.customers ? customerLabel(contact) : contact.companyName });
  }
  return (
    <div className="max-w-6xl">
      <PageHeader title={entry.status === 'posted' ? `Memoriaalboeking ${entry.entryNo ?? ''}` : 'Memoriaalboeking (concept)'} description={entry.description} />
      <EntryForm entry={entry} options={options} />
    </div>
  );
}
