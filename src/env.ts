import { z } from 'zod';

/** Apart, because the management link needs the files and gets none of the app's secrets (scripts/management.ts). */
const storageSchema = z.object({
  STORAGE_DRIVER: z.enum(['local', 's3']).default('local'),
  STORAGE_DIR: z.string().default('./storage'),
  S3_ENDPOINT: z.url().optional(),
  S3_REGION: z.string().default('auto'),
  S3_BUCKET: z.string().optional(),
  S3_ACCESS_KEY_ID: z.string().optional(),
  S3_SECRET_ACCESS_KEY: z.string().optional(),
});

export const storageEnv = () => storageSchema.parse(process.env);

/** `SMTP_URL=` in an .env file means that it is not there. */
const optional = <T extends z.ZodType>(type: T) => z.preprocess((v) => (v === '' ? undefined : v), type.optional());

const schema = z.object({
  ...storageSchema.shape,
  DATABASE_APP_URL: z.string().min(1),
  DATABASE_AUTH_URL: z.string().min(1),
  DATABASE_OWNER_URL: z.string().optional(),
  APP_URL: z.url(),
  /** Where the server reaches itself, when that differs from APP_URL (Docker port mapping). */
  INTERNAL_APP_URL: z.url().optional(),
  /** Where somebody can go when their administration is read-only; without it the app shows no link. */
  READ_ONLY_HELP_URL: z.url({ protocol: /^https?$/ }).optional(),
  BETTER_AUTH_SECRET: z.string().min(32),
  /** Sending mail. Without these two there is none, and signing in works with a passkey only (src/lib/mail.ts). */
  SMTP_URL: optional(z.url({ protocol: /^smtps?$/ })),
  MAIL_FROM: optional(z.string().max(320).regex(/^[^\r\n]*@[^\r\n]+$/)),
  /** A mail server and sender of their own for mailing invoices; without them invoices go through the two above. */
  INVOICE_SMTP_URL: optional(z.url({ protocol: /^smtps?$/ })),
  INVOICE_MAIL_FROM: optional(z.string().max(320).regex(/^[^\r\n]*@[^\r\n]+$/)),
  /** Mails about invoices per administration in 24 hours; 0 turns mailing invoices off. */
  INVOICE_MAILS_PER_DAY: z.preprocess((v) => (v === '' ? undefined : v), z.coerce.number().int().min(0).max(100_000).default(50)),
  /** The app registration at Microsoft, so that an owner can connect Office 365 (src/lib/microsoft-mail.ts, BE68). */
  MICROSOFT_CLIENT_ID: optional(z.string().regex(/^[\w-]+$/)),
  MICROSOFT_CLIENT_SECRET: optional(z.string()),
  /** One organisation, or every organisation with Office 365. */
  MICROSOFT_TENANT_ID: z.preprocess((v) => (v === '' ? undefined : v), z.string().regex(/^[\w.-]+$/).default('organizations')),
  /** Development and tests: mails go to this folder and are not sent. */
  MAIL_DIR: optional(z.string()),
}).refine((e) => !e.SMTP_URL === !e.MAIL_FROM, { message: 'Set both SMTP_URL and MAIL_FROM, or neither', path: ['MAIL_FROM'] })
  .refine((e) => !e.INVOICE_SMTP_URL === !e.INVOICE_MAIL_FROM, { message: 'Set both INVOICE_SMTP_URL and INVOICE_MAIL_FROM, or neither', path: ['INVOICE_MAIL_FROM'] })
  .refine((e) => !e.MICROSOFT_CLIENT_ID === !e.MICROSOFT_CLIENT_SECRET, { message: 'Set both MICROSOFT_CLIENT_ID and MICROSOFT_CLIENT_SECRET, or neither', path: ['MICROSOFT_CLIENT_SECRET'] })
  // It would leave codes and links that open an account on the disk.
  .refine((e) => !e.MAIL_DIR || process.env.NODE_ENV !== 'production', { message: 'MAIL_DIR is for development and tests; use SMTP_URL', path: ['MAIL_DIR'] });

export type Env = z.infer<typeof schema>;

let cached: Env | undefined;

/** Server environment, validated on first use. */
export function env(): Env {
  cached ??= schema.parse(process.env);
  return cached;
}

/** Tests only: read the environment again, after pointing it at another database. */
export function resetEnvForTests(): void {
  cached = undefined;
}
