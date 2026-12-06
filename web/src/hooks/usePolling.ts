import { useEffect, useRef } from 'react';

/** Calls `tick` every `ms` while `active` (e.g. while a card is QUEUED or a run is RUNNING). */
export function usePolling(tick: () => void, ms: number, active: boolean): void {
  const latest = useRef(tick);
  latest.current = tick;
  useEffect(() => {
    if (!active) return undefined;
    const id = setInterval(() => latest.current(), ms);
    return () => clearInterval(id);
  }, [ms, active]);
}
