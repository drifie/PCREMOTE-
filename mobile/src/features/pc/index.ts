/** PC section — import from '@/features/pc'. */
export { PcDashboard } from './PcDashboard';
export { ScreenPreview, type ScreenPreviewProps } from './components/ScreenPreview';
export { usePcStatus } from './hooks/usePcStatus';
export { useScreenActive, useAppActive } from './hooks/useScreenActive';
export { pcKeys, POLL, PREVIEW_MAX_WIDTH } from './keys';
export type { PcStatus, PcAction, RunActionResult, ClipboardText } from './types';
export { ScreenPeek, type ScreenPeekProps } from './peek/ScreenPeek';
export { parseViewParams, type PeekView } from './peek/peek-format';
