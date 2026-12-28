import { Decrypter, Encrypter, generateX25519Identity, identityToRecipient } from 'age-encryption';

/**
 * The keys of encrypted backups (PLAN.md fase 19), in the format of age (https://age-encryption.org), so that a backup
 * can also be opened without Daelder. The server only knows the public key: it can make backups and not read them.
 */

/** The public keys in BACKUP_ENCRYPT_TO, separated by commas or spaces; empty when nothing is filled in. Throws on anything else. */
export async function recipientsFrom(value: string | undefined): Promise<string[]> {
  const parts = (value ?? '').split(/[\s,]+/).filter(Boolean);
  for (const part of parts) {
    if (/^AGE-SECRET-KEY-/i.test(part)) {
      throw new Error('BACKUP_ENCRYPT_TO holds a secret key. Fill in the public key, which starts with age1, and keep the secret key off this server.');
    }
    try {
      if (!part.startsWith('age1')) throw new Error();
      new Encrypter().addRecipient(part);
    } catch {
      throw new Error('BACKUP_ENCRYPT_TO is not a valid public key. It starts with age1; make one with `daelder backup-key`.');
    }
  }
  const recipients = [...new Set(parts)].sort();
  // Keys that are fine alone can still be refused together, such as a post-quantum key next to a classic one.
  if (recipients.length) {
    await encrypterFor(recipients).encrypt('test').catch((e: unknown) => {
      throw new Error('The keys in BACKUP_ENCRYPT_TO cannot be used together. Use keys of the same kind.', { cause: e });
    });
  }
  return recipients;
}

/** The secret keys in a key file: one on a line, lines with # are comments. */
export function identitiesFrom(text: string): string[] {
  const lines = text.split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
  if (!lines.length) throw new Error('There is no key in the key file.');
  for (const line of lines) {
    try {
      new Decrypter().addIdentity(line);
    } catch {
      throw new Error('The key file is not valid: a secret key starts with AGE-SECRET-KEY-1.');
    }
  }
  return lines;
}

/** A new pair: the file to keep somewhere else, as age-keygen writes it, and the public key for the server. */
export async function generateBackupKey(now = new Date()): Promise<{ recipient: string; file: string }> {
  const identity = await generateX25519Identity();
  const recipient = await identityToRecipient(identity);
  return { recipient, file: `# Opens the backups of Daelder. Without this file nobody can, also not you.\n# created: ${now.toISOString()}\n# public key: ${recipient}\n${identity}\n` };
}

export function encrypterFor(recipients: string[]): Encrypter {
  const encrypter = new Encrypter();
  for (const r of recipients) encrypter.addRecipient(r);
  return encrypter;
}

export function decrypterWith(identities: string[]): Decrypter {
  const decrypter = new Decrypter();
  for (const i of identities) decrypter.addIdentity(i);
  return decrypter;
}
