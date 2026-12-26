import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { allContacts, allLedgerAccounts, allVatCodes } from '@/lib/lookups';
import { requireSessionCtx } from '@/lib/session';
import { ServiceError } from '@/services/context';
import { getBookkeepingCountry } from '@/services/country';
import { getDocument } from '@/services/documents';
import { getPurchaseDocument } from '@/services/purchases';
import { getVatPeriod } from '@/services/vat-period';
import { FinalView } from './final-view';
import { Preview } from './preview';
import { ReviewEditor } from './review-editor';

export const metadata: Metadata = { title: 'Inkoopstuk' };

export default async function InkoopstukPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const ctx = await requireSessionCtx();
  const doc = await getPurchaseDocument(ctx, id).catch((e: unknown) => {
    if (e instanceof ServiceError && (e.code === 'not_found' || e.code === 'validation')) notFound();
    throw e;
  });
  const fileId = doc.previewDocumentId ?? doc.documentId;
  const file = fileId ? await getDocument(ctx, fileId) : null;
  const preview = file ? <Preview src={`/inkoop/${doc.id}/bestand`} mimeType={file.mimeType} filename={file.originalFilename} /> : null;

  if (doc.status !== 'draft') return <FinalView ctx={ctx} doc={doc} preview={preview} />;

  const [contacts, accounts, vatCodes, country, vatPeriod] = await Promise.all([allContacts(ctx), allLedgerAccounts(ctx), allVatCodes(ctx), getBookkeepingCountry(ctx), getVatPeriod(ctx)]);
  // The Belgian chart has its fixed assets in class 2 and 416000 as its counterpart of 1190.
  const fixedAssets = country === 'BE' ? '2' : '0';
  const otherReceivable = country === 'BE' ? '416000' : '1190';
  const categoryAccounts = accounts.filter((a) => !a.archived && ((a.type === 'expense' && !a.systemRole) || (a.type === 'asset' && !a.systemRole && a.code.startsWith(fixedAssets)) || a.code === otherReceivable));
  const purchaseCodes = vatCodes.filter((c) => c.direction === 'purchase' && !c.archived);
  return (
    <ReviewEditor
      country={country}
      key={doc.id}
      doc={doc}
      contacts={contacts.map((c) => ({ id: c.id, companyName: c.companyName }))}
      accounts={categoryAccounts}
      vatCodes={purchaseCodes}
      withVat={vatPeriod !== 'none'}
      preview={preview}
    />
  );
}
