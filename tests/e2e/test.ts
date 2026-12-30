import { randomInt } from 'node:crypto';
import { test as base } from '@playwright/test';

export * from '@playwright/test';

/**
 * Every test comes from an address of its own, as people do. Otherwise the whole run counts as one visitor, and meets
 * the limits on signing in. The server under test trusts this header from this computer (playwright.config.ts).
 */
export const test = base.extend({
  // eslint-disable-next-line no-empty-pattern
  extraHTTPHeaders: async ({}, provide) => provide({ 'x-forwarded-for': `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}` }),
});
