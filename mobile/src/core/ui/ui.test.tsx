import { act, fireEvent } from '@testing-library/react-native';
import * as Haptics from 'expo-haptics';
import { router } from 'expo-router';
import { useState } from 'react';
import { Platform, StyleSheet, Text } from 'react-native';
import { ApiError } from '@/shared/api';
import { renderWithApp } from '@/shared/testing';
import {
  Chip,
  CircleButton,
  EmptyState,
  ErrorState,
  errorIcon,
  errorMessage,
  FilterPills,
  Glass,
  GroupedRow,
  GroupedSection,
  Icon,
  LargeTitle,
  ListRow,
  LiveTether,
  materialFor,
  PillButton,
  Screen,
  ScreenList,
  SegmentedPill,
  SettingsButton,
  SheetHeader,
  SheetScreen,
  SkeletonRows,
  StatusDot,
  statusTone,
  Switch,
  tetherView,
  toast,
  ToastHost,
  TopBar,
} from '.';
import { ReconnectContext } from '../connection/reconnect';
import { AppIcon, appIconShadow } from './AppIcon';
import { AMBER_BADGE_TEXT, SELECTED_LABEL } from './FilterPills';

jest.mock('expo-haptics', () => ({
  impactAsync: jest.fn(() => Promise.resolve()),
  selectionAsync: jest.fn(() => Promise.resolve()),
  notificationAsync: jest.fn(() => Promise.resolve()),
  ImpactFeedbackStyle: { Light: 'light', Medium: 'medium' },
  NotificationFeedbackType: { Success: 'success', Warning: 'warning', Error: 'error' },
}));
jest.mock('expo-router', () => ({ router: { push: jest.fn(), back: jest.fn() } }));
jest.mock('expo-router/react-navigation', () => ({ NavigationContext: jest.requireActual('react').createContext(undefined) }));

afterEach(() => jest.clearAllMocks());

describe('Icon', () => {
  test('SF Symbol on iOS with a Material fallback name for web/Android; decorative by default', async () => {
    const t = await renderWithApp(<Icon name="folder" testID="i" />);
    const icon = t.getByTestId('i', { includeHiddenElements: true });
    expect(icon.props.name).toBe('folder');
    expect(icon.props.accessible).toBe(false);
    expect(materialFor('bubble.left')).toBe('chat_bubble');
    expect(materialFor('desktopcomputer')).toBe('desktop_windows');
    expect(materialFor('internaldrive')).toBe('hard_drive');
  });

  test('an unmapped SF Symbol falls back to a circle and warns once in development', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);
    expect(materialFor('not.a.mapped.symbol' as never)).toBe('circle');
    expect(materialFor('not.a.mapped.symbol' as never)).toBe('circle');
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0][0]).toContain('not.a.mapped.symbol');
    warn.mockRestore();
  });

  test('labelled icons are exposed to VoiceOver', async () => {
    const t = await renderWithApp(<Icon name="wifi.slash" accessibilityLabel="Offline" />);
    expect(t.getByLabelText('Offline')).toBeTruthy();
  });
});

describe('Glass', () => {
  test('renders children (Liquid Glass when available)', async () => {
    const t = await renderWithApp(
      <Glass testID="g" tone="dark">
        <Text>inside</Text>
      </Glass>,
    );
    expect(t.getByText('inside')).toBeTruthy();
    expect(t.getByTestId('g')).toBeTruthy();
  });
});

describe('AppIcon', () => {
  const SHADOW_KEYS = ['shadowColor', 'shadowOpacity', 'shadowRadius', 'shadowOffset'] as const;

  test('keeps all four shadow props in ONE style object (react-native-web compiles each object to its own boxShadow)', async () => {
    const t = await renderWithApp(<AppIcon size={112} />);
    const raw = t.getByTestId('app-icon', { includeHiddenElements: true }).props.style;
    const parts: Record<string, unknown>[] = (Array.isArray(raw) ? raw.flat(Infinity) : [raw])
      .filter(Boolean)
      .map((p: unknown) => (typeof p === 'number' ? (StyleSheet.flatten(p as never) as Record<string, unknown>) : (p as Record<string, unknown>)));
    const withShadow = parts.filter((p) => SHADOW_KEYS.some((k) => k in p));
    expect(withShadow).toHaveLength(1);
    for (const k of SHADOW_KEYS) expect(withShadow[0]).toHaveProperty(k);
    expect(withShadow[0]).toEqual(appIconShadow(112));
  });

  test('shadow is the soft warm one from the design, scaled to size', () => {
    expect(appIconShadow(112)).toEqual({ shadowColor: '#28241E', shadowOpacity: 0.09, shadowRadius: 15.7, shadowOffset: { width: 0, height: 5.6 } });
    expect(appIconShadow(64).shadowRadius).toBe(9);
  });
});

describe('CircleButton', () => {
  test('requires a label, presses, accent variant taps a haptic', async () => {
    const onPress = jest.fn();
    const t = await renderWithApp(<CircleButton icon="arrow.up" label="Start" variant="accent" onPress={onPress} />);
    await fireEvent.press(t.getByRole('button', { name: 'Start' }));
    expect(onPress).toHaveBeenCalledTimes(1);
    expect(Haptics.impactAsync).toHaveBeenCalled();
  });

  test('glass button: no haptic by default; disabled does nothing', async () => {
    const onPress = jest.fn();
    const t = await renderWithApp(<CircleButton icon="xmark" label="Close" onPress={onPress} disabled />);
    const btn = t.getByRole('button', { name: 'Close' });
    expect(btn.props.accessibilityState).toMatchObject({ disabled: true });
    await fireEvent.press(btn);
    expect(onPress).not.toHaveBeenCalled();
    expect(Haptics.impactAsync).not.toHaveBeenCalled();
  });
});

describe('PillButton', () => {
  test('primary presses with haptic', async () => {
    const onPress = jest.fn();
    const t = await renderWithApp(<PillButton title="Pair with your PC" onPress={onPress} />);
    await fireEvent.press(t.getByRole('button', { name: 'Pair with your PC' }));
    expect(onPress).toHaveBeenCalled();
    expect(Haptics.impactAsync).toHaveBeenCalled();
  });

  test('loading shows a spinner, is busy and not pressable', async () => {
    const onPress = jest.fn();
    const t = await renderWithApp(<PillButton title="Allow" onPress={onPress} loading testID="allow" />);
    expect(t.getByTestId('allow-spinner')).toBeTruthy();
    expect(t.queryByText('Allow')).toBeNull();
    expect(t.getByTestId('allow').props.accessibilityState).toMatchObject({ busy: true, disabled: true });
    await fireEvent.press(t.getByTestId('allow'));
    expect(onPress).not.toHaveBeenCalled();
  });

  test.each(['secondary', 'destructive', 'glass', 'link', 'tertiary'] as const)('%s variant renders its title', async (variant) => {
    const t = await renderWithApp(<PillButton title={`v-${variant}`} variant={variant} icon="faceid" />);
    expect(t.getByText(`v-${variant}`)).toBeTruthy();
  });
});

describe('Chip', () => {
  test('static chip is plain text; pressable chip is a selected-aware button', async () => {
    const onPress = jest.fn();
    const t = await renderWithApp(
      <>
        <Chip label="portfolio-site" />
        <Chip label="Lock" icon="lock" onPress={onPress} selected />
        <Chip label="Live · 5s ago" dot="green" variant="glass" tone="dark" />
      </>,
    );
    expect(t.getByLabelText('portfolio-site')).toBeTruthy();
    const lock = t.getByRole('button', { name: 'Lock' });
    expect(lock.props.accessibilityState).toMatchObject({ selected: true });
    await fireEvent.press(lock);
    expect(onPress).toHaveBeenCalled();
    expect(t.getByText('Live · 5s ago')).toBeTruthy();
  });
});

describe('FilterPills', () => {
  function Demo() {
    const [v, setV] = useState<'all' | 'active' | 'needs'>('all');
    return (
      <>
        <FilterPills
          value={v}
          onChange={setV}
          options={[
            { key: 'all', label: 'All' },
            { key: 'active', label: 'Active' },
            { key: 'needs', label: 'Needs you', count: 1 },
          ]}
        />
        <Text testID="v">{v}</Text>
      </>
    );
  }

  test('tabs with selection state, count in the label, selection haptic on change', async () => {
    const t = await renderWithApp(<Demo />);
    expect(t.getByRole('tab', { name: 'All' }).props.accessibilityState).toMatchObject({ selected: true });
    // 34pt pills → 44pt touch targets
    expect(t.getByRole('tab', { name: 'All' }).props.hitSlop).toEqual({ top: 5, bottom: 5 });
    expect(t.getByText('1')).toBeTruthy();
    await fireEvent.press(t.getByRole('tab', { name: 'Needs you, 1' }));
    expect(t.getByTestId('v').props.children).toBe('needs');
    expect(Haptics.selectionAsync).toHaveBeenCalledTimes(1);
    await fireEvent.press(t.getByRole('tab', { name: 'Needs you, 1' }));
    expect(Haptics.selectionAsync).toHaveBeenCalledTimes(1);
  });

  test('text meets 4.5:1: deeper cobalt selected label, dark amber badge digits', async () => {
    const t = await renderWithApp(<Demo />);
    expect(StyleSheet.flatten(t.getByText('All').props.style)).toMatchObject({ color: SELECTED_LABEL });
    expect(StyleSheet.flatten(t.getByText('1').props.style)).toMatchObject({ color: AMBER_BADGE_TEXT });
  });
});

describe('SegmentedPill', () => {
  test('switches segment', async () => {
    const onChange = jest.fn();
    const t = await renderWithApp(
      <SegmentedPill
        value="all"
        onChange={onChange}
        options={[
          { key: 'all', label: 'All' },
          { key: 'photos', label: 'Photos' },
          { key: 'videos', label: 'Videos' },
        ]}
      />,
    );
    expect(t.getByRole('tab', { name: 'All' }).props.accessibilityState).toMatchObject({ selected: true });
    await fireEvent.press(t.getByRole('tab', { name: 'Videos' }));
    expect(onChange).toHaveBeenCalledWith('videos');
  });
});

describe('StatusDot', () => {
  test('status → tone', () => {
    expect(statusTone('running')).toBe('green');
    expect(statusTone('waiting_approval')).toBe('amber');
    expect(statusTone('idle')).toBe('grey');
    expect(statusTone('done')).toBe('grey');
    expect(statusTone('error')).toBe('red');
    expect(statusTone(undefined)).toBe('grey');
  });

  test('renders the tone colour', async () => {
    const t = await renderWithApp(<StatusDot status="running" testID="d" size={10} />);
    expect(t.getByTestId('d').props.style).toEqual(expect.arrayContaining([expect.objectContaining({ backgroundColor: '#16A34A', width: 10 })]));
  });
});

describe('Switch', () => {
  test('green when on, calls back with selection haptic', async () => {
    const onChange = jest.fn();
    const t = await renderWithApp(<Switch value onValueChange={onChange} accessibilityLabel="Face ID Lock" testID="sw" />);
    const sw = t.getByTestId('sw');
    expect(sw.props.onTintColor ?? sw.props.trackColor?.true).toBe('#34C759');
    await fireEvent(sw, 'valueChange', false);
    expect(onChange).toHaveBeenCalledWith(false);
    expect(Haptics.selectionAsync).toHaveBeenCalled();
  });

  test('web: an iOS-shaped 51×31 switch (react-native-web’s own is Material-like), still a checked switch', async () => {
    const os = Platform.OS;
    Object.defineProperty(Platform, 'OS', { value: 'web', configurable: true });
    try {
      const onChange = jest.fn();
      const t = await renderWithApp(<Switch value={false} onValueChange={onChange} accessibilityLabel="Face ID Lock" testID="sw" />);
      const sw = t.getByRole('switch', { name: 'Face ID Lock' });
      expect(sw.props.accessibilityState).toEqual(expect.objectContaining({ checked: false }));
      const track = StyleSheet.flatten(sw.props.style);
      expect(track).toEqual(expect.objectContaining({ width: 51, height: 31, backgroundColor: '#E2E1DC' }));
      await fireEvent.press(sw);
      expect(onChange).toHaveBeenCalledWith(true);
      await t.rerender(<Switch value onValueChange={onChange} accessibilityLabel="Face ID Lock" testID="sw" />);
      expect(StyleSheet.flatten(t.getByTestId('sw').props.style).backgroundColor).toBe('#34C759');
    } finally {
      Object.defineProperty(Platform, 'OS', { value: os, configurable: true });
    }
  });
});

describe('ListRow', () => {
  test('session row: title, meta, status subtitle; one combined VoiceOver label; press', async () => {
    const onPress = jest.fn();
    const t = await renderWithApp(<ListRow title="portfolio-site" meta="now" status="running" subtitle="Updating the contact form validation" onPress={onPress} />);
    const row = t.getByRole('button', { name: 'portfolio-site, now, Updating the contact form validation' });
    await fireEvent.press(row);
    expect(onPress).toHaveBeenCalled();
  });

  test('file row with icon tile + chevron, thumbnail row with auth headers, not pressable without handlers', async () => {
    const t = await renderWithApp(
      <>
        <ListRow title="invoice-tool" subtitle="24 items" icon="folder" chevron testID="folder" />
        <ListRow title="demo-recording.mp4" thumb={{ uri: 'http://pc/thumb', headers: { Authorization: 'Bearer t' } }} separator={false} testID="video" />
      </>,
    );
    expect(t.getByText('24 items')).toBeTruthy();
    expect(t.getByTestId('folder').props.accessibilityState).toMatchObject({ disabled: true });
    expect(JSON.stringify(t.toJSON())).toContain('"source":[{"uri":"http://pc/thumb","headers":{"Authorization":"Bearer t"}}]');
  });
});

describe('GroupedSection / GroupedRow', () => {
  test('header, rows with value/chevron/subtitle dot, switch row, destructive row, footer', async () => {
    const onPaired = jest.fn();
    const onSwitch = jest.fn();
    const onUnpair = jest.fn();
    const t = await renderWithApp(
      <>
        <GroupedSection title="This PC">
          <GroupedRow icon="desktopcomputer" title="LAPTOP" subtitle="Online via Tailscale" subtitleDot="green" chevron onPress={jest.fn()} />
        </GroupedSection>
        <GroupedSection title="Security" footer="Face ID protects the app.">
          <GroupedRow icon="faceid" title="Face ID Lock" switchValue onSwitchChange={onSwitch} testID="faceid" />
          <GroupedRow icon="iphone" title="Paired phones" value="2" chevron onPress={onPaired} />
        </GroupedSection>
        <GroupedSection>
          <GroupedRow title="Unpair this phone" tone="destructive" onPress={onUnpair} />
          <GroupedRow title="Version" value="0.1.0" />
        </GroupedSection>
      </>,
    );
    expect(t.getByRole('header', { name: 'Security' })).toBeTruthy();
    expect(t.getByText('Face ID protects the app.')).toBeTruthy();
    await fireEvent.press(t.getByRole('button', { name: 'Paired phones, 2' }));
    expect(onPaired).toHaveBeenCalled();
    await fireEvent(t.getByTestId('faceid-switch'), 'valueChange', false);
    expect(onSwitch).toHaveBeenCalledWith(false);
    await fireEvent.press(t.getByRole('button', { name: 'Unpair this phone' }));
    expect(onUnpair).toHaveBeenCalled();
    expect(t.getByLabelText('Version, 0.1.0')).toBeTruthy();
    expect(t.getByRole('button', { name: 'LAPTOP, Online via Tailscale' })).toBeTruthy();
  });

  test('loading row is busy', async () => {
    const t = await renderWithApp(
      <GroupedSection>
        <GroupedRow title="Send test notification" tone="accent" loading onPress={jest.fn()} />
      </GroupedSection>,
    );
    expect(t.getByRole('button', { name: 'Send test notification' }).props.accessibilityState).toMatchObject({ busy: true, disabled: true });
  });
});

describe('LiveTether', () => {
  test('tetherView for each connection state', () => {
    expect(tetherView({ state: 'online', pcName: 'LAPTOP', detail: '1 running' })).toMatchObject({ name: 'LAPTOP', detail: '1 running', tone: 'green' });
    expect(tetherView({ state: 'connecting', pcName: 'LAPTOP', detail: 'x' })).toMatchObject({ detail: 'Connecting…', tone: 'amber' });
    expect(tetherView({ state: 'offline', pcName: null, detail: null })).toMatchObject({ name: 'PC', detail: 'Offline', tone: 'grey' });
    expect(tetherView({ state: 'unpaired', pcName: null, detail: null })).toMatchObject({ name: 'Not paired', tone: 'grey' });
  });

  test('reads the connection context: "● LAPTOP · up 3h 12m"', async () => {
    const t = await renderWithApp(<LiveTether />, { connection: { detail: 'up 3h 12m' } });
    expect(t.getByText(' · up 3h 12m')).toBeTruthy();
    expect(t.getByLabelText('LAPTOP, online, up 3h 12m')).toBeTruthy();
  });

  test('offline + pressable', async () => {
    const onPress = jest.fn();
    const t = await renderWithApp(<LiveTether onPress={onPress} />, { connection: { state: 'offline' } });
    await fireEvent.press(t.getByRole('button', { name: 'LAPTOP, offline' }));
    expect(onPress).toHaveBeenCalled();
  });
});

describe('TopBar / SettingsButton / LargeTitle', () => {
  test('offline: tapping the tether reconnects now; online it is not a button', async () => {
    const reconnect = jest.fn();
    const t = await renderWithApp(
      <ReconnectContext.Provider value={reconnect}>
        <TopBar />
      </ReconnectContext.Provider>,
      { connection: { state: 'offline' } },
    );
    const pill = t.getByRole('button', { name: 'LAPTOP, offline' });
    expect(pill.props.accessibilityHint).toBe('Reconnect');
    // the 32pt pill is a 44pt touch target
    expect(pill.props.hitSlop).toEqual({ top: 6, bottom: 6 });
    await fireEvent.press(pill);
    expect(reconnect).toHaveBeenCalledTimes(1);

    const online = await renderWithApp(
      <ReconnectContext.Provider value={reconnect}>
        <TopBar />
      </ReconnectContext.Provider>,
    );
    expect(online.queryByRole('button', { name: /LAPTOP/ })).toBeNull();
  });

  test('default left is the tether; gear opens /settings', async () => {
    const t = await renderWithApp(<TopBar right={<SettingsButton />} />);
    expect(t.getByTestId('live-tether')).toBeTruthy();
    await fireEvent.press(t.getByRole('button', { name: 'Settings' }));
    expect(router.push).toHaveBeenCalledWith('/settings');
  });

  test('custom left, always-visible compact title', async () => {
    const t = await renderWithApp(<TopBar left={null} title="invoice-tool" titleAlwaysVisible right={<CircleButton icon="square.fill" label="Stop" />} />);
    expect(t.queryByTestId('live-tether')).toBeNull();
    expect(t.getByText('invoice-tool')).toBeTruthy();
  });

  test('large title with menu chevron and mono path caption', async () => {
    const onPress = jest.fn();
    const t = await renderWithApp(<LargeTitle title="Projects" subtitle="D:\Projects" subtitleMono onPress={onPress} />);
    await fireEvent.press(t.getByRole('button', { name: 'Projects, menu' }));
    expect(onPress).toHaveBeenCalled();
    expect(t.getByText('D:\\Projects')).toBeTruthy();
  });
});

describe('Screen / ScreenList', () => {
  test('Screen: top bar, large title, header, content, pull-to-refresh, tab-bar clearance', async () => {
    const onRefresh = jest.fn();
    const t = await renderWithApp(
      <Screen title="PC" topBar={<TopBar right={<SettingsButton />} />} header={<Text>filters</Text>} onRefresh={onRefresh} refreshing={false} testID="screen">
        <Text>content</Text>
      </Screen>,
    );
    expect(t.getByRole('header', { name: 'PC' })).toBeTruthy();
    expect(t.getAllByText('PC', { includeHiddenElements: true })).toHaveLength(1); // no compact title next to the tether
    expect(t.getByText('filters')).toBeTruthy();
    expect(t.getByText('content')).toBeTruthy();
    const scroll = t.root!.queryAll((n) => n.props.scrollEventThrottle === 16 && !!n.props.contentContainerStyle)[0];
    expect(scroll.props.contentContainerStyle).toEqual(expect.arrayContaining([{ paddingBottom: 112 }]));
    scroll.props.refreshControl.props.onRefresh();
    expect(onRefresh).toHaveBeenCalled();
  });

  test('with a back button instead of the tether, the compact title fades in on scroll', async () => {
    const t = await renderWithApp(
      <Screen title="Saved Prompts" topBar={<TopBar left={<CircleButton icon="chevron.left" label="Back" />} />}>
        <Text>list</Text>
      </Screen>,
    );
    expect(t.getAllByText('Saved Prompts', { includeHiddenElements: true })).toHaveLength(2);
  });

  test('Screen without scroll and without tab bar', async () => {
    const t = await renderWithApp(
      <Screen scroll={false} tabBar={false} keyboard>
        <Text>fixed</Text>
      </Screen>,
    );
    expect(t.getByText('fixed')).toBeTruthy();
  });

  test('ScreenList renders the title in the list header and the rows', async () => {
    const t = await renderWithApp(
      <ScreenList
        title="Sessions"
        header={<Text>pills</Text>}
        data={[{ id: 'a' }, { id: 'b' }]}
        keyExtractor={(i) => i.id}
        renderItem={({ item }) => <ListRow title={item.id} />}
        onRefresh={jest.fn()}
      />,
    );
    expect(t.getByRole('header', { name: 'Sessions' })).toBeTruthy();
    expect(t.getByText('pills')).toBeTruthy();
    expect(t.getByText('a')).toBeTruthy();
    expect(t.getByText('b')).toBeTruthy();
  });
});

describe('Sheet helpers', () => {
  test('close on the right by default; back on the left', async () => {
    const onClose = jest.fn();
    const onBack = jest.fn();
    const t = await renderWithApp(
      <SheetScreen header={<SheetHeader title="Settings" onClose={onClose} />}>
        <Text>body</Text>
      </SheetScreen>,
    );
    expect(t.getByRole('header', { name: 'Settings' })).toBeTruthy();
    await fireEvent.press(t.getByRole('button', { name: 'Close' }));
    expect(onClose).toHaveBeenCalled();
    await t.rerender(<SheetHeader title="Notifications" onBack={onBack} />);
    await fireEvent.press(t.getByRole('button', { name: 'Back' }));
    expect(onBack).toHaveBeenCalled();
    expect(t.queryByRole('button', { name: 'Close' })).toBeNull();
  });

  test('close moves left when the right slot holds the action (New Session)', async () => {
    const t = await renderWithApp(<SheetHeader title="New Session" onClose={jest.fn()} right={<CircleButton icon="arrow.up" label="Start" variant="accent" />} />);
    expect(t.getByRole('button', { name: 'Close' })).toBeTruthy();
    expect(t.getByRole('button', { name: 'Start' })).toBeTruthy();
  });
});

describe('states', () => {
  test('EmptyState with an action', async () => {
    const onAction = jest.fn();
    const t = await renderWithApp(<EmptyState icon="bubble.left" title="No sessions yet" message="Start one with +." actionLabel="New session" onAction={onAction} />);
    expect(t.getByText('No sessions yet')).toBeTruthy();
    await fireEvent.press(t.getByRole('button', { name: 'New session' }));
    expect(onAction).toHaveBeenCalled();
  });

  test('ErrorState explains a network error with the PC name and retries', async () => {
    const onRetry = jest.fn();
    const t = await renderWithApp(<ErrorState error={new ApiError(0, 'network', 'x')} pcName="LAPTOP" onRetry={onRetry} />);
    expect(t.getByText('Can’t reach LAPTOP. Make sure it’s on and Tailscale is connected.')).toBeTruthy();
    await fireEvent.press(t.getByRole('button', { name: 'Try again' }));
    expect(onRetry).toHaveBeenCalled();
  });

  test('errorMessage covers the error kinds', () => {
    expect(errorMessage(new ApiError(0, 'unpaired', ''))).toBe('This phone isn’t paired with a PC yet.');
    expect(errorMessage(new ApiError(0, 'network', ''))).toContain('your PC');
    expect(errorMessage(new ApiError(401, 'unauthorized', ''))).toContain('no longer paired');
    expect(errorMessage(new ApiError(500, 'internal', 'Internal Server Error'), 'LAPTOP')).toBe('Something went wrong on LAPTOP.');
    expect(errorMessage(new ApiError(409, 'busy', 'Session is busy'))).toBe('Session is busy');
    expect(errorMessage(new ApiError(0, 'aborted', 'Upload cancelled.'), 'LAPTOP')).toBe('Cancelled.');
    expect(errorIcon(new ApiError(0, 'aborted', ''))).toBe('xmark.circle');
    // a client timeout is not "can't reach": the PC accepted the request and may still be on it
    expect(errorMessage(new ApiError(0, 'timeout', 'The PC took too long to answer.'), 'LAPTOP')).toBe('LAPTOP took too long to answer. It may still be working on it.');
    expect(errorMessage(new ApiError(0, 'timeout', ''))).not.toContain('Can’t reach');
    expect(errorIcon(new ApiError(0, 'timeout', ''))).toBe('clock');
    expect(errorIcon(new ApiError(0, 'network', ''))).toBe('wifi.slash');
    expect(errorIcon(new ApiError(0, 'network', ''))).toBe('wifi.slash');
    expect(errorIcon(new ApiError(0, 'unpaired', ''))).toBe('link');
    expect(errorMessage(new ApiError(0, 'unpaired', ''))).toBe('This phone isn’t paired with a PC yet.');
    expect(errorIcon(new ApiError(404, 'not_found', ''))).toBe('exclamationmark.triangle');
    expect(errorMessage(new Error('boom'))).toBe('boom');
    expect(errorMessage('weird')).toBe('Something went wrong.');
  });

  test('SkeletonRows is an accessible busy placeholder', async () => {
    const t = await renderWithApp(<SkeletonRows count={3} leading />);
    const sk = t.getByTestId('skeleton');
    expect(sk.props.accessibilityLabel).toBe('Loading');
    expect(sk.props.accessibilityState).toMatchObject({ busy: true });
  });
});

describe('toast', () => {
  test('shows, replaces, auto-dismisses; success/error play haptics; tap dismisses', async () => {
    jest.useFakeTimers();
    const t = await renderWithApp(<ToastHost overlay={false} />);
    expect(t.queryByTestId('toast')).toBeNull();
    await act(async () => void toast.success('Copied to phone'));
    expect(t.getByLabelText('Copied to phone')).toBeTruthy();
    expect(Haptics.notificationAsync).toHaveBeenCalledWith('success');
    await act(async () => void toast.error('Couldn’t run', 'Exit code 1'));
    expect(t.queryByLabelText('Copied to phone')).toBeNull();
    expect(t.getByLabelText('Couldn’t run. Exit code 1')).toBeTruthy();
    await act(async () => jest.advanceTimersByTime(4000));
    expect(t.queryByTestId('toast')).toBeNull();
    await act(async () => void toast.show('Started'));
    await fireEvent.press(t.getByTestId('toast'));
    expect(t.queryByTestId('toast')).toBeNull();
    jest.useRealTimers();
  });
});
