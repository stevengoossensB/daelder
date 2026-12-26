/**
 * The active administration belongs to the session, so all tabs share it. A tab that is still open on another one must
 * not change anything there, and must not show a page of the one under the menu of the other: Next.js keeps the layout
 * when somebody clicks on, and pages for the back button. So a loaded document belongs to one administration for as long
 * as it lives: the first one its layout shows (`shownAdministration`). The browser sends that along with every page and
 * server action it asks for (instrumentation-client.ts), and `requireSessionCtx` and `requireActionCtx` compare. Going to
 * another administration therefore loads the app again (`openApp`).
 */
export const ADMINISTRATION_HEADER = 'x-shown-administration';

/** Attributes for the element around everything that is about one administration. */
export const shownAdministration = (id: string) => ({ 'data-shown-administration': id });

declare global {
  interface Window {
    /** On window, because the code that keeps it and the screens that ask for it are loaded apart. */
    documentAdministration?: string;
  }
}

/**
 * The administration this document belongs to. Kept once known: the screen to choose an administration and an error page
 * show none, but Back leads into the app again.
 */
export function documentAdministration(): string | undefined {
  window.documentAdministration ??= document.querySelector<HTMLElement>('[data-shown-administration]')?.dataset.shownAdministration;
  return window.documentAdministration;
}

/** Opens the app after signing in or choosing an administration; loads it again when this document already belongs to one. */
export function openApp(router: { push: (href: string) => void; refresh: () => void }): void {
  // eslint-disable-next-line @next/next/no-location-assign-relative-destination
  if (documentAdministration()) return window.location.assign('/');
  router.push('/');
  router.refresh();
}

/** The init of a request of the browser, with the administration of the document when Next.js asks for a page or a server action. */
export function withShownAdministration(init: RequestInit | undefined, shown: string | undefined): RequestInit | undefined {
  if (!init?.headers || !shown) return init;
  const headers = new Headers(init.headers);
  if (!headers.has('next-action') && !headers.has('rsc')) return init;
  headers.set(ADMINISTRATION_HEADER, shown);
  return { ...init, headers };
}
