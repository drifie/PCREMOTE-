// CORE — web tab layout: expo-router/ui headless tabs drawn as the design's floating glass pill.
import { TabList, TabSlot, Tabs, TabTrigger } from 'expo-router/ui';
import { StyleSheet } from 'react-native';
import { TabBarPill, TabButton } from '@/core/shell/GlassTabBar';
import { TABS } from '@/core/shell/tabs';
import { colors } from '@/shared/tokens';

export default function TabsLayout() {
  return (
    <Tabs style={styles.root}>
      <TabSlot style={styles.root} />
      <TabList asChild>
        <TabBarPill>
          {TABS.map((tab) => (
            <TabTrigger key={tab.name} name={tab.name} href={tab.href} asChild>
              <TabButton tab={tab} />
            </TabTrigger>
          ))}
        </TabBarPill>
      </TabList>
    </Tabs>
  );
}

const styles = StyleSheet.create({ root: { flex: 1, backgroundColor: colors.canvas } });
