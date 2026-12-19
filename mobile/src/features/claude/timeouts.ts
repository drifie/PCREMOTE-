/**
 * Request timeouts for calls the PC answers only once Claude Code is up. The server waits up to 60 s for the SDK's
 * init message (session-manager DEFAULT_START_TIMEOUT_MS) before it gives up with 504 start_timeout, so the phone
 * must wait longer than that — the 15 s default would give up while the session is still starting on the PC.
 */
export const CLAUDE_START_TIMEOUT_MS = 75_000;
