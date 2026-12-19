/**
 * Hand-off from the Saved Prompts picker (new/prompts) to the New Session sheet (new/index, Wave C):
 * the picker calls pickPrompt(p) and goes back; New Session reads it with usePickedPrompt(fn) / takePickedPrompt().
 */
import { useEffect, useEffectEvent } from 'react';
import type { Prompt } from '../types';

let picked: Prompt | null = null;
const listeners = new Set<(p: Prompt) => void>();

export function pickPrompt(p: Prompt): void {
  picked = p;
  for (const l of [...listeners]) l(p);
}

/** The last picked prompt (cleared once taken). */
export function takePickedPrompt(): Prompt | null {
  const p = picked;
  picked = null;
  return p;
}

/** Call `fn` with each prompt picked while mounted (and with one picked just before mounting). Takes it. */
export function usePickedPrompt(fn: (p: Prompt) => void): void {
  const onPicked = useEffectEvent(fn);
  useEffect(() => {
    const pending = takePickedPrompt();
    if (pending) onPicked(pending);
    const l = () => {
      const p = takePickedPrompt();
      if (p) onPicked(p);
    };
    listeners.add(l);
    return () => {
      listeners.delete(l);
    };
  }, []);
}
