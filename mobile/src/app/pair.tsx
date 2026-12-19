// CORE — pairing: PC address → six-digit code (design v2-00-first-run.jpg, middle). Screen in src/core/pairing.
import { useLocalSearchParams } from 'expo-router';
import { useMemo } from 'react';
import { isMockMode } from '@/core/api';
import { PairScreen } from '@/core/pairing';

export default function Pair() {
  const { address, code } = useLocalSearchParams<{ address?: string; code?: string }>();
  // Mock mode only (screenshots/demo): /pair?address=laptop&code=482 opens the code step pre-filled.
  // Never honoured in the real app — a link must not be able to point pairing at another server.
  const seed = useMemo(
    () => (isMockMode() && typeof address === 'string' && address ? { address, code: typeof code === 'string' ? code.slice(0, 5) : undefined } : undefined),
    [address, code],
  );
  return <PairScreen seed={seed} />;
}
