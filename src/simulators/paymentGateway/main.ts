import { config } from '../../shared/config';
import { createApp, finishApp, listen } from '../../shared/http/app';
import { PaymentGatewaySim } from './gateway';
import { gatewayRoutes } from './routes';

const sim = new PaymentGatewaySim(process.env.PROVIDER_WEBHOOK_SECRET ?? 'sim-webhook-secret');
const app = createApp({ jsonLimit: '5mb' }); // batch ledger queries carry many reference ids
app.use(gatewayRoutes(sim));
finishApp(app);
listen(app, config.port);
