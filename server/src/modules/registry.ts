import type { SectionModule } from '../shared/types.ts';
import claude from './claude/index.ts';
import files from './files/index.ts';
import media from './media/index.ts';
import pc from './pc/index.ts';
import settings from './settings/index.ts';

/** Every section module. Core mounts each one under /api/<name>. Do not edit — each section owns only its own folder. */
export const modules: SectionModule[] = [claude, pc, files, media, settings];
