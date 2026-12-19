/**
 * Settings › This PC: name + live status, uptime, PC Remote version, port, and the addresses the phone can use
 * (from GET /api/core/info). Tap an address to copy it.
 */
import * as Clipboard from 'expo-clipboard';
import { router } from 'expo-router';
import { useEffect, useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { hostOf, useOptionalPcSession } from '@/core/api';
import { useCoreInfo } from '@/core/connection';
import { ErrorState, formatDuration, type DotTone, GroupedRow, GroupedSection, Icon, SheetHeader, SheetScreen, SkeletonRows, StatusDot, toast } from '@/core/ui';
import { useConnection } from '@/shared/events';
import { colors, type } from '@/shared/tokens';
import { addressLabel, connectionLine } from './format';
import { useSettingsLive } from './useSettingsLive';

/**
 * The PC's own uptime count plus the time since that answer arrived — never the PC's `startedAt` against the
 * phone's clock (the two clocks can differ by minutes).
 */
export function uptimeAt(uptimeSec: number, receivedAt: number, now: number = Date.now()): string {
  return formatDuration(Math.max(0, uptimeSec + Math.max(0, now - receivedAt) / 1000));
}

/** Re-render once a minute so the uptime keeps counting while the screen is open. */
function useMinuteTick(): void {
  const [, setTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => setTick((n) => n + 1), 60_000);
    return () => clearInterval(id);
  }, []);
}

export function PcDetailsScreen() {
  useSettingsLive();
  useMinuteTick();
  const connection = useConnection();
  const session = useOptionalPcSession();
  const info = useCoreInfo();
  const currentHost = session?.pc ? hostOf(session.pc.baseUrl) : null;
  const name = connection.pcName ?? info.data?.hostname ?? session?.pc?.pcName ?? 'Your PC';
  const line = connectionLine(connection.state, currentHost);

  const copy = (host: string) => {
    Clipboard.setStringAsync(host)
      .then(() => toast.success('Copied', host))
      .catch(() => toast.error('Couldn’t copy'));
  };

  // A failed background refresh (e.g. after core.network.changed) keeps the last details on screen.
  let body;
  if (!info.data) {
    body = info.isError ? (
      <ErrorState title="Couldn’t load PC details" error={info.error} pcName={connection.pcName} onRetry={() => void info.refetch()} retrying={info.isFetching} />
    ) : (
      <GroupedSection>
        <SkeletonRows count={3} />
      </GroupedSection>
    );
  } else {
    const data = info.data;
    const addresses = data.addresses.filter((a) => a.kind !== 'loopback');
    const usingOther = !!currentHost && !addresses.some((a) => a.host === currentHost);
    const inUse = <Icon name="checkmark" size={16} color={colors.accent} weight="semibold" accessibilityLabel="In use" />;
    body = (
      <>
        <GroupedSection title="Details">
          <GroupedRow icon="clock" title="Uptime" value={uptimeAt(data.uptimeSec, info.dataUpdatedAt)} />
          <GroupedRow icon="info.circle" title="Server version" value={data.version} />
          <GroupedRow icon="network" title="Port" value={String(data.port)} />
        </GroupedSection>
        <GroupedSection
          title="Addresses"
          footer={data.tailscale ? 'Tap an address to copy it.' : `Tailscale isn’t running on ${name} right now.`}
        >
          {addresses.map((a) => (
            <GroupedRow
              key={`${a.kind}-${a.host}`}
              title={addressLabel(a.kind)}
              subtitle={a.listening ? a.host : `${a.host} · not listening`}
              accessory={a.host === currentHost ? inUse : undefined}
              onPress={() => copy(a.host)}
              accessibilityLabel={`${addressLabel(a.kind)}, ${a.host}${a.host === currentHost ? ', in use' : ''}`}
            />
          ))}
          {usingOther && currentHost ? (
            <GroupedRow title="Saved on this phone" subtitle={currentHost} accessory={inUse} onPress={() => copy(currentHost)} accessibilityLabel={`Saved on this phone, ${currentHost}, in use`} />
          ) : null}
          {addresses.length === 0 && !usingOther ? <GroupedRow title="No addresses" subtitle="Start Tailscale on the PC" /> : null}
        </GroupedSection>
      </>
    );
  }

  return (
    <SheetScreen header={<SheetHeader title="This PC" onBack={() => router.back()} />} testID="settings-pc">
      <Hero name={name} line={line} />
      {body}
    </SheetScreen>
  );
}

function Hero({ name, line }: { name: string; line: { text: string; tone: DotTone } }) {
  return (
    <View style={styles.hero} accessible accessibilityLabel={`${name}, ${line.text}`}>
      <View style={styles.tile}>
        <Icon name="desktopcomputer" size={30} color={colors.text} />
      </View>
      <Text style={styles.name} numberOfLines={1}>
        {name}
      </Text>
      <View style={styles.status}>
        <StatusDot tone={line.tone} size={7} />
        <Text style={styles.statusText}>{line.text}</Text>
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  hero: { alignItems: 'center', paddingTop: 8, paddingBottom: 24 },
  tile: { width: 64, height: 64, borderRadius: 18, backgroundColor: colors.fill, alignItems: 'center', justifyContent: 'center', marginBottom: 12 },
  name: { ...type.title, color: colors.text },
  status: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 4 },
  statusText: { ...type.secondary, color: colors.text2 },
});
