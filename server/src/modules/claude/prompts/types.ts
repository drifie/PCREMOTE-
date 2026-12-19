/** A saved prompt in store "claude.prompts" (the store holds an array of these). */
export interface Prompt {
  id: string;
  title: string;
  text: string;
  /** Folder the prompt is meant to run in (absolute Windows path). */
  cwd?: string;
  createdAt: string;
  updatedAt: string;
  /** Set by the new-session flow (Wave B) when the prompt is used. */
  lastUsedAt?: string;
}

export interface PromptInput {
  title: string;
  text: string;
  cwd?: string | null;
}

/** Partial update; `cwd: null` (or "") clears the folder. */
export interface PromptPatch {
  title?: string;
  text?: string;
  cwd?: string | null;
}

export const PROMPT_STORE = 'claude.prompts';
export const TITLE_MAX_CHARS = 120;
export const TEXT_MAX_CHARS = 50_000;
export const CWD_MAX_CHARS = 1024;
/** Upper bound on saved prompts, so the store file stays small. */
export const MAX_PROMPTS = 1000;
