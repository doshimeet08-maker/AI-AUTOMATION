import React, { useState } from 'react';

interface LandingPageProps {
  onSignIn: () => void;
  authReady: boolean;
  authError: string | null;
  isEmbedded: boolean;
  standaloneUrl: string;
  isSignedIn: boolean;
  onBackToDashboard?: () => void;
}

const FAQS = [
  {
    q: 'Do customers need to scan a QR code or download an app?',
    a: 'No. Your cafe reception simply logs their name, WhatsApp number, birthday, and 4-digit physical card ID in 10 seconds on Visit #1. Return visits take 2 seconds by entering their card ID or phone number.'
  },
  {
    q: 'Do I need to change my existing cafe POS or billing machine?',
    a: 'Not at all. Sugar Rocktech runs in a single browser tab next to your billing counter with zero POS hardware changes.'
  },
  {
    q: 'Where is our cafe and customer data kept?',
    a: 'Every cafe account has its own isolated database ledger. Only your cafe staff and your assigned agency team can view your customer list and visit history.'
  },
  {
    q: 'Can one agency manage multiple cafe accounts from here?',
    a: 'Yes. You create cafe owner accounts under one platform, track repeat visits and bill spend for each cafe, and run automated birthday, win-back, and festival WhatsApp campaigns.'
  }
];

interface ReportItem {
  label: string;
  meaning: string;
}

const SALES_ITEMS: ReportItem[] = [
  { label: 'Total sales', meaning: 'All money collected at your counter in one clear number.' },
  { label: 'Daily, weekly & monthly sales', meaning: 'See today, this week, and this month side by side.' },
  { label: 'Average bill per order', meaning: 'How much a typical guest spends in one visit (also called AOV).' },
  { label: 'Total bills recorded', meaning: 'Count of every completed visit logged at reception.' },
  { label: 'Sales growth (%)', meaning: 'Whether sales went up or down compared to the last period.' },
  { label: 'Best-performing days', meaning: 'Spot busy days to schedule staff and slow days to run offers.' }
];

const CUSTOMER_ITEMS: ReportItem[] = [
  { label: 'Total customers', meaning: 'Everyone saved in your café loyalty list.' },
  { label: 'New customers', meaning: 'First-time visitors who just joined.' },
  { label: 'Returning customers', meaning: 'Guests who came back for a second visit or more.' },
  { label: 'Repeat visit rate', meaning: 'Out of every 100 guests, how many come back again.' },
  { label: 'How often guests visit', meaning: 'Average number of visits made per customer.' },
  { label: 'Average spend per guest', meaning: 'How much money one customer usually brings in over time.' }
];

const RFM_PILLARS = [
  { code: 'R', title: 'Recency', desc: 'How recently a guest visited your café.' },
  { code: 'F', title: 'Frequency', desc: 'How often they come back.' },
  { code: 'M', title: 'Monetary', desc: 'How much money they spend.' }
];

const RFM_SEGMENTS = [
  {
    name: 'Champions',
    tone: 'mint',
    meaning: 'Visited recently, come often, and spend the most.',
    action: 'Thank them with VIP perks or early specials.'
  },
  {
    name: 'Loyal',
    tone: 'emerald',
    meaning: 'Your regular, steady customers.',
    action: 'Reward them with a free drink size upgrade.'
  },
  {
    name: 'Potential loyalists',
    tone: 'soft',
    meaning: 'Promising new customers starting to return.',
    action: 'Send a friendly 2nd or 3rd-visit bonus.'
  },
  {
    name: 'At risk',
    tone: 'warn',
    meaning: 'Used to visit regularly, but stopped coming lately.',
    action: 'Send a “We miss you” WhatsApp coupon.'
  },
  {
    name: 'Lost',
    tone: 'danger',
    meaning: 'Have not visited in a very long time.',
    action: 'Try one last win-back offer to bring them in.'
  }
];

const RETENTION_ITEMS: ReportItem[] = [
  { label: 'Repeat visit rate', meaning: 'Share of guests who return after visit #1.' },
  { label: 'Month-by-month loyalty', meaning: 'See if last month’s new guests are still visiting.' },
  { label: 'Inactive customers', meaning: 'Spot guests who went quiet before they forget you.' },
  { label: 'Gap between visits', meaning: 'Typical number of days between one visit and the next.' },
  { label: 'New vs returning trend', meaning: 'Know if growth comes from new walk-ins or regulars.' }
];

const COUPON_ITEMS: ReportItem[] = [
  { label: 'Coupons sent', meaning: 'How many offers were shared with guests.' },
  { label: 'Coupons used', meaning: 'How many guests actually redeemed their offer.' },
  { label: 'Usage rate (%)', meaning: 'Out of 100 coupons sent, how many got used.' },
  { label: 'Sales from coupons', meaning: 'Bill money earned when guests redeemed offers.' },
  { label: 'Campaign comparison', meaning: 'See whether birthday, win-back, or festival offers did best.' }
];

const AGENCY_ITEMS: ReportItem[] = [
  { label: 'Compare cafés', meaning: 'See every partner outlet side by side in one view.' },
  { label: 'Compare sales', meaning: 'Spot top-earning cafés and quieter locations instantly.' },
  { label: 'Compare repeat rates', meaning: 'Find which cafés keep guests coming back best.' },
  { label: 'Spot declining cafés', meaning: 'Get an early flag when a café’s sales or visits drop.' },
  { label: 'All-café customer totals', meaning: 'View combined customer numbers across your full network.' }
];

type ReportAudience = 'all' | 'cafe' | 'agency';

export default function LandingPage({
  onSignIn,
  authReady,
  authError,
  isEmbedded,
  standaloneUrl,
  isSignedIn,
  onBackToDashboard
}: LandingPageProps) {
  const [yearly, setYearly] = useState(false);
  const [reportAudience, setReportAudience] = useState<ReportAudience>('all');
  const [openFaq, setOpenFaq] = useState<number>(0);
  const [leadContact, setLeadContact] = useState('');
  const [leadSubmitted, setLeadSubmitted] = useState(false);
  const [waNumber, setWaNumber] = useState('1234567890');

  const starterPrice = yearly ? '2,800' : '3,500';
  const proPrice = yearly ? '3,200' : '4,000';
  const showCafeReports = reportAudience === 'all' || reportAudience === 'cafe';
  const showAgencyReports = reportAudience === 'all' || reportAudience === 'agency';

  function handleLeadSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (!leadContact.trim()) return;
    setLeadSubmitted(true);
    setLeadContact('');
  }

  return (
    <div className="lp-page">
      {/* Top Navbar */}
      <header className="lp-nav">
        <div className="lp-nav-inner">
          <a href="#top" className="lp-logo">
            <span className="lp-logo-badge">
              <svg width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2.2" viewBox="0 0 24 24">
                <path strokeLinecap="round" strokeLinejoin="round" d="M18 8h1a4 4 0 010 8h-1M2 8h16v9a4 4 0 01-4 4H6a4 4 0 01-4-4V8z" />
              </svg>
            </span>
            <span>Sugar Rocktech</span>
          </a>

          <nav className="lp-nav-links" aria-label="Primary">
            <a href="#features">Features</a>
            <a href="#analytics">Reports (A–F)</a>
            <a href="#how-it-works">How it works</a>
            <a href="#pricing">Pricing</a>
            <a href="#faq">FAQ</a>
          </nav>

          <div className="lp-nav-actions">
            {isSignedIn && onBackToDashboard ? (
              <button type="button" className="lp-btn-mint" onClick={onBackToDashboard}>
                Open Dashboard
              </button>
            ) : (
              <>
                <button type="button" className="lp-btn-outline" onClick={onSignIn} disabled={!authReady}>
                  Sign in
                </button>
                <button type="button" className="lp-btn-mint" onClick={onSignIn} disabled={!authReady}>
                  Start free pilot
                </button>
              </>
            )}
          </div>
        </div>
      </header>

      {authError && (
        <div className="lp-container" style={{ paddingTop: '16px' }}>
          <div className="banner banner-error" role="alert">
            <span>{authError}</span>
            {(isEmbedded || standaloneUrl) && (
              <a href={standaloneUrl} target="_blank" rel="noopener noreferrer" className="lp-btn-mint">
                Open in Browser to Sign In
              </a>
            )}
          </div>
        </div>
      )}

      {/* Hero Section */}
      <section id="top" className="lp-hero">
        <div className="lp-container lp-hero-grid">
          <div>
            <div className="lp-eyebrow">FOR CAFE OWNERS &amp; AGENCIES</div>
            <h1 className="lp-serif">
              Every cafe guest, <em>in one calm loop.</em>
            </h1>
            <p className="lp-hero-sub">
              Sugar Rocktech turns walk-in guests into weekly regulars. Log physical loyalty cards at reception in two seconds and let automated WhatsApp offers bring them back on birthdays, weekends, and festivals.
            </p>
            <div className="lp-hero-cta">
              <button
                type="button"
                className="lp-btn-mint"
                onClick={isSignedIn && onBackToDashboard ? onBackToDashboard : onSignIn}
                disabled={!authReady}
              >
                {isSignedIn ? 'Open Your Dashboard' : 'Start your 14-day free pilot'}
              </button>
              <a href="#how-it-works" className="lp-btn-outline">
                See how it works
              </a>
            </div>
            <div className="lp-hero-note">No QR scanning required &bull; Zero POS hardware changes</div>
          </div>

          {/* Interactive-style Board Preview */}
          <div className="lp-preview" aria-label="Cafe retention board preview">
            <div className="lp-preview-top">
              <div className="lp-dots">
                <span />
                <span />
                <span />
              </div>
              <span>Roast &amp; Co. — Guest Loop</span>
            </div>

            <div className="lp-kanban">
              <div className="lp-col">
                <div className="lp-col-title">Weekly Regulars</div>
                <div className="lp-mini-card">
                  <div className="lp-mini-tag">CARD #7310</div>
                  <div style={{ fontWeight: 600 }}>Priya Nair</div>
                  <div style={{ color: 'var(--lp-muted)', fontSize: '0.7rem' }}>6 visits &bull; VIP Perk</div>
                </div>
                <div className="lp-mini-card">
                  <div className="lp-mini-tag">CARD #4829</div>
                  <div style={{ fontWeight: 600 }}>Aarav Mehta</div>
                  <div style={{ color: 'var(--lp-muted)', fontSize: '0.7rem' }}>4 visits &bull; ₹1,640</div>
                </div>
              </div>

              <div className="lp-col">
                <div className="lp-col-title">Birthday Week</div>
                <div className="lp-mini-card">
                  <div className="lp-mini-tag">FREE COFFEE</div>
                  <div style={{ fontWeight: 600 }}>Riya Deshmukh</div>
                  <div style={{ color: 'var(--lp-muted)', fontSize: '0.7rem' }}>Bring 2 friends</div>
                </div>
                <div className="lp-mini-card">
                  <div className="lp-mini-tag">SCHEDULED</div>
                  <div style={{ fontWeight: 600 }}>Siddharth K.</div>
                  <div style={{ color: 'var(--lp-muted)', fontSize: '0.7rem' }}>Sent on WhatsApp</div>
                </div>
              </div>

              <div className="lp-col">
                <div className="lp-col-title">Win-Back 21d+</div>
                <div className="lp-mini-card">
                  <div className="lp-mini-tag">₹100 OFF</div>
                  <div style={{ fontWeight: 600 }}>Kabir Joshi</div>
                  <div style={{ color: 'var(--lp-muted)', fontSize: '0.7rem' }}>Inactive 28 days</div>
                </div>
              </div>
            </div>

            <div className="lp-chart-box">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline' }}>
                <div>
                  <div style={{ fontSize: '0.72rem', color: 'var(--lp-muted)' }}>Repeat visit rate</div>
                  <div className="tabular" style={{ fontSize: '1.65rem', fontWeight: 700, color: 'var(--lp-mint)' }}>78%</div>
                </div>
                <span style={{ fontSize: '0.72rem', color: 'var(--lp-muted)' }}>Last 7 days</span>
              </div>
              <div className="lp-bars">
                {[36, 48, 42, 54, 72, 88, 76].map((h, i) => (
                  <div key={i} className={`lp-bar ${i >= 4 ? 'hi' : ''}`} style={{ height: `${h}%` }} />
                ))}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Features Bento Section */}
      <section id="features" className="lp-section lp-section-alt">
        <div className="lp-container">
          <div className="lp-sec-head">
            <div>
              <div className="lp-eyebrow">THE PLATFORM</div>
              <h2 className="lp-serif lp-sec-title">Everything your cafe needs to stay top-of-mind.</h2>
            </div>
            <p className="lp-sec-desc">
              Built for busy billing counters and marketing agencies—not bloated spreadsheets.
            </p>
          </div>

          <div className="lp-bento-top">
            <div className="lp-feat-card">
              <div className="lp-feat-icon">
                <svg width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M3 10h18M7 15h1m4 0h1m-7 4h12a3 3 0 003-3V8a3 3 0 00-3-3H6a3 3 0 00-3 3v8a3 3 0 003 3z" />
                </svg>
              </div>
              <h3>Physical cards + fast counter lookup</h3>
              <p>Keep the tactile physical loyalty cards your regulars already love, backed by live digital tracking at reception.</p>
              <ul className="lp-feat-list">
                <li>Register name, WhatsApp number &amp; birthday once</li>
                <li>Log repeat visits in 2 seconds by 4-digit card ID</li>
                <li>Lock redeemed offers to stop duplicate claims</li>
              </ul>
            </div>

            <div className="lp-feat-card">
              <div className="lp-feat-icon">
                <svg width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M8 10h.01M12 10h.01M16 10h.01M9 16H5a2 2 0 01-2-2V6a2 2 0 012-2h14a2 2 0 012 2v8a2 2 0 01-2 2h-5l-5 5v-5z" />
                </svg>
              </div>
              <h3>Automated WhatsApp campaigns</h3>
              <p>Smart triggers reach guests right before their birthday, on festival evenings, or after 21 inactive days.</p>
              <ul className="lp-feat-list">
                <li>Margin-safe perks for weekly regulars</li>
                <li>Direct ₹ ROI and message cost tracking</li>
              </ul>
            </div>
          </div>

          <div className="lp-bento-bot">
            <div className="lp-feat-card">
              <div className="lp-feat-icon">
                <svg width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M9 19v-6a2 2 0 00-2-2H5a2 2 0 00-2 2v6a2 2 0 002 2h2a2 2 0 002-2zm0 0V9a2 2 0 012-2h2a2 2 0 012 2v10m-6 0a2 2 0 002 2h2a2 2 0 002-2m0 0V5a2 2 0 012-2h2a2 2 0 012 2v14a2 2 0 01-2 2h-2a2 2 0 01-2-2z" />
                </svg>
              </div>
              <h3>Cohorts you can act on</h3>
              <p>Instant statistical segments highlight weekly VIPs, upcoming birthdays, and guests at risk of churning.</p>
            </div>

            <div className="lp-feat-card">
              <div className="lp-feat-icon">
                <svg width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M19 21V5a2 2 0 00-2-2H7a2 2 0 00-2 2v16m14 0h2m-2 0h-5m-9 0H3m2 0h5M9 7h1m-1 4h1m4-4h1m-1 4h1m-5 10v-5a1 1 0 011-1h2a1 1 0 011 1v5m-4 0h4" />
                </svg>
              </div>
              <h3>Agency multi-cafe control</h3>
              <p>Create isolated cafe owner accounts from one dashboard, inspect records, and manage active or pilot status.</p>
            </div>

            <div className="lp-feat-card">
              <div className="lp-feat-icon">
                <svg width="16" height="16" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24">
                  <path strokeLinecap="round" strokeLinejoin="round" d="M12 15v2m-6 4h12a2 2 0 002-2v-6a2 2 0 00-2-2H6a2 2 0 00-2 2v6a2 2 0 002 2zm10-10V7a4 4 0 00-8 0v4h8z" />
                </svg>
              </div>
              <h3>Private by default</h3>
              <p>Each cafe sees only its own customer ledger and bills—zero cross-cafe data exposure.</p>
            </div>
          </div>
        </div>
      </section>

      {/* Simple Reports & Insights (A to F) */}
      <section id="analytics" className="lp-section" aria-labelledby="analytics-heading">
        <div className="lp-container">
          <div className="lp-sec-head">
            <div>
              <div className="lp-eyebrow">SIMPLE REPORTS &bull; A TO F</div>
              <h2 id="analytics-heading" className="lp-serif lp-sec-title">
                Numbers anyone can understand — no tech skills needed.
              </h2>
            </div>
            <p className="lp-sec-desc">
              Every report is explained in plain everyday English so café owners, counter staff, and agencies know exactly what is working and what to do next.
            </p>
          </div>

          <div className="lp-analytics-controls">
            <div className="lp-toggle" role="group" aria-label="Filter reports by role">
              <button
                type="button"
                className={reportAudience === 'all' ? 'active' : ''}
                aria-pressed={reportAudience === 'all'}
                onClick={() => setReportAudience('all')}
              >
                All reports (A–F)
              </button>
              <button
                type="button"
                className={reportAudience === 'cafe' ? 'active' : ''}
                aria-pressed={reportAudience === 'cafe'}
                onClick={() => setReportAudience('cafe')}
              >
                For café owners (A–E)
              </button>
              <button
                type="button"
                className={reportAudience === 'agency' ? 'active' : ''}
                aria-pressed={reportAudience === 'agency'}
                onClick={() => setReportAudience('agency')}
              >
                For agencies (F)
              </button>
            </div>

            <div className="lp-jump-pills" aria-label="Jump to report section">
              {showCafeReports && (
                <>
                  <a href="#report-a" className="lp-jump-pill"><strong>A</strong> Sales</a>
                  <a href="#report-b" className="lp-jump-pill"><strong>B</strong> Customers</a>
                  <a href="#report-c" className="lp-jump-pill"><strong>C</strong> Guest groups</a>
                  <a href="#report-d" className="lp-jump-pill"><strong>D</strong> Come-back</a>
                  <a href="#report-e" className="lp-jump-pill"><strong>E</strong> Coupons</a>
                </>
              )}
              {showAgencyReports && (
                <a href="#report-f" className="lp-jump-pill"><strong>F</strong> All cafés</a>
              )}
            </div>
          </div>

          <div className="lp-report-stack">
            {showCafeReports && (
              <>
                <div className="lp-report-grid-2">
                  {/* A. Sales analytics */}
                  <article id="report-a" className="lp-report-card">
                    <div className="lp-report-top">
                      <span className="lp-letter-badge">A</span>
                      <span className="lp-scope-tag">Sales analytics</span>
                    </div>
                    <h3>How much your café is making</h3>
                    <p className="lp-report-sub">
                      Track your sales clearly so you know busy days, slow days, and whether business is growing.
                    </p>
                    <ul className="lp-metric-list">
                      {SALES_ITEMS.map((item) => (
                        <li key={item.label} className="lp-metric-row">
                          <span className="lp-metric-title">{item.label}</span>
                          <span className="lp-metric-desc">{item.meaning}</span>
                        </li>
                      ))}
                    </ul>
                  </article>

                  {/* B. Customer analytics */}
                  <article id="report-b" className="lp-report-card">
                    <div className="lp-report-top">
                      <span className="lp-letter-badge">B</span>
                      <span className="lp-scope-tag">Customer analytics</span>
                    </div>
                    <h3>Who visits — and who comes back</h3>
                    <p className="lp-report-sub">
                      Understand whether your café grows from fresh walk-ins or loyal regulars who spend more over time.
                    </p>
                    <ul className="lp-metric-list">
                      {CUSTOMER_ITEMS.map((item) => (
                        <li key={item.label} className="lp-metric-row">
                          <span className="lp-metric-title">{item.label}</span>
                          <span className="lp-metric-desc">{item.meaning}</span>
                        </li>
                      ))}
                    </ul>
                  </article>
                </div>

                {/* C. RFM segmentation */}
                <article id="report-c" className="lp-report-card featured">
                  <div className="lp-report-top">
                    <span className="lp-letter-badge">C</span>
                    <span className="lp-scope-tag">RFM segmentation &bull; Simple 1–5 score &bull; No AI needed</span>
                  </div>
                  <h3>Sort your guests into 5 easy-to-read groups</h3>
                  <p className="lp-report-sub">
                    Every guest gets a simple 1 to 5 score based on three everyday things — so anyone on your team knows who to thank and who to invite back.
                  </p>

                  <div className="lp-rfm-pillars">
                    {RFM_PILLARS.map((pillar) => (
                      <div key={pillar.code} className="lp-rfm-pillar">
                        <span className="lp-rfm-code">{pillar.code}</span>
                        <div>
                          <div className="lp-metric-title">{pillar.title}</div>
                          <div className="lp-metric-desc">{pillar.desc}</div>
                        </div>
                      </div>
                    ))}
                  </div>

                  <div className="lp-rfm-table-wrap">
                    <table className="lp-rfm-table">
                      <thead>
                        <tr>
                          <th>Group</th>
                          <th>What it means</th>
                          <th>Easy next step</th>
                        </tr>
                      </thead>
                      <tbody>
                        {RFM_SEGMENTS.map((seg) => (
                          <tr key={seg.name}>
                            <td>
                              <span className={`lp-seg-pill ${seg.tone}`}>
                                <span className="lp-seg-dot" aria-hidden="true" />
                                {seg.name}
                              </span>
                            </td>
                            <td>{seg.meaning}</td>
                            <td style={{ color: 'var(--lp-muted)' }}>{seg.action}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </article>
              </>
            )}

            <div
              className={`lp-report-grid-3 ${
                !showCafeReports ? 'single' : !showAgencyReports ? 'pair' : ''
              }`}
            >
              {showCafeReports && (
                <>
                  {/* D. Retention analytics */}
                  <article id="report-d" className="lp-report-card">
                    <div className="lp-report-top">
                      <span className="lp-letter-badge">D</span>
                      <span className="lp-scope-tag">Retention analytics</span>
                    </div>
                    <h3>How well you keep guests</h3>
                    <p className="lp-report-sub">
                      Catch drop-offs early and see how many days usually pass before a customer returns.
                    </p>
                    <ul className="lp-metric-list">
                      {RETENTION_ITEMS.map((item) => (
                        <li key={item.label} className="lp-metric-row">
                          <span className="lp-metric-title">{item.label}</span>
                          <span className="lp-metric-desc">{item.meaning}</span>
                        </li>
                      ))}
                    </ul>
                  </article>

                  {/* E. Coupon analytics */}
                  <article id="report-e" className="lp-report-card">
                    <div className="lp-report-top">
                      <span className="lp-letter-badge">E</span>
                      <span className="lp-scope-tag">Coupon analytics</span>
                    </div>
                    <h3>Which offers actually work</h3>
                    <p className="lp-report-sub">
                      Stop guessing about discounts — track which coupons get redeemed and what sales follow.
                    </p>
                    <ul className="lp-metric-list">
                      {COUPON_ITEMS.map((item) => (
                        <li key={item.label} className="lp-metric-row">
                          <span className="lp-metric-title">{item.label}</span>
                          <span className="lp-metric-desc">{item.meaning}</span>
                        </li>
                      ))}
                    </ul>
                  </article>
                </>
              )}

              {showAgencyReports && (
                /* F. Agency intelligence */
                <article id="report-f" className="lp-report-card">
                  <div className="lp-report-top">
                    <span className="lp-letter-badge">F</span>
                    <span className="lp-scope-tag agency">Agency &amp; multi-outlet</span>
                  </div>
                  <h3>Compare every café in one place</h3>
                  <p className="lp-report-sub">
                    Built for agencies and multi-branch owners to spot winners and help cafés that are slowing down.
                  </p>
                  <ul className="lp-metric-list">
                    {AGENCY_ITEMS.map((item) => (
                      <li key={item.label} className="lp-metric-row">
                        <span className="lp-metric-title">{item.label}</span>
                        <span className="lp-metric-desc">{item.meaning}</span>
                      </li>
                    ))}
                  </ul>
                </article>
              )}
            </div>
          </div>

          <p className="lp-report-note">
            <strong>Built for everyday use:</strong> No spreadsheets, coding, or complicated AI needed. Your café staff just logs visits and offers at reception, and reports fill in from real recorded visits (never guessed or made-up numbers).
          </p>
        </div>
      </section>

      {/* How It Works */}
      <section id="how-it-works" className="lp-section lp-section-alt">
        <div className="lp-container">
          <div className="lp-eyebrow">HOW IT WORKS</div>
          <h2 className="lp-serif lp-sec-title" style={{ marginBottom: '32px' }}>
            From counter entry to repeat visits in three simple steps.
          </h2>

          <div className="lp-steps">
            <div className="lp-step">
              <div className="lp-step-num">01</div>
              <h3>Create your cafe account</h3>
              <p>Your agency creates the cafe owner login in under a minute—no complex onboarding or POS integration.</p>
            </div>
            <div className="lp-step">
              <div className="lp-step-num">02</div>
              <h3>Log guests at reception</h3>
              <p>Enter phone, birthday, and a 4-digit card ID on Visit #1. Return visits log in two taps with bill spend.</p>
            </div>
            <div className="lp-step">
              <div className="lp-step-num">03</div>
              <h3>Automated AI follow-ups</h3>
              <p>Sugar Rocktech segments regulars, birthdays, and 21-day inactive guests so WhatsApp brings them back automatically.</p>
            </div>
          </div>
        </div>
      </section>

      {/* Testimonial & Stats */}
      <section className="lp-section">
        <div className="lp-container lp-proof-grid">
          <div>
            <div className="lp-eyebrow">FROM A CAFE PARTNER</div>
            <p className="lp-quote">
              &ldquo;We stopped losing walk-in customers after their first coffee. Reception enters the card ID in two seconds, and birthday messages fill empty tables every week.&rdquo;
            </p>
            <div style={{ fontWeight: 600, fontSize: '0.9rem' }}>Aarav Kulkarni</div>
            <div style={{ fontSize: '0.8rem', color: 'var(--lp-muted)' }}>Founder, Roast &amp; Co. Cafe &bull; Mumbai</div>
          </div>

          <div>
            <div className="lp-stat-row">
              <div className="lp-stat-big">3&times;</div>
              <div style={{ fontSize: '0.88rem', color: 'var(--lp-muted)' }}>
                Higher repeat visit rate from automated birthday &amp; 21-day win-back WhatsApp reminders
              </div>
            </div>
            <div className="lp-stat-row">
              <div className="lp-stat-big">1 place</div>
              <div style={{ fontSize: '0.88rem', color: 'var(--lp-muted)' }}>
                For your agency team, cafe reception desks, customer records, and campaign ROI
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Pricing */}
      <section id="pricing" className="lp-section lp-section-alt">
        <div className="lp-container">
          <div className="lp-sec-head">
            <div>
              <div className="lp-eyebrow">PRICING</div>
              <h2 className="lp-serif lp-sec-title">Simple plans that grow with you.</h2>
            </div>

            <div className="lp-toggle" role="group" aria-label="Billing interval">
              <button type="button" className={!yearly ? 'active' : ''} onClick={() => setYearly(false)}>
                Monthly
              </button>
              <button type="button" className={yearly ? 'active' : ''} onClick={() => setYearly(true)}>
                Yearly (-20%)
              </button>
            </div>
          </div>

          <div className="lp-pricing-wrap">
            <div className="lp-price-card featured">
              <div>
                <span className="lp-price-pill">MOST POPULAR</span>
                <h3 style={{ margin: 0, fontSize: '1.1rem' }}>Cafe Growth</h3>
                <p style={{ margin: '6px 0 0', fontSize: '0.84rem', color: 'rgba(242,247,244,0.85)' }}>
                  Everything one busy cafe needs to turn walk-ins into regulars.
                </p>
                <div className="lp-price-val tabular">
                  &#8377;{starterPrice} <span>/mo</span>
                </div>
                <ul className="lp-check-list">
                  <li>&#10003; Reception &amp; physical card desk</li>
                  <li>&#10003; Birthday, VIP &amp; win-back automation</li>
                  <li>&#10003; Customer records &amp; repeat ROI</li>
                </ul>
              </div>
              <button
                type="button"
                className="lp-btn-mint"
                style={{ width: '100%' }}
                onClick={isSignedIn && onBackToDashboard ? onBackToDashboard : onSignIn}
              >
                Start Free Pilot
              </button>
            </div>

            <div className="lp-price-card">
              <div>
                <h3 style={{ margin: 0, fontSize: '1.1rem' }}>Agency Pro</h3>
                <p style={{ margin: '6px 0 0', fontSize: '0.84rem', color: 'var(--lp-muted)' }}>
                  For agencies or multi-outlet cafes managing several locations.
                </p>
                <div className="lp-price-val tabular">
                  &#8377;{proPrice} <span>/mo</span>
                </div>
                <ul className="lp-check-list" style={{ color: 'var(--lp-muted)' }}>
                  <li>&#10003; Unlimited cafe owner accounts</li>
                  <li>&#10003; Central agency record inspector</li>
                  <li>&#10003; Statistical cohort analysis &amp; blasts</li>
                  <li>&#10003; Priority onboarding support</li>
                </ul>
              </div>
              <button
                type="button"
                className="lp-btn-outline"
                style={{ width: '100%' }}
                onClick={isSignedIn && onBackToDashboard ? onBackToDashboard : onSignIn}
              >
                Get Started
              </button>
            </div>
          </div>
          <p style={{ marginTop: '14px', fontSize: '0.78rem', color: 'var(--lp-muted)' }}>
            14-day pilot available &bull; WhatsApp API message fees billed transparently at Meta India rates
          </p>
        </div>
      </section>

      {/* FAQ */}
      <section id="faq" className="lp-section">
        <div className="lp-container lp-faq-grid">
          <div>
            <div className="lp-eyebrow">FAQ</div>
            <h2 className="lp-serif lp-sec-title">Good questions, straight answers.</h2>
          </div>

          <div>
            {FAQS.map((item, idx) => {
              const isOpen = openFaq === idx;
              return (
                <div key={item.q} className="lp-faq-item">
                  <button
                    type="button"
                    className="lp-faq-q"
                    aria-expanded={isOpen}
                    onClick={() => setOpenFaq(isOpen ? -1 : idx)}
                  >
                    <span>{item.q}</span>
                    <span style={{ color: 'var(--lp-mint)', fontSize: '1.1rem' }}>{isOpen ? '−' : '+'}</span>
                  </button>
                  {isOpen && <div className="lp-faq-a">{item.a}</div>}
                </div>
              );
            })}
          </div>
        </div>
      </section>

      {/* Bottom CTA Card */}
      <section className="lp-section" style={{ borderTop: 'none', paddingBottom: '12px' }}>
        <div className="lp-container">
          <div className="lp-cta-banner">
            <div>
              <h2 className="lp-serif" style={{ margin: 0, fontSize: 'clamp(2rem, 3.8vw, 3rem)', lineHeight: 1.05 }}>
                Get your customer Back.
              </h2>
              <p style={{ margin: '10px 0 0', fontSize: '0.9rem', color: 'rgba(242,247,244,0.85)' }}>
                Launch your cafe retention loop today—zero hardware changes, live in two minutes.
              </p>
            </div>

            <form className="lp-cta-form" onSubmit={handleLeadSubmit}>
              <label htmlFor="leadContact" style={{ fontSize: '0.76rem', color: 'rgba(242,247,244,0.9)' }}>
                Cafe Name or WhatsApp Number
              </label>
              <input
                id="leadContact"
                type="text"
                placeholder="e.g. Roast & Co. — 9876543210"
                value={leadContact}
                onChange={(e) => setLeadContact(e.target.value)}
              />
              <button type="submit" className="lp-btn-mint" style={{ width: '100%' }}>
                {leadSubmitted ? 'Request Saved — Sign in to Start!' : 'Start 14-day free pilot'}
              </button>
            </form>
          </div>
        </div>
      </section>

      {/* Clean Light Footer */}
      <footer className="lp-footer">
        <div className="lp-container lp-footer-grid">
          <div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', fontWeight: 700, marginBottom: '8px' }}>
              <span className="lp-logo-badge" style={{ width: '24px', height: '24px', background: '#0f5132', color: '#fff' }}>S</span>
              <span>Sugar Rocktech</span>
            </div>
            <p style={{ margin: 0, fontSize: '0.8rem', color: '#4b5563', maxWidth: '250px' }}>
              Cafe loyalty &amp; automated WhatsApp retention for independent cafes and agencies.
            </p>
            <p style={{ margin: '16px 0 0', fontSize: '0.74rem', color: '#6b7280' }}>
              &copy; {new Date().getFullYear()} Sugar Rocktech. All rights reserved.
            </p>
          </div>

          <div className="lp-team-grid">
            <div className="lp-team-item">
              <span className="lp-avatar">MD</span>
              <div>
                <div style={{ fontWeight: 600 }}>Meet Doshi</div>
                <div style={{ fontSize: '0.74rem', color: '#6b7280' }}>Agency Founder</div>
              </div>
            </div>
            <div className="lp-team-item">
              <span className="lp-avatar">AI</span>
              <div>
                <div style={{ fontWeight: 600 }}>WhatsApp Engine</div>
                <div style={{ fontSize: '0.74rem', color: '#6b7280' }}>Birthday &amp; Win-Back</div>
              </div>
            </div>
            <div className="lp-team-item">
              <span className="lp-avatar">RC</span>
              <div>
                <div style={{ fontWeight: 600 }}>Reception Desk</div>
                <div style={{ fontSize: '0.74rem', color: '#6b7280' }}>Physical Card Sync</div>
              </div>
            </div>
            <div className="lp-team-item">
              <span className="lp-avatar">IN</span>
              <div>
                <div style={{ fontWeight: 600 }}>India Cafes</div>
                <div style={{ fontSize: '0.74rem', color: '#6b7280' }}>Mumbai &bull; Pune &bull; BLR</div>
              </div>
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '8px' }}>
            <div style={{ fontSize: '0.76rem', fontWeight: 600, color: '#374151' }}>Quick WhatsApp Demo</div>
            <input
              type="tel"
              aria-label="WhatsApp number for demo"
              value={waNumber}
              onChange={(e) => setWaNumber(e.target.value.replace(/\D/g, ''))}
              style={{
                padding: '9px 12px',
                borderRadius: '8px',
                border: '1px solid #d1d5db',
                fontSize: '0.9rem',
                fontWeight: 600
              }}
            />
            <a
              href={`https://wa.me/91${waNumber.slice(-10)}?text=${encodeURIComponent(
                'Hi! I want a quick demo of Sugar Rocktech Cafe Loyalty & WhatsApp Automation.'
              )}`}
              target="_blank"
              rel="noopener noreferrer"
              className="lp-wa-btn"
            >
              Message on WhatsApp
            </a>
          </div>
        </div>
      </footer>
    </div>
  );
}
