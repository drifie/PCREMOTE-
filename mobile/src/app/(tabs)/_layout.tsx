// CORE — iPhone tab bar: NativeTabs = the system iOS 26 floating Liquid Glass pill (Claude · Files · Media · PC).
// The web build uses _layout.web.tsx (same tabs drawn as a glass pill) so screenshots match.
import { NativeTabs } from 'expo-router/native-tabs';
import { TABS } from '@/core/shell/tabs';
import { colors } from '@/shared/tokens';

const MATERIAL = { claude: 'chat_bubble', files: 'folder', media: 'photo_library', pc: 'desktop_windows' } as const;

export default function TabsLayout() {
  return (
    <NativeTabs tintColor={colors.accent} labelStyle={{ fontSize: 10.5, fontWeight: '600' }}>
      {TABS.map((tab) => (
        <NativeTabs.Trigger key={tab.name} name={tab.name}>
          <NativeTabs.Trigger.Icon sf={{ default: tab.sf, selected: tab.sfSelected }} md={MATERIAL[tab.name]} />
          <NativeTabs.Trigger.Label>{tab.title}</NativeTabs.Trigger.Label>
        </NativeTabs.Trigger>
      ))}
    </NativeTabs>
  );
}
