import 'dotenv/config';

export function required(name: string): string {
  const v = process.env[name];
  if (!v) throw new Error(`Missing environment variable ${name} (see .env.example)`);
  return v;
}

export function roleUrls() {
  return {
    superuserUrl: required('DATABASE_SUPERUSER_URL'),
    ownerUrl: required('DATABASE_OWNER_URL'),
    appUrl: required('DATABASE_APP_URL'),
    authUrl: required('DATABASE_AUTH_URL'),
    backupUrl: required('DATABASE_BACKUP_URL'),
    managementUrl: process.env.DATABASE_MANAGEMENT_URL || undefined,
  };
}
