/**
 * "This phone is no longer paired" signal. The HTTP client fires it on a 401 for an authenticated request,
 * the live socket on close code 4401 (device revoked). The PC session clears the token and the app returns to /welcome.
 * Both pass the token that was rejected, so a late 401 for an OLD pairing (a request still in flight when the user
 * re-paired) can't sign out the new one. No token = "whatever is paired now is invalid".
 */
type Listener = (token?: string) => void;
const listeners = new Set<Listener>();

export function onUnpaired(fn: Listener): () => void {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}

export function emitUnpaired(token?: string): void {
  for (const l of [...listeners]) l(token);
}
