import { useCallback, useState } from 'react';

export interface Feedback {
  tone: 'success' | 'error' | 'info';
  text: string;
}

/**
 * Runs a user action: tracks "busy" (to disable buttons, so a double click can't send twice) and
 * turns the outcome into a message. The action may return a success text.
 */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<Feedback | null>(null);

  const run = useCallback(async (action: () => Promise<string | void>) => {
    setBusy(true);
    setFeedback(null);
    try {
      const text = await action();
      if (text) setFeedback({ tone: 'success', text });
    } catch (err) {
      setFeedback({ tone: 'error', text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }, []);

  return { busy, feedback, setFeedback, run };
}
