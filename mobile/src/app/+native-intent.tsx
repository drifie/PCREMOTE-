// CORE — every URL the OS opens the app with (Bark notification taps: pcremote://claude/session/<id>, pcremote://pc,
// pcremote://files?path=…) is checked and queued here; DeepLinkGate opens it once the app is paired and unlocked.
// Imports only the pure link modules so the launch path stays light.
export { redirectSystemPath } from '@/core/links/intent';
