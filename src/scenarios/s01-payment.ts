import type { ScenarioContext } from './context';

// Scenario 1: an applicant pays; the gateway times out, then the success callback arrives twice
// (one much later). The applicant must be charged exactly once.
// Variant: the callback wrongly says "failed" although the money was taken; the reconciler must
// correct it from the provider's status query.

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');

/** Registers a fresh candidate through the public API and submits a complete form. */
async function registeredCandidate(ctx: ScenarioContext): Promise<{ token: string; applicationId: string }> {
  const phone = `9${String(Date.now() % 1_000_000_000).padStart(9, '0')}`;
  const email = `c${phone}@example.test`;
  await ctx.api('POST', '/auth/register/start', { body: { phone, email } });
  const reg = await ctx.api('POST', '/auth/register/verify', {
    body: { phone, email, phoneOtp: await ctx.otp(phone, 'REGISTER'), emailOtp: await ctx.otp(email, 'REGISTER') },
  });
  const token = reg.body.token as string;
  await ctx.api('PUT', '/applications/me', { token, body: { name: 'Scenario One', dob: '1999-01-01', districts: [1, 2, 3] } });
  await ctx.api('PUT', '/applications/me/photo', { token, raw: PNG, contentType: 'image/png' });
  const app = await ctx.api('POST', '/applications/me/submit', { token });
  return { token, applicationId: app.body.id };
}

/** Starts the fee payment and completes checkout at the simulated gateway. Returns the checkout HTTP status. */
async function payAtGateway(ctx: ScenarioContext, token: string): Promise<number> {
  const order = await ctx.api('POST', '/applications/me/pay', { token });
  const path = new URL(order.body.checkoutUrl).pathname;
  const res = await fetch(`${ctx.paymentSim}${path}/pay`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
  return res.status;
}

async function moneyAndOrders(ctx: ScenarioContext, applicationId: string) {
  const [ledger, paid, events] = await Promise.all([
    ctx.sim('GET', `/v1/ledger/${applicationId}`),
    ctx.one('payment', `SELECT COUNT(*)::int AS n FROM payment_orders WHERE reference_id = $1 AND status = 'PAID'`, [applicationId]),
    ctx.one('payment', `SELECT COUNT(*)::int AS n FROM provider_events e JOIN payment_orders o ON o.id = e.order_id WHERE o.reference_id = $1`, [applicationId]),
  ]);
  return { ledger, paidOrders: paid.n, callbacks: events.n };
}

export async function scenario1(ctx: ScenarioContext): Promise<void> {
  await ctx.sim('POST', '/__reset');

  // --- duplicate (and late) success callbacks after a timeout ---
  await ctx.sim('POST', '/__faults', { payTimeout: true, duplicateCallback: true, duplicateDelayMs: 5000 });
  const a = await registeredCandidate(ctx);
  ctx.check('checkout timed out for the applicant (504)', (await payAtGateway(ctx, a.token)) === 504);
  await ctx.waitFor('application confirmed', async () => (await ctx.api('GET', '/applications/me', { token: a.token })).body.status === 'CONFIRMED', 30_000);
  await new Promise((r) => setTimeout(r, 6000)); // let the late duplicate arrive
  const m = await moneyAndOrders(ctx, a.applicationId);
  ctx.check('both callbacks reached us', m.callbacks === 2, m.callbacks);
  ctx.check('exactly one PAID order', m.paidOrders === 1, m.paidOrders);
  ctx.check('money taken exactly once (net Rs 500)', m.ledger.netPaise === 50_000 && m.ledger.captures === 1, m.ledger);
  const confirmed = await ctx.one('application', `SELECT COUNT(*)::int AS n FROM outbox WHERE type = 'application.confirmed.v1' AND payload->>'applicationId' = $1`, [a.applicationId]);
  ctx.check('application confirmed once (one event)', confirmed.n === 1, confirmed.n);

  // --- callback lies ("failed") while the money was taken ---
  await ctx.sim('POST', '/__faults', { payTimeout: false, duplicateCallback: false, callbackSaysFailed: true });
  const b = await registeredCandidate(ctx);
  await payAtGateway(ctx, b.token);
  await ctx.waitFor('reconciler corrects the order', async () =>
    (await ctx.api('GET', '/applications/me', { token: b.token })).body.status === 'CONFIRMED', 90_000, 2000);
  const mb = await moneyAndOrders(ctx, b.applicationId);
  ctx.check('lying "failed" callback corrected to PAID by the status query', mb.paidOrders === 1, mb);
  ctx.check('still charged exactly once', mb.ledger.netPaise === 50_000, mb.ledger);

  await ctx.sim('POST', '/__reset');
}
