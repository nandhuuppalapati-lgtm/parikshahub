import { useEffect } from 'react';
import type { AdminApi } from '../../api/admin';
import { Button, Card, StatTile } from '../../components/ui';
import { usePolling } from '../../hooks/usePolling';
import { useResource } from '../../hooks/useResource';

const n = (v: number | undefined | null) => (v ?? 0).toLocaleString('en-IN');

/** One glance at every stage, refreshed every 5 seconds. Each source loads independently. */
export function Overview({ api, version }: { api: AdminApi; version: number }) {
  const demand = useResource(() => api.demand());
  const cards = useResource(() => api.cardStats());
  const scoring = useResource(() => api.scoringStatus());
  const results = useResource(() => api.resultsStatus());

  const reloadAll = () => {
    void demand.reload();
    void cards.reload();
    void scoring.reload();
    void results.reload();
  };
  usePolling(reloadAll, 5000, true);
  // After an admin action (version bumps), refresh at once instead of waiting for the next poll.
  useEffect(() => {
    if (version > 0) reloadAll();
  }, [version]);

  const short = (demand.data?.shortfall.seats ?? 0) + (demand.data?.shortfall.accessibleSeats ?? 0);
  const s = scoring.data?.sheets;
  return (
    <Card title="Overview" actions={<Button variant="ghost" onClick={reloadAll}>Refresh</Button>}>
      <div className="tiles">
        <StatTile label="Confirmed candidates" value={n(demand.data?.candidates)} />
        <StatTile label="Seats (all shifts)" value={n(demand.data?.totalSeats)} hint={`${n(demand.data?.accessibleSeats)} ground floor`} />
        <StatTile label="Capacity shortfall" value={n(short)} tone={short ? 'bad' : 'ok'} hint={short ? 'commit will be refused' : 'enough seats'} />
        <StatTile label="Admit cards ready" value={n(cards.data?.byStatus.READY)} hint={`${n(cards.data?.byStatus.QUEUED)} queued`} tone={cards.data?.byStatus.QUEUED ? 'wait' : undefined} />
        <StatTile label="Sheets scored" value={n(s?.scored)} hint={`${n((s?.received ?? 0) + (s?.read ?? 0))} pending`} />
        <StatTile label="Needs review" value={n(s?.needsReview)} tone={s?.needsReview ? 'bad' : undefined} />
        <StatTile label="Normalisation" value={scoring.data?.latestNormalisation ? `v${scoring.data.latestNormalisation.version}` : '-'} />
        <StatTile label="Results live" value={results.data?.liveRevision ? `rev ${results.data.liveRevision}` : 'not yet'} tone={results.data?.liveRevision ? 'ok' : undefined} />
      </div>
    </Card>
  );
}
