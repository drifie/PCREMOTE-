/**
 * Hand-off from the folder picker (new/folder) back to the New Session sheet (new/index): the picker calls
 * pickFolder(path) and goes back; the sheet reads it with usePickedFolder(fn). Same pattern as prompts/picked.ts.
 */
import { useEffect, useEffectEvent } from 'react';

let picked: string | null = null;
const listeners = new Set<() => void>();

export function pickFolder(path: string): void {
  picked = path;
  for (const l of [...listeners]) l();
}

/** The last picked folder (cleared once taken). */
export function takePickedFolder(): string | null {
  const p = picked;
  picked = null;
  return p;
}

/** Call `fn` with each folder picked while mounted (and with one picked just before mounting). Takes it. */
export function usePickedFolder(fn: (path: string) => void): void {
  const onPicked = useEffectEvent(fn);
  useEffect(() => {
    const take = () => {
      const p = takePickedFolder();
      if (p) onPicked(p);
    };
    take();
    listeners.add(take);
    return () => {
      listeners.delete(take);
    };
  }, []);
}
