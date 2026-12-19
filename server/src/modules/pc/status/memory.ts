import { freemem as osFreemem, totalmem as osTotalmem } from 'node:os';
import type { MemoryStatus } from './types.ts';

export function probeMemory(totalmem: () => number = osTotalmem, freemem: () => number = osFreemem): MemoryStatus {
  const totalBytes = totalmem();
  const free = Math.min(freemem(), totalBytes);
  return { totalBytes, usedBytes: Math.max(0, totalBytes - free) };
}
