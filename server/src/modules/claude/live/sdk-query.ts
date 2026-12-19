import type { QueryFn } from './types.ts';

/** True inside the node:test runner (child process or `--test-isolation=none`). */
export function underNodeTest(): boolean {
  return !!process.env.NODE_TEST_CONTEXT || process.execArgv.some((a) => a === '--test' || a.startsWith('--test-'));
}

/**
 * Legacy Claude SDK entry point. This server is wired to OpenCode instead; keeping this stub means
 * any old code path fails clearly instead of trying to load an uninstalled SDK.
 */
export const sdkQuery: QueryFn = async () => {
  if (underNodeTest()) {
    throw new Error('Real Claude sessions are disabled under node --test; inject a fake query');
  }
  throw new Error('Claude Agent SDK is no longer bundled; use the OpenCode backend');
};
