import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { PageHeader } from '@/components/form-bits';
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
  // A person who is archived by now and owed nothing is not in the list, but the entry still names them.
  if (options.people) {
    const known = new Set(options.people.map((p) => p.id));
    for (const contactId of new Set(entry.lines.flatMap((l) => (l.contactId && !known.has(l.contactId) ? [l.contactId] : [])))) {
      options.people.push({ id: contactId, label: (await getContact(ctx, contactId)).companyName });
    }
  }
  return (
    <div className="max-w-6xl">
      <PageHeader title={entry.status === 'posted' ? `Memoriaalboeking ${entry.entryNo ?? ''}` : 'Memoriaalboeking (concept)'} description={entry.description} />
      <EntryForm entry={entry} options={options} />
    </div>
  );
}
