'use client';

import Link from 'next/link';
import { useCan } from '@/components/access-provider';
import { ReadOnly } from '@/components/role-notice';
import { useState, useTransition } from 'react';
import { Field, FormError, FormSuccess } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import { formatEuro } from '@/core/money';
import type { LedgerAccount } from '@/services/ledger-accounts';
import type { Product } from '@/services/products';
import type { VatCode } from '@/services/vat-codes';
import { type ProductValues, saveProduct, setProductArchived } from './actions';

/** 10000 -> "100,00" */
const plainEuro = (cents: number) => formatEuro(cents).replace('EUR ', '');

export function ProductForm({ product, vatCodes, withVat, accounts, revenueWord }: { product?: Product; vatCodes: VatCode[]; withVat: boolean; accounts: LedgerAccount[]; revenueWord: string }) {
  const salesCodes = vatCodes.filter((c) => c.direction === 'sales');
  const revenue = accounts.filter((a) => a.type === 'revenue');
  const [v, setV] = useState<ProductValues>({
    name: product?.name ?? '',
    description: product?.description ?? '',
    unit: product?.unit ?? '',
    price: product ? plainEuro(product.unitPriceCents) : '',
    vatCodeId: product?.vatCodeId ?? salesCodes[0]?.id ?? '',
    revenueAccountId: product?.revenueAccountId ?? revenue[0]?.id ?? '',
  });
  const [archived, setArchived] = useState(product?.archived ?? false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const canSave = useCan()(product ? 'product.update' : 'product.create');
  const set = (k: keyof ProductValues) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) => setV((p) => ({ ...p, [k]: e.target.value }));

  function submit(e: React.FormEvent) {
    e.preventDefault();
    if (!canSave) return;
    setError(null);
    setSaved(null);
    start(async () => {
      const r = await saveProduct(product?.id ?? null, v);
      if (r && !r.ok) setError(r.error);
      else if (r?.ok) setSaved('Product opgeslagen.');
    });
  }

  function toggleArchive() {
    if (!product) return;
    start(async () => {
      const r = await setProductArchived(product.id, !archived);
      if (r.ok) setArchived(!archived);
      else setError(r.error);
    });
  }

  return (
    <form onSubmit={submit} className="flex max-w-3xl flex-col gap-8">
      <ReadOnly when={!canSave}>
      <div className="flex flex-wrap items-start gap-x-5 gap-y-4 border-t border-rule pt-5">
        <Field label="Naam" htmlFor="name" className="flex-[1_1_16rem] max-w-md"><Input id="name" value={v.name} onChange={set('name')} required /></Field>
        <Field label="Eenheid" htmlFor="unit" hint="Bijvoorbeeld uur of stuk." className="w-44"><Input id="unit" value={v.unit} onChange={set('unit')} /></Field>
        <Field label="Omschrijving" htmlFor="description" className="w-full max-w-[39rem]"><Textarea id="description" value={v.description} onChange={set('description')} /></Field>
      </div>
      <div className="flex flex-col gap-4 border-t border-rule pt-4">
        <h2 className="text-lg font-semibold">Prijs en boeking</h2>
        <div className="flex flex-wrap items-start gap-x-5 gap-y-4">
          <Field label="Prijs (EUR)" htmlFor="price" className="w-36"><Input id="price" className="text-right" value={v.price} onChange={set('price')} inputMode="decimal" placeholder="0,00" required /></Field>
          {withVat && (
            <Field label="Btw-code" htmlFor="vatCodeId" className="w-64 max-w-full">
              <NativeSelect id="vatCodeId" value={v.vatCodeId} onChange={set('vatCodeId')}>
                {salesCodes.map((c) => <option key={c.id} value={c.id}>{c.code} - {c.name}</option>)}
              </NativeSelect>
            </Field>
          )}
          <Field label={`${revenueWord}rekening`} htmlFor="revenueAccountId" className="w-64 max-w-full">
            <NativeSelect id="revenueAccountId" value={v.revenueAccountId} onChange={set('revenueAccountId')}>
              {revenue.map((a) => <option key={a.id} value={a.id}>{a.code} - {a.name}</option>)}
            </NativeSelect>
          </Field>
        </div>
      </div>
      </ReadOnly>
      <div className="flex flex-col gap-3 border-t border-rule pt-5">
        <FormError error={error} />
        <FormSuccess message={saved} />
        <div className="flex flex-wrap items-center gap-x-6 gap-y-2">
          {canSave && <Button type="submit" disabled={pending}>{product ? 'Product opslaan' : 'Product aanmaken'}</Button>}
          {product && canSave && <Button type="button" variant="link" className="px-0" disabled={pending} onClick={toggleArchive}>{archived ? 'Herstellen' : 'Archiveren'}</Button>}
          <Button variant="link" className="px-0" nativeButton={false} render={<Link href="/producten" />}>Terug naar producten</Button>
        </div>
        {archived && <p className="text-sm text-muted-foreground">Dit product is gearchiveerd.</p>}
      </div>
    </form>
  );
}
