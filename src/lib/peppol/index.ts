import { peppyrus } from './peppyrus';
import type { PeppolConnection, PeppolProvider } from './provider';

export * from './provider';

export const PEPPOL_PROVIDERS = ['peppyrus'] as const;
export type PeppolProviderName = (typeof PEPPOL_PROVIDERS)[number];
export const PEPPOL_PROVIDER_NAMES: Record<PeppolProviderName, string> = { peppyrus: 'Peppyrus' };

const CONNECT: Record<PeppolProviderName, (c: PeppolConnection) => PeppolProvider> = { peppyrus };
export const peppolProvider = (name: PeppolProviderName, connection: PeppolConnection): PeppolProvider => CONNECT[name](connection);
