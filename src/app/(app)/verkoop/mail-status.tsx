import { Badge } from '@/components/ui/badge';
import { MAIL_STATUS_NAMES, type MailStatus } from '@/core/invoice-mail';

const VARIANTS = { sending: 'outline', sent: 'secondary', failed: 'destructive', unknown: 'destructive' } as const;

export function MailStatusBadge({ status }: { status: MailStatus }) {
  return <Badge variant={VARIANTS[status]}>{MAIL_STATUS_NAMES[status]}</Badge>;
}
