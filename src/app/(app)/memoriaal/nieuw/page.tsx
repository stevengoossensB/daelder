import type { Metadata } from 'next';
import { PageHeader } from '@/components/form-bits';
import { RoleNotice } from '@/components/role-notice';
import { sessionCan } from '@/lib/session';
import { loadFormOptions } from '../form-data';
import { EntryForm } from '../entry-form';

export const metadata: Metadata = { title: 'Nieuwe memoriaalboeking' };

export default async function NieuwMemoriaalPage() {
  if (!(await sessionCan('manual_entry.create_draft'))) {
    return (
      <div>
        <PageHeader title="Nieuwe memoriaalboeking" />
        <RoleNotice back={{ href: '/memoriaal', label: 'Terug naar memoriaal' }} />
      </div>
    );
  }
  const [options, canPost] = await Promise.all([loadFormOptions(), sessionCan('manual_entry.post')]);
  return (
    <div className="max-w-6xl">
      <PageHeader title="Nieuwe memoriaalboeking" description={canPost ? 'Debet en credit moeten gelijk zijn. Bewaar eerst als concept; boek daarna definitief.' : 'Debet en credit moeten gelijk zijn. Bewaar als concept.'} />
      <EntryForm entry={null} options={options} />
    </div>
  );
}
