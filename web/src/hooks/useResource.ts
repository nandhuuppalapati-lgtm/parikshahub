import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Loads data and exposes reload(). Errors are kept (not thrown) so a screen can show "not yet"
 * states, e.g. "results are not published yet" (403) as a normal message. Reloads when `deps` change.
 */
export function useResource<T>(loader: () => Promise<T>, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const latest = useRef(loader);
  latest.current = loader;

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      setData(await latest.current());
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void reload();
  }, [reload, ...deps]);

  return { data, error, loading, reload };
}
