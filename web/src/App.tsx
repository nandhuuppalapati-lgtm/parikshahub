import { Layout } from './components/Layout';
import { AdminConsole } from './features/admin/AdminConsole';
import { CandidatePortal } from './features/candidate/CandidatePortal';
import { CentreConsole } from './features/centre/CentreConsole';
import { Home } from './features/home/Home';
import { HubConsole } from './features/hub/HubConsole';
import { ResultLookup } from './features/public/ResultLookup';
import { VerifyCard } from './features/public/VerifyCard';
import { useRoute } from './router';

const SCREENS = {
  home: Home,
  candidate: CandidatePortal,
  results: ResultLookup,
  verify: VerifyCard,
  centre: CentreConsole,
  hub: HubConsole,
  admin: AdminConsole,
};

export function App() {
  const route = useRoute();
  const Screen = SCREENS[route];
  return (
    <Layout route={route}>
      <Screen />
    </Layout>
  );
}
