/** Mock mode: EXPO_PUBLIC_MOCK=1 (web screenshots, demos) — the app runs on every section's mocks, no PC. */
export function isMockMode(): boolean {
  return process.env.EXPO_PUBLIC_MOCK === '1';
}
