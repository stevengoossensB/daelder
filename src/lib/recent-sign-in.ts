/** Connecting an app starts with a sign-in of at most this long ago, which leaves time to read the question. */
export const CONNECT_SIGN_IN_SECONDS = 5 * 60;

/** Adding or removing a passkey and allowing an app asks for a sign-in of at most this long ago. */
export const RECENT_SIGN_IN_SECONDS = 10 * 60;

export function signedInRecently(session: { createdAt: Date }, now = Date.now()): boolean {
  return now - session.createdAt.getTime() < RECENT_SIGN_IN_SECONDS * 1000;
}
