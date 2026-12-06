import { navigate, type Route } from '../../router';

// The landing page every recruitment portal has: what's new, quick actions, important dates,
// instructions. Content is static for the demo exam cycle.

const NEWS = [
  'Results of the Combined Recruitment Examination 2026 will be published on the announced date and time.',
  'Provisional answer keys are available; objections can be filed online (Rs 100 per question).',
  'Admit cards are available for download. Verify any admit card by scanning its QR code.',
  'Beware of fake websites: the Board never asks for fees outside this portal.',
];

const ACTIONS: { route: Route; title: string; text: string; icon: string }[] = [
  { route: 'candidate', title: 'Apply online', text: 'Register with your mobile and email, fill the form and pay the fee.', icon: '📝' },
  { route: 'candidate', title: 'Download admit card', text: 'Log in to see your centre, shift and seat, and download the card.', icon: '🎫' },
  { route: 'candidate', title: 'Answer key and objections', text: 'File an objection to a question of your paper.', icon: '⚖️' },
  { route: 'results', title: 'Results', text: 'Check your rank and marks with your application id and date of birth.', icon: '📊' },
  { route: 'verify', title: 'Verify admit card', text: 'For exam centres: check that an admit card is genuine and current.', icon: '✅' },
  { route: 'admin', title: 'Board login', text: 'Allocation, scoring, publication and notifications.', icon: '🏛️' },
];

const DATES: [string, string][] = [
  ['Online application', 'Open'],
  ['Last date for fee payment', 'Two days after the application window closes'],
  ['Admit card download', 'Seven days before the examination'],
  ['Examination (3 shifts)', 'Day 1: 10:00 and 15:00 · Day 2: 10:00'],
  ['Provisional answer key and objections', 'Three days after the examination'],
  ['Results', 'On the announced date, at the announced minute'],
];

export function Home() {
  return (
    <div className="home">
      <div className="ticker" role="region" aria-label="What's new">
        <span className="ticker-label">What's new</span>
        <div className="ticker-track"><div className="ticker-items">{[...NEWS, ...NEWS].map((n, i) => <span key={i}>{n}</span>)}</div></div>
      </div>

      <section className="hero">
        <div>
          <h1>Combined Recruitment Examination 2026</h1>
          <p>About 3,200 posts across 40 departments of the Government of Saptagiri. One written examination in three shifts at 450 centres in 30 districts.</p>
          <div className="row">
            <button className="btn btn-primary btn-lg" onClick={() => navigate('candidate')}>Apply online</button>
            <button className="btn btn-secondary btn-lg" onClick={() => navigate('results')}>Check result</button>
          </div>
        </div>
        <ul className="hero-facts">
          <li><strong>3,200</strong><span>posts</span></li>
          <li><strong>450</strong><span>exam centres</span></li>
          <li><strong>30</strong><span>districts</span></li>
          <li><strong>Rs 500</strong><span>fee (waivers apply)</span></li>
        </ul>
      </section>

      <div className="action-grid">
        {ACTIONS.map((a) => (
          <a key={a.title} href={`#/${a.route}`} className="action" onClick={(e) => { e.preventDefault(); navigate(a.route); }}>
            <span className="action-icon" aria-hidden>{a.icon}</span>
            <strong>{a.title}</strong>
            <span>{a.text}</span>
          </a>
        ))}
      </div>

      <div className="grid-2">
        <section className="card">
          <header className="card-head"><h2>Important dates</h2></header>
          <table className="table">
            <tbody>{DATES.map(([what, when]) => <tr key={what}><th scope="row">{what}</th><td>{when}</td></tr>)}</tbody>
          </table>
        </section>
        <section className="card">
          <header className="card-head"><h2>Instructions to candidates</h2></header>
          <ol className="instructions">
            <li>Keep your mobile number and email ready; both are verified with one-time codes.</li>
            <li>Choose three different districts in order of preference. Seats are given by preference first, then application time.</li>
            <li>Candidates who need a ground-floor seat or a scribe must say so in the form.</li>
            <li>Pay only through this portal. If the payment page times out, do not pay again: it is checked automatically.</li>
            <li>Carry the latest version of your admit card. Older versions stop verifying when a new one is issued.</li>
          </ol>
        </section>
      </div>
    </div>
  );
}
