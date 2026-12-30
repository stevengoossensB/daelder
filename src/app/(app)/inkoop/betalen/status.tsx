import { Badge } from '@/components/ui/badge';
import type { PaymentFileView } from '@/services/payment-files';

const NAMES: Record<PaymentFileView['status'], string> = { open: 'Nog niet geboekt', partly_booked: 'Deels geboekt', booked: 'Geboekt', withdrawn: 'Ingetrokken' };

export function PaymentFileBadge({ status }: { status: PaymentFileView['status'] }) {
  return <Badge variant="outline" data-testid="payment-file-status">{NAMES[status]}</Badge>;
}
