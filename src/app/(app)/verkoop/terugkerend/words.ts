import type { RecurringInvoice } from '@/services/recurring-invoices';

export const everyMonths = (n: number) => (n === 1 ? 'Elke maand' : n === 3 ? 'Elk kwartaal' : n === 12 ? 'Elk jaar' : `Elke ${n} maanden`);

export const statusLabel = (r: Pick<RecurringInvoice, 'status' | 'ended'>) => (r.status === 'stopped' ? 'Gestopt' : r.ended ? 'Afgelopen' : r.status === 'paused' ? 'Gepauzeerd' : 'Loopt');
