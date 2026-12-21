/**
 * Icon — SF Symbols on iOS (expo-symbols, monochrome), the closest Material Symbol on web/Android
 * (bundled font from expo-symbols, no network). Decorative by default (hidden from VoiceOver).
 */
import { SymbolView, type AndroidSymbol, type SFSymbol, type SymbolWeight } from 'expo-symbols';
import type { StyleProp, ViewStyle } from 'react-native';
import { colors } from '@/shared/tokens';

export type IconName = SFSymbol;

/**
 * SF Symbol → Material Symbol for web screenshots / Android. Unknown names fall back to "circle" — and warn once
 * in development, so an unmapped icon doesn't slip through a web screenshot as an anonymous dot. Add new names here.
 */
const MATERIAL: Partial<Record<SFSymbol, AndroidSymbol>> = {
  // tabs
  'bubble.left': 'chat_bubble',
  'bubble.left.fill': 'chat_bubble',
  folder: 'folder',
  'folder.fill': 'folder',
  'photo.on.rectangle': 'photo_library',
  'photo.fill.on.rectangle.fill': 'photo_library',
  desktopcomputer: 'desktop_windows',
  // navigation
  gearshape: 'settings',
  'gearshape.fill': 'settings',
  plus: 'add',
  xmark: 'close',
  'chevron.left': 'chevron_left',
  'chevron.right': 'chevron_right',
  'chevron.down': 'keyboard_arrow_down',
  'chevron.up': 'keyboard_arrow_up',
  ellipsis: 'more_horiz',
  magnifyingglass: 'search',
  'arrow.up': 'arrow_upward',
  'arrow.down': 'arrow_downward',
  'arrow.left': 'arrow_back',
  'arrow.right': 'arrow_forward',
  'arrow.up.left.and.arrow.down.right': 'open_in_full',
  keyboard: 'keyboard',
  'hand.tap': 'touch_app',
  'cursorarrow.rays': 'touch_app',
  'arrow.clockwise': 'refresh',
  'arrow.down.right.and.arrow.up.left': 'close_fullscreen',
  checkmark: 'check',
  'checkmark.circle.fill': 'check_circle',
  // content
  doc: 'draft',
  'doc.text': 'description',
  'doc.richtext': 'article',
  'doc.zipper': 'folder_zip',
  photo: 'image',
  'photo.fill': 'image',
  video: 'videocam',
  film: 'movie',
  'play.fill': 'play_arrow',
  'pause.fill': 'pause',
  'play.circle': 'play_circle',
  'stop.fill': 'stop',
  'square.fill': 'stop',
  'backward.fill': 'fast_rewind',
  'forward.fill': 'fast_forward',
  'music.note': 'music_note',
  terminal: 'terminal',
  'chevron.left.forwardslash.chevron.right': 'code',
  pencil: 'edit',
  'text.bubble': 'chat',
  'bookmark': 'bookmark',
  // pc
  lock: 'lock',
  'lock.fill': 'lock',
  'lock.open': 'lock_open',
  'server.rack': 'dns',
  'clock.arrow.circlepath': 'history',
  'doc.on.clipboard': 'content_paste',
  clipboard: 'content_paste',
  'doc.on.doc': 'content_copy',
  'iphone.and.arrow.forward': 'send_to_mobile',
  'arrow.up.doc.on.clipboard': 'content_paste_go',
  power: 'power_settings_new',
  moon: 'bedtime',
  bolt: 'bolt',
  display: 'monitor',
  cpu: 'memory',
  memorychip: 'memory_alt',
  internaldrive: 'hard_drive',
  externaldrive: 'hard_drive_2',
  thermometer: 'device_thermostat',
  gauge: 'speed',
  'arrow.triangle.2.circlepath': 'sync',
  'square.and.arrow.down.on.square': 'save_alt',
  // actions
  'square.and.arrow.up': 'ios_share',
  'square.and.arrow.down': 'download',
  'arrow.down.circle': 'download',
  'arrow.up.circle': 'upload',
  trash: 'delete',
  link: 'link',
  paperclip: 'attach_file',
  airplayvideo: 'cast',
  tv: 'tv',
  'delete.left': 'backspace',
  // settings / states
  faceid: 'crop_free', // the design's Face ID glyph is the bare corner brackets
  touchid: 'fingerprint',
  'lock.shield': 'shield_lock',
  iphone: 'smartphone',
  bell: 'notifications',
  'bell.fill': 'notifications',
  'slider.horizontal.3': 'tune',
  'info.circle': 'info',
  'exclamationmark.triangle': 'warning',
  'exclamationmark.circle': 'error',
  'wifi.slash': 'wifi_off',
  'xmark.circle': 'cancel',
  wifi: 'wifi',
  network: 'lan',
  'antenna.radiowaves.left.and.right': 'sensors',
  clock: 'schedule',
  tray: 'inbox',
  sparkles: 'auto_awesome',
};

const warned = new Set<string>();

export function materialFor(name: IconName): AndroidSymbol {
  const md = MATERIAL[name];
  if (md) return md;
  if (__DEV__ && !warned.has(name)) {
    warned.add(name);
    console.warn(`[Icon] No Material mapping for SF Symbol "${name}" — it renders as a plain circle on web/Android. Add it to MATERIAL in src/core/ui/Icon.tsx.`);
  }
  return 'circle';
}

export interface IconProps {
  name: IconName;
  size?: number;
  color?: string;
  weight?: SymbolWeight;
  style?: StyleProp<ViewStyle>;
  /** Give it a label only when the icon carries meaning on its own. */
  accessibilityLabel?: string;
  testID?: string;
}

export function Icon({ name, size = 20, color = colors.text, weight = 'regular', style, accessibilityLabel, testID }: IconProps) {
  const md = materialFor(name);
  return (
    <SymbolView
      name={{ ios: name, android: md, web: md }}
      size={size}
      tintColor={color}
      weight={weight}
      type="monochrome"
      resizeMode="scaleAspectFit"
      style={style}
      testID={testID}
      accessible={!!accessibilityLabel}
      accessibilityLabel={accessibilityLabel}
      importantForAccessibility={accessibilityLabel ? 'yes' : 'no-hide-descendants'}
      aria-hidden={!accessibilityLabel}
    />
  );
}
