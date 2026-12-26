import { handleAuthRequest } from '@/lib/auth-http';

// OAuth discovery documents (RFC 9728 / RFC 8414) live at the origin root; Better Auth serves them.
export const dynamic = 'force-dynamic';

export { handleAuthRequest as GET };
