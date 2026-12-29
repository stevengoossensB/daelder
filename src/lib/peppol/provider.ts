import type { PeppolEnvironment } from '@/core/belgium/peppol';

/**
 * What Daelder needs from a Peppol provider (docs/beslissingen-belgie.md BE67). Another provider is another file
 * next to ./peppyrus.ts and a line in ./index.ts; the services and screens know only this.
 */
export interface PeppolProvider {
  /** The company behind the key. */
  account(): Promise<PeppolAccount>;
  /** What this address receives on Peppol, or null when it is not there. */
  lookup(participantId: string): Promise<{ documentType: string; process: string }[] | null>;
  send(message: { sender: string; recipient: string; documentType: string; processType: string; content: Uint8Array }): Promise<DeliveryState>;
  delivery(messageId: string): Promise<DeliveryState>;
  /** What was sent to this address, whatever became of it. `complete` is false when there is more than was looked at. */
  sentTo(recipient: string): Promise<{ messageIds: string[]; complete: boolean }>;
  /** Messages that came in and were not confirmed yet, some at a time. */
  unconfirmed(): Promise<{ id: string; sender: string; documentType: string }[]>;
  /** The file itself, as it came or went. */
  content(messageId: string): Promise<Uint8Array<ArrayBuffer>>;
  /** Tells the provider that we keep the message ourselves. Doing it twice is no error. */
  confirm(messageId: string): Promise<void>;
}

export interface PeppolAccount {
  companyName: string | null;
  vatNumber: string | null;
  /** The address of the company on Peppol; null when it has none at this provider yet. */
  participantId: string | null;
  canSend: boolean;
  canReceive: boolean;
}

export interface DeliveryState {
  messageId: string;
  status: 'accepted' | 'sent' | 'failed';
  /** Why it failed, in the words of the provider. */
  reason: string | null;
}

/** A request that did not work, with a sentence for the user. */
export class PeppolProviderError extends Error {
  constructor(
    message: string,
    /** The provider certainly did nothing with the request. Otherwise a message may have gone out. */
    public readonly certain: boolean,
  ) {
    super(message);
  }
}

/** After this many errors that say nothing about one message, it is the connection. */
export const MAX_FAILURES = 3;
export const isConnectionFailure = (e: unknown) => !(e instanceof PeppolProviderError && e.certain);

export interface PeppolConnection {
  environment: PeppolEnvironment;
  apiKey: string;
}
