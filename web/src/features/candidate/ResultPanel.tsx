import type { Result } from '../../api/types';
import { Card, Empty, StatTile } from '../../components/ui';

/** The candidate's own result, with every earlier published revision (no silent changes). */
export function ResultPanel({ result, message }: { result: Result | null; message: string | null }) {
  if (!result) return <Card title="Result"><Empty>{message ?? 'Results are not published yet.'}</Empty></Card>;
  return (
    <Card title="Result" actions={<span className="muted">Revision {result.revision}</span>}>
      <div className="tiles">
        <StatTile label="Rank" value={result.rank.toLocaleString('en-IN')} tone="ok" />
        <StatTile label="Normalised marks" value={result.normalised.toFixed(2)} />
        <StatTile label="Raw marks" value={result.raw.toFixed(2)} hint={`Shift ${result.shift}`} />
      </div>
      {result.history.length > 1 && (
        <>
          <h3>Revisions</h3>
          <table className="table">
            <thead><tr><th>Revision</th><th>Published</th><th>Rank</th><th>Marks</th><th>Reason</th></tr></thead>
            <tbody>
              {result.history.map((h) => (
                <tr key={h.revision}>
                  <td>{h.revision}</td>
                  <td>{new Date(h.publishedAt).toLocaleString('en-IN')}</td>
                  <td>{h.rank ?? '-'}</td>
                  <td>{h.normalised ?? '-'}</td>
                  <td>{h.reason}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </>
      )}
    </Card>
  );
}
