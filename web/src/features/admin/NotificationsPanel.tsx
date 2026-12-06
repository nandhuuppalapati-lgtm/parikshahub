import { useState } from 'react';
import type { AdminApi, CampaignStats } from '../../api/admin';
import { Alert, Button, Card, Field, Input, StatTile } from '../../components/ui';
import { useAction } from '../../hooks/useAction';
import { usePolling } from '../../hooks/usePolling';

/** Notify every candidate (SMS at the vendor's rate, WhatsApp for silent drops) and watch delivery. */
export function NotificationsPanel({ api }: { api: AdminApi }) {
  const [topic, setTopic] = useState('RESULT_REV_1');
  const [text, setText] = useState('ParikshaHub: results are published. Check yours at the portal.');
  const [stats, setStats] = useState<CampaignStats | null>(null);
  const { busy, feedback, run } = useAction();

  const watching = stats !== null && stats.reached < stats.audience;
  usePolling(() => void api.campaign(topic).then(setStats), 2000, watching);

  const start = () => run(async () => {
    const c = await api.createCampaign(topic, text);
    setStats(await api.campaign(topic));
    return `Queued for ${c.total.toLocaleString('en-IN')} candidates.`;
  });

  const count = (channel: string, status: string) => stats?.messages.find((m) => m.channel === channel && m.status === status)?.count ?? 0;
  return (
    <Card title="Notify candidates">
      <div className="form-grid">
        <Field label="Topic (once per topic)"><Input value={topic} onChange={(e) => setTopic(e.target.value.toUpperCase())} /></Field>
        <Field label="Message"><Input value={text} onChange={(e) => setText(e.target.value)} /></Field>
      </div>
      <div className="row">
        <Button busy={busy} onClick={start}>Send to everyone</Button>
        <Button variant="secondary" onClick={() => run(async () => setStats(await api.campaign(topic)))}>Show progress</Button>
      </div>
      {stats && (
        <div className="tiles">
          <StatTile label="Reached" value={`${stats.reached} / ${stats.audience}`} tone={stats.reached === stats.audience ? 'ok' : 'wait'} />
          <StatTile label="SMS delivered" value={count('SMS', 'DELIVERED')} hint={`${count('SMS', 'SENT')} awaiting receipt`} />
          <StatTile label="WhatsApp fallback" value={count('WHATSAPP', 'DELIVERED')} hint={`${count('WHATSAPP', 'QUEUED') + count('WHATSAPP', 'SENT')} in flight`} />
        </div>
      )}
      <Alert feedback={feedback} />
    </Card>
  );
}
