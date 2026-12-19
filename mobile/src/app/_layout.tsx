// CORE — root layout: app providers (safe area, react-query, PC session, API, live connection) + the root stack.
import { AppProviders } from '@/core/shell/AppProviders';
import { RootNavigator } from '@/core/shell/RootNavigator';

/** Deep links into sheets / full-screen routes keep the tabs underneath. */
export const unstable_settings = { anchor: '(tabs)' };

export default function RootLayout() {
  return (
    <AppProviders>
      <RootNavigator />
    </AppProviders>
  );
}
