/**
 * How much of a full-height form sheet the software keyboard covers (iOS), to pad the sheet's bottom by.
 *
 * RN's KeyboardAvoidingView gets this wrong inside a sheet: it compares its own frame — measured relative to the
 * sheet — with the keyboard's top edge in WINDOW coordinates, so it comes out short by the sheet's top offset
 * (~50–60pt) and whatever sits at the bottom (New Session's accessory bar) ends up behind the keyboard.
 * Our sheets use the large detent only (RootNavigator: sheetAllowedDetents [1]), so the sheet ends at the bottom of
 * the window and the covered part is simply `window height − keyboard top`. That holds while the sheet is still
 * sliding in (the keyboard of an autoFocus field comes up during the presentation), which measuring the view would not.
 *
 * Changes ride the keyboard's own animation (LayoutAnimation, as KeyboardAvoidingView does).
 * Android resizes the window for the keyboard itself → always 0 there.
 */
import { useEffect, useRef, useState } from 'react';
import { Dimensions, Keyboard, LayoutAnimation, Platform, type KeyboardEvent } from 'react-native';

/** Pure: the covered height for a keyboard event (null = keyboard gone). */
export function keyboardOverlap(e: KeyboardEvent | null, windowHeight: number): number {
  if (!e) return 0;
  return Math.max(0, Math.round(windowHeight - e.endCoordinates.screenY));
}

export function useKeyboardInset(): number {
  const [inset, setInset] = useState(0);
  const current = useRef(0);

  useEffect(() => {
    if (Platform.OS !== 'ios') return;
    const apply = (e: KeyboardEvent, gone = false) => {
      const next = gone ? 0 : keyboardOverlap(e, Dimensions.get('window').height);
      if (next === current.current) return;
      current.current = next;
      if (e.duration) {
        const type = (e.easing && LayoutAnimation.Types[e.easing as keyof typeof LayoutAnimation.Types]) || 'keyboard';
        LayoutAnimation.configureNext({ duration: Math.max(e.duration, 10), update: { duration: Math.max(e.duration, 10), type } });
      }
      setInset(next);
    };
    const subs = [Keyboard.addListener('keyboardWillChangeFrame', apply), Keyboard.addListener('keyboardWillHide', (e) => apply(e, true))];
    return () => subs.forEach((s) => s.remove());
  }, []);

  return inset;
}
