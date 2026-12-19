/**
 * Opens a deep-link destination the way iOS apps do for a notification tap: whatever is on top (a sheet, a viewer,
 * another chat) is dismissed back to the tabs, the right tab is selected, and a chat / folder is pushed on top of it
 * so Back leads to its natural parent (Sessions, This PC).
 */
import { router as expoRouter } from 'expo-router';
import type { DeepLinkTarget } from './parse';

type Nav = Pick<typeof expoRouter, 'dismissTo' | 'push' | 'dismissAll'>;

/** Where the app is now: the pathname, and whether the focused stack has screens to pop (useCanDismiss). */
export interface Here {
  pathname: string;
  canDismiss: boolean;
}

/** null: done. A pathname: call openTarget again with the same target once the app shows that pathname (step 2). */
export type OpenResult = string | null;

/** The Files tab's stack: This PC (/files), folders (/files?path=…), file details (/files/file?path=…). */
const inFilesStack = (pathname: string) => pathname === '/files' || pathname.startsWith('/files/');

/**
 * Inside the Files stack: back to a bare This PC. Every folder is the same route ('index' with another ?path=), so
 * dismissTo('/files') alone would only swap the params of the folder on top and leave the older folders behind it.
 * dismissAll pops the Files stack to its root; dismissTo then clears a ?path= on that root.
 */
function backToThisPc(here: Here, router: Nav) {
  if (here.canDismiss) router.dismissAll();
  router.dismissTo('/files');
}

/** `here` is where the app is now (skips the work when the destination is already showing). */
export function openTarget(target: DeepLinkTarget, here: Here, router: Nav = expoRouter): OpenResult {
  const { pathname } = here;
  switch (target.kind) {
    case 'tab':
      if (target.tab === 'files') {
        // From another tab: like a folder link, switch first and finish once the Files stack is showing.
        if (!inFilesStack(pathname)) {
          router.dismissTo('/files');
          return '/files';
        }
        backToThisPc(here, router); // also from a folder or a file's details (same pathname, other ?path=)
        return null;
      }
      if (pathname !== `/${target.tab}`) router.dismissTo(`/${target.tab}`);
      return null;
    case 'session':
      // The chats live in the root stack, which is always mounted: both steps can be queued at once.
      if (pathname === `/session/${target.id}`) return null;
      router.dismissTo('/claude');
      router.push({ pathname: '/session/[id]', params: { id: target.id } });
      return null;
    case 'folder':
      // Folders live in the Files tab's own stack, which only exists once the tab has been shown: a push queued
      // together with the tab switch would become the stack's root (no Back to This PC). Switch first, push next.
      if (!inFilesStack(pathname)) {
        router.dismissTo('/files');
        return '/files';
      }
      backToThisPc(here, router); // a deeper folder → back to This PC first
      router.push({ pathname: '/files', params: { path: target.path } });
      return null;
  }
}
