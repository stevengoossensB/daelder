'use client';

import Link from 'next/link';
import { useCan } from '@/components/access-provider';
import { ReadOnly } from '@/components/role-notice';
import { useState, useTransition } from 'react';
import { Field, FieldSheet, FormError, FormSuccess } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { NativeSelect } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import { formatEuro } from '@/core/money';
import { codeLabel, selectableCodes } from '@/lib/vat-code-form';
import type { LedgerAccount } from '@/services/ledger-accounts';
import type { Product } from '@/services/products';
import type { VatCode } from '@/services/vat-codes';
import { type ProductValues, saveProduct, setProductArchived } from './actions';

/** 10000 -> "100,00" */
const plainEuro = (cents: number) => formatEuro(cents).replace('EUR ', '');

export function ProductForm({ product, vatCodes, withVat, accounts, revenueWord, numbered }: { /** New products get a number by themselves. */ numbered: boolean; product?: Product; vatCodes: VatCode[]; withVat: boolean; accounts: LedgerAccount[]; revenueWord: string }) {
  const salesCodes = selectableCodes(vatCodes, product?.vatCodeId).filter((c) => c.direction === 'sales');
  const revenue = accounts.filter((a) => a.type === 'revenue');
  const [v, setV] = useState<ProductValues>({
    name: product?.name ?? '',
    productNumber: product?.productNumber ?? '',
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
      <FieldSheet>
        <Field label="Naam" htmlFor="name" className="flex-[2_1_16rem]"><Input id="name" value={v.name} onChange={set('name')} required /></Field>
        <Field label="Productnummer" htmlFor="productNumber" className="flex-[1_1_9rem]" hint={numbered && !product ? 'Leeg: het volgende nummer.' : undefined}><Input id="productNumber" value={v.productNumber} onChange={set('productNumber')} maxLength={30} /></Field>
        <Field label="Eenheid" htmlFor="unit" className="flex-[1_1_11rem]" hint="Bijvoorbeeld uur of stuk."><Input id="unit" value={v.unit} onChange={set('unit')} /></Field>
        <Field label="Omschrijving" htmlFor="description" className="w-full" hint="Komt op de factuurregel. Met {maand} of {jaar} vult de factuurdatum de tekst aan, bijvoorbeeld: Hosting {maand}."><Textarea id="description" value={v.description} onChange={set('description')} /></Field>
      </FieldSheet>
      <div className="flex flex-col gap-3 border-t border-rule pt-4">
        <h2 className="text-lg font-semibold">Prijs en boeking</h2>
        <FieldSheet>
          <Field label="Prijs (EUR)" htmlFor="price" className="flex-[1_1_9rem]"><Input id="price" className="text-right" value={v.price} onChange={set('price')} inputMode="decimal" placeholder="0,00" required /></Field>
          {withVat && (
            <Field label="Btw-code" htmlFor="vatCodeId" className="flex-[1_1_14rem]">
              <NativeSelect id="vatCodeId" value={v.vatCodeId} onChange={set('vatCodeId')}>
                {salesCodes.map((c) => <option key={c.id} value={c.id}>{codeLabel(c)}</option>)}
              </NativeSelect>
            </Field>
          )}
          <Field label={`${revenueWord}rekening`} htmlFor="revenueAccountId" className="flex-[1_1_14rem]">
            <NativeSelect id="revenueAccountId" value={v.revenueAccountId} onChange={set('revenueAccountId')}>
              {revenue.map((a) => <option key={a.id} value={a.id}>{a.code} - {a.name}</option>)}
            </NativeSelect>
          </Field>
        </FieldSheet>
      </div>
      </ReadOnly>
      <div className="flex flex-col gap-3 border-t border-rule pt-5">
        <FormError error={error} />
        <FormSuccess message={saved} />
        <div className="flex flex-wrap items-center gap-2.5">
          {canSave && <Button type="submit" disabled={pending}>{product ? 'Product opslaan' : 'Product aanmaken'}</Button>}
          {product && canSave && <Button type="button" variant="outline" disabled={pending} onClick={toggleArchive}>{archived ? 'Herstellen' : 'Archiveren'}</Button>}
          <Button variant="link" className="px-0" nativeButton={false} render={<Link href="/producten" />}>Terug naar producten</Button>
        </div>
        {archived && <p className="text-sm text-muted-foreground">Dit product is gearchiveerd.</p>}
      </div>
    </form>
  );
}
