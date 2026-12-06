import { useEffect, useState } from 'react';

// A tiny hash router: a handful of screens don't justify a routing library.

export type Route = 'home' | 'candidate' | 'results' | 'verify' | 'centre' | 'hub' | 'admin';

export const ROUTES: { id: Route; label: string }[] = [
  { id: 'home', label: 'Home' },
  { id: 'candidate', label: 'Apply / Candidate login' },
  { id: 'results', label: 'Results' },
  { id: 'verify', label: 'Verify admit card' },
  { id: 'centre', label: 'Exam centre' },
  { id: 'hub', label: 'Scanning hub' },
  { id: 'admin', label: 'Board login' },
];

function current(): Route {
  // A scanned admit card QR code opens /?verify=<token>
  if (new URLSearchParams(location.search).has('verify')) return 'verify';
  const id = location.hash.replace(/^#\//, '') as Route;
  return ROUTES.some((r) => r.id === id) ? id : 'home';
}

export function navigate(route: Route): void {
  if (location.search) history.replaceState(null, '', `/#/${route}`);
  location.hash = `/${route}`;
}

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(current);
  useEffect(() => {
    const onChange = () => {
      setRoute(current());
      window.scrollTo(0, 0);
    };
    window.addEventListener('hashchange', onChange);
    return () => window.removeEventListener('hashchange', onChange);
  }, []);
  return route;
}
