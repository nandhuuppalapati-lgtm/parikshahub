import { Router } from 'express';
import { z } from 'zod';
import { notFound, unavailable } from '../../shared/http/errors';
import type { PaymentGatewaySim } from './gateway';

const createOrderSchema = z.object({
  merchantOrderId: z.string().min(1),
  referenceId: z.string().min(1),
  amountPaise: z.number().int().positive(),
  callbackUrl: z.url(),
});
const paySchema = z.object({ outcome: z.enum(['success', 'failure']).default('success') });
const refundSchema = z.object({ paymentId: z.string().min(1), amountPaise: z.number().int().positive(), idempotencyKey: z.string().min(1) });

export function gatewayRoutes(sim: PaymentGatewaySim): Router {
  const r = Router();

  // Fault switch "down": the provider API is unreachable.
  r.use('/v1', (_req, _res, next) => next(sim.faults.down ? unavailable('gateway down (simulated)') : undefined));

  r.post('/v1/orders', (req, res) => {
    const o = sim.createOrder(createOrderSchema.parse(req.body));
    res.status(201).json({ id: o.id, status: o.status });
  });

  r.get('/v1/orders/:id', (req, res) => {
    const o = sim.getOrder(req.params.id);
    if (!o) throw notFound('order');
    res.json({ id: o.id, status: o.status, paymentId: o.paymentId ?? null, amountPaise: o.amountPaise });
  });

  // A minimal checkout page for people trying the demo in a browser.
  r.get('/checkout/:id', (req, res) => {
    const o = sim.getOrder(req.params.id);
    if (!o) throw notFound('order');
    const id = JSON.stringify(o.id);
    res.type('html').send(`<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>Checkout (simulator)</title><style>body{font-family:system-ui;max-width:420px;margin:40px auto;padding:0 16px}button{padding:10px 16px;margin-right:8px}</style></head>
<body><h2>Payment gateway simulator</h2><p>Amount: Rs ${(o.amountPaise / 100).toFixed(2)}<br>Status: <b id="s">${o.status}</b></p>
<button onclick="pay('success')">Pay</button><button onclick="pay('failure')">Fail</button>
<p id="m"></p><script>
async function pay(outcome){document.getElementById('m').textContent='Processing...';
const r=await fetch('/checkout/'+encodeURIComponent(${id})+'/pay',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({outcome})});
const b=await r.json().catch(()=>({}));document.getElementById('s').textContent=b.status||('HTTP '+r.status);
document.getElementById('m').textContent=r.ok?'Done. Go back to the portal and refresh.':'The gateway timed out. The money may still have been taken; the portal will show the truth shortly.';}
</script></body></html>`);
  });

  // The candidate "completes checkout" (called by the scenario runner acting as the candidate).
  r.post('/checkout/:id/pay', async (req, res) => {
    const { outcome } = paySchema.parse(req.body ?? {});
    const o = sim.pay(req.params.id, outcome);
    if (!o) throw notFound('order');
    if (sim.faults.payTimeout) {
      await new Promise((resolve) => setTimeout(resolve, 2000));
      res.status(504).json({ error: 'gateway timeout (simulated); the money may still have been taken' });
      return;
    }
    res.json({ id: o.id, status: o.status });
  });

  r.post('/v1/refunds', (req, res) => {
    res.status(201).json(sim.refund(refundSchema.parse(req.body)));
  });

  // ---- test controls ----
  r.get('/v1/ledger/:referenceId', (req, res) => {
    res.json(sim.ledger(req.params.referenceId));
  });
  r.post('/v1/ledger', (req, res) => {
    res.json(sim.ledgerMany(z.array(z.string()).max(100_000).parse(req.body?.referenceIds)));
  });
  r.get('/__faults', (_req, res) => {
    res.json(sim.faults);
  });
  r.post('/__faults', (req, res) => {
    sim.faults = { ...sim.faults, ...req.body };
    res.json(sim.faults);
  });
  r.post('/__reset', (_req, res) => {
    sim.reset();
    res.json({ ok: true });
  });

  return r;
}
