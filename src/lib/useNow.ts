import { useEffect, useState } from 'react';
import { clockSkew } from './api';

/** The time now on the server's clock; renders again when the next of `moments` passes, so an open page does not go stale. */
export function useNow(moments: (string | null | undefined)[]): Date {
  const [device, setDevice] = useState(() => Date.now());
  const skew = clockSkew();
  const now = device + skew;
  const next = Math.min(...moments.map((m) => Date.parse(m ?? '')).filter((t) => t > now));
  useEffect(() => {
    if (next === Infinity) return;
    const tick = () => setDevice(Date.now());
    // A longer delay than 2^31 - 1 overflows and fires at once.
    const timer = setTimeout(tick, Math.min(Math.max(next - Date.now() - skew, 0) + 1, 2 ** 31 - 1));
    // A timer does not count the time a computer sleeps.
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [next, skew, device]);
  return new Date(now);
}
