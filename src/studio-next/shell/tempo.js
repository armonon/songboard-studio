// Tempo from the header: its limits, and Tap (the last four taps, three seconds at most apart).
import { useRef } from 'react';

export const clampTempo = (bpm) => Math.max(40, Math.min(240, Math.round(bpm)));

export function useTap(onTempo) {
  const taps = useRef([]);
  return () => {
    const now = performance.now();
    taps.current = [...taps.current.filter((t) => now - t < 3000), now].slice(-4);
    if (taps.current.length > 1)
      onTempo((60000 * (taps.current.length - 1)) / (now - taps.current[0]));
  };
}
