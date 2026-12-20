/**
 * Screen scaffolds for tab roots: warm canvas, safe area, fixed TopBar, scrolling Large Title, pull-to-refresh,
 * bottom padding that clears the floating tab pill.
 *
 *   <Screen title="PC" topBar={<TopBar right={<SettingsButton />} />} onRefresh={refetch} refreshing={isRefetching}>…</Screen>
 *   <ScreenList title="Sessions" topBar={…} header={<FilterPills …/>} data={rows} renderItem={…} />
 */
import { useState, type ReactElement, type ReactNode, type Ref } from 'react';
import {
  Animated,
  KeyboardAvoidingView,
  Platform,
  RefreshControl,
  StyleSheet,
  useWindowDimensions,
  View,
  type FlatListProps,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
  type ScrollViewInstance,
  type StyleProp,
  type ViewStyle,
} from 'react-native';
import { useInsets } from './insets';
import { colors, layout } from '@/shared/tokens';
import { LargeTitle } from './LargeTitle';
import { ScrollTitleContext } from './TopBar';

/** Tablets (iPad): screens centre their phone-first content in a readable column instead of stretching edge to edge. */
export const TABLET_BREAKPOINT = 700;
export const TABLET_COLUMN_MAX = 760;

export function useTabletColumn(): boolean {
  const { width } = useWindowDimensions();
  return width >= TABLET_BREAKPOINT;
}

/** Bottom padding for scroll content: clears the floating tab pill on tab roots, the home indicator elsewhere. */
export function useBottomClearance(tabBar = true): number {
  const insets = useInsets();
  return tabBar ? layout.tabBarClearance : insets.bottom + 24;
}

interface ScreenBase {
  /** Large Title text (also used for the compact title that fades into the TopBar on scroll). */
  title?: string;
  titleAccessory?: ReactNode;
  onTitlePress?: () => void;
  subtitle?: string | null;
  subtitleMono?: boolean;
  /** Usually <TopBar …/>; fixed above the scrolling content. */
  topBar?: ReactNode;
  /** Under the large title, scrolls with it (filters, segmented pill …). */
  header?: ReactNode;
  refreshing?: boolean;
  onRefresh?: () => void;
  /** Content sits above the floating tab pill (default true). */
  tabBar?: boolean;
  testID?: string;
}

function useScrollTitle(title?: string) {
  const [y] = useState(() => new Animated.Value(0));
  const opacity = y.interpolate({ inputRange: [24, 46], outputRange: [0, 1], extrapolate: 'clamp' });
  return { y, ctx: { title, opacity } };
}

function refreshControl(refreshing?: boolean, onRefresh?: () => void) {
  if (!onRefresh) return undefined;
  return <RefreshControl refreshing={!!refreshing} onRefresh={onRefresh} tintColor={colors.text3} colors={[colors.accent]} />;
}

function Header({ title, titleAccessory, onTitlePress, subtitle, subtitleMono, header }: ScreenBase) {
  return (
    <>
      {title ? <LargeTitle title={title} accessory={titleAccessory} onPress={onTitlePress} subtitle={subtitle} subtitleMono={subtitleMono} /> : null}
      {header}
    </>
  );
}

export interface ScreenProps extends ScreenBase {
  children?: ReactNode;
  /** false = no ScrollView (the child manages its own scrolling). */
  scroll?: boolean;
  /** Avoid the keyboard (screens with text fields). */
  keyboard?: boolean;
  contentStyle?: StyleProp<ViewStyle>;
  style?: StyleProp<ViewStyle>;
  /** The screen's ScrollView (scroll = true), e.g. to keep a growing text field's caret in view. */
  scrollRef?: Ref<ScrollViewInstance>;
}

export function Screen(props: ScreenProps) {
  const { children, scroll = true, keyboard = false, topBar, tabBar = true, refreshing, onRefresh, contentStyle, style, scrollRef, testID } = props;
  const insets = useInsets();
  const bottom = useBottomClearance(tabBar);
  const tablet = useTabletColumn();
  const { y, ctx } = useScrollTitle(props.title);

  const body = scroll ? (
    <Animated.ScrollView
      ref={scrollRef}
      style={styles.flex}
      contentContainerStyle={[{ paddingBottom: bottom }, contentStyle]}
      onScroll={Animated.event([{ nativeEvent: { contentOffset: { y } } }], { useNativeDriver: true })}
      scrollEventThrottle={16}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="interactive"
      refreshControl={refreshControl(refreshing, onRefresh)}
    >
      <View style={tablet ? styles.column : undefined}>
        <Header {...props} />
        {children}
      </View>
    </Animated.ScrollView>
  ) : (
    <View style={[styles.flex, contentStyle]}>
      <View style={[styles.flex, tablet ? styles.column : null]}>
        <Header {...props} />
        {children}
      </View>
    </View>
  );

  return (
    <ScrollTitleContext.Provider value={ctx}>
      <View style={[styles.screen, { paddingTop: insets.top }, style]} testID={testID}>
        {topBar}
        {keyboard ? (
          <KeyboardAvoidingView style={styles.flex} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
            {body}
          </KeyboardAvoidingView>
        ) : (
          body
        )}
      </View>
    </ScrollTitleContext.Provider>
  );
}

export type ScreenListProps<T> = ScreenBase &
  Omit<FlatListProps<T>, 'ListHeaderComponent' | 'refreshControl' | 'refreshing' | 'onRefresh'> & {
    /** Extra header content after the title/header (e.g. a section caption). */
    listHeader?: ReactElement | null;
    style?: StyleProp<ViewStyle>;
  };

const AnimatedFlatList = Animated.FlatList;

/** A FlatList screen with the same chrome as <Screen> (large title in the list header). */
export function ScreenList<T>(props: ScreenListProps<T>) {
  const { title, titleAccessory, onTitlePress, subtitle, subtitleMono, topBar, header, refreshing, onRefresh, tabBar = true, testID, listHeader, style, contentContainerStyle, onScroll, ...list } =
    props;
  const insets = useInsets();
  const bottom = useBottomClearance(tabBar);
  const tablet = useTabletColumn();
  const { y, ctx } = useScrollTitle(title);
  const userOnScroll = onScroll as ((e: NativeSyntheticEvent<NativeScrollEvent>) => void) | null | undefined;

  return (
    <ScrollTitleContext.Provider value={ctx}>
      <View style={[styles.screen, { paddingTop: insets.top }, style]} testID={testID}>
        {topBar}
        <AnimatedFlatList
          {...(list as object)}
          data={list.data as never}
          renderItem={list.renderItem as never}
          style={styles.flex}
          contentContainerStyle={[{ paddingBottom: bottom }, tablet ? styles.column : null, contentContainerStyle]}
          onScroll={Animated.event([{ nativeEvent: { contentOffset: { y } } }], { useNativeDriver: true, listener: userOnScroll ?? undefined })}
          scrollEventThrottle={16}
          keyboardShouldPersistTaps="handled"
          refreshControl={refreshControl(refreshing, onRefresh)}
          ListHeaderComponent={
            <>
              <Header title={title} titleAccessory={titleAccessory} onTitlePress={onTitlePress} subtitle={subtitle} subtitleMono={subtitleMono} header={header} />
              {listHeader}
            </>
          }
        />
      </View>
    </ScrollTitleContext.Provider>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.canvas },
  flex: { flex: 1 },
  column: { width: '100%', maxWidth: TABLET_COLUMN_MAX, alignSelf: 'center' },
});
