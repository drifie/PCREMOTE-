/** Every section's mock handlers, merged. Used by Core's API client when EXPO_PUBLIC_MOCK=1. ORCHESTRATOR-OWNED. */
import { coreMocks } from '@/core/mocks';
import { claudeMocks } from '@/features/claude/mocks';
import { filesMocks } from '@/features/files/mocks';
import { mediaMocks } from '@/features/media/mocks';
import { pcMocks } from '@/features/pc/mocks';
import { settingsMocks } from '@/features/settings/mocks';
import type { MockHandlers } from './mock';

export const allMocks: MockHandlers = { ...coreMocks, ...claudeMocks, ...filesMocks, ...mediaMocks, ...pcMocks, ...settingsMocks };
