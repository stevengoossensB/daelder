'use client';

import { useState, useTransition } from 'react';
import { Field, FieldSheet, FormError, FormSuccess } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { Choice } from '@/components/ui/choice';
import { Input } from '@/components/ui/input';
import { fillPaymentLink, hasPaymentAmount, normalizePaymentLink, paymentLinkErrors } from '@/core/payment-link';
import type { Administration } from '@/services/administration';
import { saveInvoiceSettings } from './actions';
import { SettingsSection } from './section';

/** What an invoice shows besides the company details. */
export function InvoiceForm({ administration: a }: { administration: Administration }) {
  const [bic, setBic] = useState(a.bic ?? '');
  const [bankName, setBankName] = useState(a.bankName ?? '');
  const [paymentLink, setPaymentLink] = useState(a.paymentLink ?? '');
  const [paymentQr, setPaymentQr] = useState(a.paymentQr);
  const [customerNumberOnInvoice, setCustomerNumberOnInvoice] = useState(a.customerNumberOnInvoice);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [pending, start] = useTransition();

  const link = normalizePaymentLink(paymentLink);
  const linkError = link ? paymentLinkErrors(link)[0] : undefined;

  function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSaved(null);
    start(async () => {
      const r = await saveInvoiceSettings({ bic, bankName, paymentLink, paymentQr, customerNumberOnInvoice });
      if (r.ok) setSaved('Factuurinstellingen opgeslagen.');
      else setError(r.error);
    });
  }

  return (
    <SettingsSection title="Op de factuur" description="Geldt voor facturen die je hierna definitief maakt.">
      <form onSubmit={submit} className="flex flex-col gap-4">
        <div className="flex flex-col gap-2">
          <FieldSheet>
            <Field label="BIC" htmlFor="bic" className="flex-[1_1_10rem]"><Input id="bic" value={bic} onChange={(e) => setBic(e.target.value)} /></Field>
            <Field label="Naam van de bank" htmlFor="bankName" className="flex-[2_1_14rem]"><Input id="bankName" value={bankName} onChange={(e) => setBankName(e.target.value)} maxLength={100} /></Field>
          </FieldSheet>
          <p className="text-sm text-muted-foreground">Staan bij het IBAN op facturen aan klanten in een ander land. Die hebben ze soms nodig om te betalen.</p>
        </div>
        <div className="flex flex-col gap-2">
          <Field label="Betaallink" htmlFor="paymentLink">
            <Input id="paymentLink" inputMode="url" placeholder="https://" value={paymentLink} onChange={(e) => setPaymentLink(e.target.value)} aria-invalid={linkError ? true : undefined} aria-describedby={link ? 'paymentLink-hint paymentLink-result' : 'paymentLink-hint'} />
          </Field>
          <p id="paymentLink-hint" className="text-sm text-muted-foreground">Komt op elke factuur, zodat je klant online kan betalen.</p>
          {link && (
            <p id="paymentLink-result" data-testid="payment-link-result" className={`text-sm wrap-anywhere ${linkError ? 'text-destructive' : 'text-muted-foreground'}`}>
              {linkError ?? `Bijvoorbeeld: ${fillPaymentLink(link, { totalCents: 12100, number: '2026-0042' })}`}
            </p>
          )}
          {link && !linkError && !hasPaymentAmount(link) && <p data-testid="payment-link-same" className="text-sm">Zonder {'{bedrag}'} staat dezelfde link op elke factuur. Is de link voor één factuur, plak hem dan daar.</p>}
          <details className="text-sm text-muted-foreground">
            <summary className="w-fit cursor-pointer">Bedrag en factuurnummer in de link</summary>
            <p className="mt-1 wrap-anywhere">
              Daelder vult {'{bedrag}'} (1234.56), {'{bedrag_centen}'} (123456) en {'{factuurnummer}'} in, bijvoorbeeld https://betalen.example/{'{factuurnummer}'}?bedrag={'{bedrag}'}.
            </p>
          </details>
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="paymentQr" className="flex items-center gap-2">
            <Choice id="paymentQr" type="checkbox" className="size-4 shrink-0 accent-primary" checked={paymentQr} onChange={(e) => setPaymentQr(e.target.checked)} aria-describedby="paymentQr-hint" />
            QR-code om te betalen
          </label>
          <p id="paymentQr-hint" className="text-sm text-muted-foreground">
            Je klant scant de code met de bankapp. Niet elke bank ondersteunt dit, en bij een rekening van buiten de EER komt er geen code. Met een betaallink staat de code van die link op de factuur.
            {!a.iban && ' Vul ook je IBAN in bij Bedrijfsgegevens, anders komt er geen code op de factuur.'}
          </p>
        </div>
        <label htmlFor="customerNumberOnInvoice" className="flex items-center gap-2">
          <Choice id="customerNumberOnInvoice" type="checkbox" className="size-4 shrink-0 accent-primary" checked={customerNumberOnInvoice} onChange={(e) => setCustomerNumberOnInvoice(e.target.checked)} />
          Klantnummer, als de klant er een heeft
        </label>
        <div className="flex flex-col gap-3">
          <FormError error={error} />
          <FormSuccess message={saved} />
          <div><Button type="submit" variant="outline" disabled={pending}>Factuurinstellingen opslaan</Button></div>
        </div>
      </form>
    </SettingsSection>
  );
}
