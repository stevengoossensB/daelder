/** Reading one folder of a mailbox and moving mails to another (docs/beslissingen-belgie.md BE72). Nothing is ever deleted or marked. */
export interface Mailbox {
  /** The mails in the folder that are not in `known`, oldest first. */
  list(known: { has(id: string): boolean }, max: number): Promise<string[]>;
  /** The whole mail as it is sent, or null when it is bigger than MAX_MAIL_BYTES. */
  raw(id: string): Promise<Uint8Array | null>;
  /** To the folder for processed mail. A mail that is not there any more is no error. */
  move(id: string): Promise<void>;
  close(): void;
}

/** The mailbox does not answer as it should, with a sentence for the user. */
export class MailboxError extends Error {
  constructor(
    message: string,
    /** Only about this mail: the others can still be read. */
    public readonly oneMail = false,
  ) {
    super(message);
  }
}

/** Office 365 and Gmail take mails of 25 MB; the encoding of attachments makes them a third bigger. */
export const MAX_MAIL_BYTES = 45 * 1024 * 1024;
export const MAILBOX_TIMEOUT_MS = 60_000;
