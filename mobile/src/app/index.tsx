// CORE — entry route: paired → Claude tab, not paired → Welcome. Nothing while the saved PC loads (splash covers it).
// It is also what the root stack's pairing guard puts in place of Welcome/Pair once a PC is paired (RootNavigator).
// That replacement screen never gets a navigation "focus" event, so <Redirect> (which waits for focus) would leave
// it blank; the redirect runs from a plain effect instead.
import { router } from 'expo-router';
import { useEffect } from 'react';
import { usePcSession } from '@/core/api';

export default function Index() {
  const { status } = usePcSession();
  const target = status === 'loading' ? null : status === 'paired' ? '/claude' : '/welcome';
  useEffect(() => {
    if (target) router.replace(target);
  }, [target]);
  return null;
}
