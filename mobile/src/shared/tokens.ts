/**
 * Design tokens — locked from the approved v2 design (design/index.html, design/out/v2-*.jpg).
 * Light-first, minimal, iOS 26 Liquid Glass. ORCHESTRATOR-OWNED: read, never edit.
 */
import { Platform } from 'react-native';

export const colors = {
  /** Warm paper-white app background (sampled from the approved reference). */
  canvas: '#F6F5F1',
  /** Raised surfaces: grouped settings sections, composer, cards. No borders — tonal lift only. */
  surface: '#FFFFFF',
  /** Secondary fills: chips, code chips, icon tiles, inactive segmented background. */
  fill: '#ECEBE6',
  text: '#111214',
  text2: '#5C6270',
  /** Tertiary text — 4.55:1 on canvas (WCAG AA). Never lighter for text. */
  text3: '#6A707C',
  /** Chevrons and decorative glyphs only (not text). */
  glyph: '#B4B9C4',
  hairline: 'rgba(40,36,30,0.10)',
  /** THE one accent. Only: the single primary action per screen, selected tab, links, progress fill. */
  accent: '#0066FF',
  green: '#16A34A',
  amber: '#D97706',
  red: '#DC2626',
  /** Native iOS switch "on" colour — switches are green, never cobalt. */
  switchOn: '#34C759',
  /** Dark glass over media / screen peek / video. */
  glassDark: 'rgba(30,30,34,0.42)',
  glassLight: 'rgba(255,255,255,0.48)',
  scrim: 'rgba(0,0,0,0.35)',
} as const;

const mono = Platform.select({ ios: 'Menlo', android: 'monospace', default: 'Consolas, Menlo, monospace' });

/** SF Pro on iOS automatically (system font). Sizes in points. */
export const type = {
  largeTitle: { fontSize: 34, fontWeight: '700', letterSpacing: -0.4, lineHeight: 41 },
  title: { fontSize: 22, fontWeight: '700', letterSpacing: -0.3 },
  navTitle: { fontSize: 17, fontWeight: '600' },
  rowTitle: { fontSize: 16, fontWeight: '600', letterSpacing: -0.2 },
  body: { fontSize: 16, fontWeight: '400', lineHeight: 22 },
  bodyStrong: { fontSize: 16, fontWeight: '500' },
  secondary: { fontSize: 14, fontWeight: '400', lineHeight: 19 },
  caption: { fontSize: 13, fontWeight: '400', lineHeight: 18 },
  sectionHeader: { fontSize: 13, fontWeight: '600' },
  tabLabel: { fontSize: 10.5, fontWeight: '600' },
  badge: { fontSize: 12, fontWeight: '600' },
  mono: { fontFamily: mono, fontSize: 13 },
} as const;

export const space = { xs: 4, s: 8, m: 12, l: 16, xl: 20, xxl: 24, section: 28 } as const;

export const radius = {
  tile: 10,
  chip: 16,
  card: 16,
  group: 22,
  panel: 28,
  sheet: 38,
  button: 26,
  pill: 999,
} as const;

export const layout = {
  /** Side margin for screen content. */
  side: 20,
  /** Plain list rows (Sessions, Files, Saved Prompts). */
  rowMinHeight: 64,
  /** Inset-grouped rows (Settings). */
  groupRowHeight: 52,
  /** Circular glass buttons in nav bars. */
  circleButton: 44,
  /** Bottom padding so content clears the floating tab pill. */
  tabBarClearance: 112,
  /** Primary pill buttons. */
  buttonHeight: 52,
} as const;

export const shadow = {
  glass: { shadowColor: '#28241E', shadowOpacity: 0.08, shadowRadius: 11, shadowOffset: { width: 0, height: 6 } },
  raised: { shadowColor: '#28241E', shadowOpacity: 0.1, shadowRadius: 20, shadowOffset: { width: 0, height: 10 } },
} as const;
