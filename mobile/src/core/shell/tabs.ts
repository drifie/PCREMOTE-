/** The four tabs (design: Claude · Files · Media · PC). Shared by the native and the web tab layouts. */
import type { SFSymbol } from 'expo-symbols';

export interface TabDef {
  name: 'claude' | 'files' | 'media' | 'pc';
  href: '/claude' | '/files' | '/media' | '/pc';
  title: string;
  sf: SFSymbol;
  sfSelected: SFSymbol;
}

export const TABS: readonly TabDef[] = [
  { name: 'claude', href: '/claude', title: 'Claude', sf: 'bubble.left', sfSelected: 'bubble.left.fill' },
  { name: 'files', href: '/files', title: 'Files', sf: 'folder', sfSelected: 'folder.fill' },
  { name: 'media', href: '/media', title: 'Media', sf: 'photo.on.rectangle', sfSelected: 'photo.fill.on.rectangle.fill' },
  { name: 'pc', href: '/pc', title: 'PC', sf: 'desktopcomputer', sfSelected: 'desktopcomputer' },
];
