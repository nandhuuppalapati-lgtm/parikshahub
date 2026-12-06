import type { MouseEvent, ReactNode } from 'react';
import { navigate, ROUTES, type Route } from '../router';

// The look of a public recruitment-board portal: government strip, bilingual masthead, navigation
// bar, page title with breadcrumb, and a footer with the helpdesk. The board is fictional.

const TITLES: Record<Route, string> = {
  home: 'Welcome',
  candidate: 'Candidate services',
  results: 'Results',
  verify: 'Admit card verification',
  centre: 'Exam centre: attendance',
  hub: 'Scanning hub: answer sheets',
  admin: 'Board control room',
};

function Emblem() {
  return (
    <svg className="emblem" viewBox="0 0 64 64" aria-hidden>
      <circle cx="32" cy="32" r="30" fill="none" stroke="currentColor" strokeWidth="3" />
      <circle cx="32" cy="32" r="21" fill="none" stroke="currentColor" strokeWidth="1.5" />
      <path d="M32 14l4 10h10l-8 6 3 10-9-6-9 6 3-10-8-6h10z" fill="currentColor" />
      <path d="M18 46h28" stroke="currentColor" strokeWidth="3" />
    </svg>
  );
}

export function Layout({ route, children }: { route: Route; children: ReactNode }) {
  const go = (r: Route) => (e: MouseEvent) => {
    e.preventDefault();
    navigate(r);
  };
  return (
    <div className="app">
      <div className="gov-strip">
        <span>Government of Saptagiri</span>
        <span className="gov-strip-right">Demo portal · <a href="#main">Skip to main content</a></span>
      </div>
      <header className="masthead">
        <a href="#/home" className="masthead-brand" onClick={go('home')}>
          <Emblem />
          <span>
            <span className="board-te" lang="te">సప్తగిరి రాష్ట్ర నియామక మండలి</span>
            <span className="board-en">Saptagiri State Recruitment Board</span>
            <span className="board-sub">Combined Recruitment Examination 2026</span>
          </span>
        </a>
        <div className="masthead-help">
          <span>Helpdesk</span>
          <strong>1800-000-0000</strong>
          <small>10:00 to 18:00, all days</small>
        </div>
      </header>
      <nav className="navbar" aria-label="Main">
        {ROUTES.map((r) => (
          <a key={r.id} href={`#/${r.id}`} className={r.id === route ? 'active' : ''} onClick={go(r.id)}>{r.label}</a>
        ))}
      </nav>
      {route !== 'home' && (
        <div className="page-title">
          <div className="page-title-inner">
            <span className="crumbs"><a href="#/home" onClick={go('home')}>Home</a> / {TITLES[route]}</span>
            <h1>{TITLES[route]}</h1>
          </div>
        </div>
      )}
      <main id="main" className="content">{children}</main>
      <footer className="footer">
        <div className="footer-inner">
          <div>
            <strong>Saptagiri State Recruitment Board</strong>
            <p>Demo environment: payments, SMS and email are simulated. No real personal data.</p>
          </div>
          <div>
            <strong>Contact</strong>
            <p>Helpdesk 1800-000-0000 · helpdesk@ssrb.example</p>
          </div>
          <div>
            <strong>Policies</strong>
            <p>Privacy · Accessibility · Terms of use</p>
          </div>
        </div>
      </footer>
    </div>
  );
}
