/**
 * Mock mode only (EXPO_PUBLIC_MOCK=1): sample photos for the attachment strip, so the web screenshots show it the way
 * the design does (v2-02: two thumbnails under the prompt). Uses the bundled samples in public/mock/.
 * Routes pass `?demo=photos` (or `?demo=refused`: the failed-upload states) and only honour it in mock mode.
 */
import { isMockMode } from '@/core/api/config';
import type { Attachment } from './model';

/** `photos`: one uploaded + one uploading (the design). `refused`: one the PC refused for good + one that didn't reach it. */
export type DemoPhotos = 'photos' | 'refused';

export function demoAttachments(kind: DemoPhotos = 'photos'): Attachment[] {
  if (kind === 'refused') {
    return [
      { key: 'demo-1', uri: '/mock/screen.jpg', name: 'Screen Recording.mov', type: 'video/quicktime', state: 'failed', progress: 0, permanent: true, error: 'Only JPEG, PNG, HEIC, AVIF, WebP and GIF images are supported' },
      { key: 'demo-2', uri: '/mock/photos/p1060.jpg', name: 'IMG_4821.heic', type: 'image/heic', state: 'failed', progress: 0, error: 'Can’t reach LAPTOP. Make sure it’s on and Tailscale is connected.' },
    ];
  }
  return [
    { key: 'demo-1', uri: '/mock/screen.jpg', name: 'Screenshot 2026-12-18 at 09.38.png', type: 'image/png', state: 'ready', progress: 1, id: '00000000-0000-4000-8000-0000000000d1' },
    { key: 'demo-2', uri: '/mock/photos/p1060.jpg', name: 'IMG_4821.heic', type: 'image/heic', state: 'uploading', progress: 0.62 },
  ];
}

/** `?demo=photos` / `?demo=refused` on a Claude route, honoured only in mock mode. */
export function wantsDemoPhotos(demo: unknown): DemoPhotos | false {
  return isMockMode() && (demo === 'photos' || demo === 'refused') ? demo : false;
}
