'use client';

import { REMINDER_KIND_NAMES } from '@/core/payment-reminder';
import type { ReminderTemplate } from '@/services/payment-reminders';
import { TextEditor } from '../mailteksten/text-form';
import { restoreText, saveText } from './actions';

export function ReminderTextForm({ template, mayChange }: { template: ReminderTemplate; mayChange: boolean }) {
  const { kind, language } = template;
  return <TextEditor id={`${kind}-${language}`} title={REMINDER_KIND_NAMES[kind]} template={template} mayChange={mayChange} save={(text) => saveText({ kind, language, ...text })} restore={() => restoreText({ kind, language })} />;
}
