/**
 * Tether detail — the short text after the PC name in the Live Tether pill ("1 running", "up 3h 12m").
 * The FOCUSED screen owns it: useSetTetherDetail(text) sets it while the screen is focused and clears it on blur/unmount.
 * Works without a navigator (tests) — then the component counts as focused.
 *
 * Focus is only needed for a side effect here (never for rendering), so it is read the way useFocusEffect does:
 * navigation.isFocused() inside the effect plus the focus/blur events — never during render, where it can be stale
 * (expo-router warns about that). useIsFocused() isn't used because it throws outside a navigator.
 */
import { NavigationContext } from 'expo-router/react-navigation';
import { createContext, useContext, useEffect, useId } from 'react';

export interface TetherDetailControl {
  set(owner: string, text: string | null): void;
  clear(owner: string): void;
}

export const TetherDetailContext = createContext<TetherDetailControl | null>(null);

/** Put `text` in the tether pill while this screen is focused (null = just the PC name). */
export function useSetTetherDetail(text: string | null | undefined): void {
  const control = useContext(TetherDetailContext);
  const nav = useContext(NavigationContext);
  const owner = useId();
  const value = text ?? null;
  useEffect(() => {
    if (!control) return;
    const show = () => control.set(owner, value);
    const hide = () => control.clear(owner);
    if (!nav) {
      show();
      return hide;
    }
    if (nav.isFocused()) show();
    const offFocus = nav.addListener('focus', show);
    const offBlur = nav.addListener('blur', hide);
    return () => {
      offFocus();
      offBlur();
      hide();
    };
  }, [control, nav, owner, value]);
}
