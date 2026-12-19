/**
 * Web + mock mode only (the screenshot build): emulates the iPhone 16 Pro the design was drawn on —
 * safe-area insets (62 top / 34 bottom), a status bar ("9:41"), the Dynamic Island and the home indicator —
 * so every section's screenshots line up with the design images. Never used on a real phone.
 */
import { usePathname } from 'expo-router';
import type { ReactNode } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { SafeAreaInsetsContext, type EdgeInsets } from 'react-native-safe-area-context';
import { Icon } from '../ui/Icon';

const IPHONE_INSETS: EdgeInsets = { top: 62, bottom: 34, left: 0, right: 0 };
/** Routes drawn on dark: full-screen viewers, and sheets (the status bar sits on the dimmed screen behind). */
const DARK_ROUTES = [/^\/media\/[^/]+$/, /^\/pc-screen/];
const SHEET_ROUTES = [/^\/settings(\/|$)/, /^\/new(\/|$)/];

/** Top of a large-detent form sheet on iPhone (just under the status bar). */
export const WEB_SHEET_TOP = 54;

export function DeviceFrame({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const dark = DARK_ROUTES.some((r) => r.test(pathname));
  const sheet = SHEET_ROUTES.some((r) => r.test(pathname));
  const ink = dark || sheet ? '#FFFFFF' : '#111214';
  const homeInk = dark ? '#FFFFFF' : '#111214';
  return (
    <SafeAreaInsetsContext.Provider value={IPHONE_INSETS}>
      <View style={styles.fill}>
        {children}
        <View pointerEvents="none" style={styles.statusBar} accessible={false} importantForAccessibility="no-hide-descendants">
          <Text style={[styles.time, { color: ink }]}>9:41</Text>
          <View style={styles.island} />
          <View style={styles.right}>
            <View style={styles.signal}>
              {[4, 6, 8.5, 11].map((h) => (
                <View key={h} style={[styles.bar, { height: h, backgroundColor: ink }]} />
              ))}
            </View>
            <Icon name="wifi" size={18} color={ink} weight="semibold" />
            <View style={[styles.battery, { borderColor: ink === '#FFFFFF' ? 'rgba(255,255,255,0.5)' : 'rgba(17,18,20,0.4)' }]}>
              <View style={[styles.batteryFill, { backgroundColor: ink }]} />
            </View>
            <View style={[styles.batteryCap, { backgroundColor: ink === '#FFFFFF' ? 'rgba(255,255,255,0.5)' : 'rgba(17,18,20,0.4)' }]} />
          </View>
        </View>
        <View pointerEvents="none" style={[styles.home, { backgroundColor: homeInk }]} />
      </View>
    </SafeAreaInsetsContext.Provider>
  );
}

const styles = StyleSheet.create({
  fill: { flex: 1 },
  statusBar: { position: 'absolute', top: 0, left: 0, right: 0, height: 54, flexDirection: 'row', alignItems: 'center', paddingTop: 6, zIndex: 2000 },
  time: { width: 132, textAlign: 'center', fontSize: 17, fontWeight: '600', letterSpacing: -0.2 },
  island: { position: 'absolute', top: 11, left: '50%', marginLeft: -62, width: 124, height: 36, borderRadius: 18, backgroundColor: '#000' },
  right: { position: 'absolute', right: 30, top: 23, flexDirection: 'row', alignItems: 'center', gap: 6 },
  signal: { flexDirection: 'row', alignItems: 'flex-end', gap: 1.6, height: 11 },
  bar: { width: 3, borderRadius: 1 },
  battery: { width: 25, height: 12, borderRadius: 3.5, borderWidth: 1, padding: 1.5 },
  batteryFill: { flex: 1, borderRadius: 2 },
  batteryCap: { width: 1.5, height: 4, borderRadius: 1, marginLeft: -4.5 },
  home: { position: 'absolute', bottom: 8, left: '50%', marginLeft: -70, width: 140, height: 5, borderRadius: 3, zIndex: 2000 },
});
