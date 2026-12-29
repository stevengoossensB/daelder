'use client';

import { useState, useTransition } from 'react';
import { Field, FieldSheet, FormError, FormSuccess } from '@/components/form-bits';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { MAIL_KIND_NAMES, MAX_BODY, MAX_SUBJECT, type MailText } from '@/core/invoice-mail';
import type { ActionResult } from '@/lib/action';
import type { MailTemplate } from '@/services/invoice-mails';
import { SettingsSection } from '../section';
import { restoreText, saveText } from './actions';

/** The text of one kind of mail in one language. */
export function TextForm({ template, mayChange }: { template: MailTemplate; mayChange: boolean }) {
  const { kind, language } = template;
  return <TextEditor id={`${kind}-${language}`} title={MAIL_KIND_NAMES[kind]} template={template} mayChange={mayChange} save={(text) => saveText({ kind, language, ...text })} restore={() => restoreText({ kind, language })} />;
}

type StoredText = MailText & { isDefault: boolean };

/** A subject and a text of one's own, with the standard text to go back to. */
export function TextEditor<T extends StoredText>({ id, title, template, mayChange, save, restore }: { id: string; title: string; template: T; mayChange: boolean; save: (text: MailText) => Promise<ActionResult<T>>; restore: () => Promise<ActionResult<T>> }) {
  const [subject, setSubject] = useState(template.subject);
  const [body, setBody] = useState(template.body);
  const [isDefault, setIsDefault] = useState(template.isDefault);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function run(change: () => Promise<ActionResult<T>>, message: string) {
    setError(null);
    setDone(null);
    start(async () => {
      const r = await change();
      if (!r.ok) return setError(r.error);
      setSubject(r.data.subject);
      setBody(r.data.body);
      setIsDefault(r.data.isDefault);
      setDone(message);
    });
  }

  return (
    <SettingsSection title={title}>
      <form
        className="flex flex-col gap-4"
        data-testid={`text-${id}`}
        onSubmit={(e) => {
          e.preventDefault();
          run(() => save({ subject, body }), 'Tekst opgeslagen.');
        }}
      >
        <FieldSheet>
          <Field label="Onderwerp" htmlFor={`${id}-subject`} className="w-full"><Input id={`${id}-subject`} required maxLength={MAX_SUBJECT} disabled={!mayChange} value={subject} onChange={(e) => setSubject(e.target.value)} /></Field>
          <Field label="Tekst" htmlFor={`${id}-body`} className="w-full"><Textarea id={`${id}-body`} required maxLength={MAX_BODY} disabled={!mayChange} value={body} onChange={(e) => setBody(e.target.value)} /></Field>
        </FieldSheet>
        {mayChange && (
          <>
            <FormError error={error} />
            <FormSuccess message={done} />
            <div className="flex flex-wrap items-center gap-2.5">
              <Button type="submit" variant="outline" disabled={pending}>Tekst opslaan</Button>
              {!isDefault && <Button type="button" variant="link" className="px-0" disabled={pending} onClick={() => run(restore, 'De standaardtekst staat terug.')}>Standaardtekst terugzetten</Button>}
            </div>
          </>
        )}
      </form>
    </SettingsSection>
  );
}
