/**
 * Moving around the Files stack. Every folder is the same route (`/files?path=…`) pushed again, so the
 * back swipe walks up the way you came; the title menu jumps straight to an ancestor.
 */
import { router } from 'expo-router';
import { samePath } from './paths';

export function openFolder(path: string): void {
  router.push({ pathname: '/files', params: { path } });
}

export function openFile(path: string): void {
  router.push({ pathname: '/files/file', params: { path } });
}

interface StackRoute {
  name: string;
  params?: object;
}

/** The part of a stack navigation state this needs (react-navigation's getState()). */
export interface StackStateLike {
  index: number;
  routes: readonly StackRoute[];
}

function routePath(route: StackRoute): string | null {
  const p = (route.params as { path?: unknown } | undefined)?.path;
  return typeof p === 'string' && p ? p : null;
}

/**
 * Go to `target` (an ancestor folder, or null = "This PC"): back to it when it is already in the stack
 * (keeps the back history and the scroll position), otherwise replace this screen with it.
 */
export function goToFolder(target: string | null, state: StackStateLike | null | undefined): void {
  if (state) {
    for (let i = state.index - 1; i >= 0; i--) {
      const route = state.routes[i];
      if (route.name !== 'index') continue;
      const p = routePath(route);
      if ((target === null && p === null) || (target !== null && p !== null && samePath(p, target))) {
        router.dismiss(state.index - i);
        return;
      }
    }
  }
  router.replace(target === null ? '/files' : { pathname: '/files', params: { path: target } });
}
