import { documentAdministration, withShownAdministration } from '@/lib/shown-administration';

// Next.js has no hook to add something to its requests, and calls window.fetch for them. When that changes the
// header is missing and the server refuses every change (requireActionCtx), which the e2e tests notice at once.
const original = window.fetch;
window.fetch = (input, init) => original.call(window, input, withShownAdministration(init, documentAdministration()));
