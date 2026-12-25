import React, { useMemo } from 'react';
import { CafeAnalyticsReport, Customer, VisitRecord } from './types';

interface CafeHomeChartsProps {
  customers: Customer[];
  visits: VisitRecord[];
  report: CafeAnalyticsReport | null;
  avgOrderDefault: number;
  onOpenAnalysis: () => void;
}

interface ChartPoint {
  label: string;
  value: number;
  sub?: string;
}

function formatShortInr(val: number): string {
  return `₹${Math.round(val).toLocaleString('en-IN')}`;
}

function formatMonthLabel(ym: string): string {
  const dt = new Date(`${ym}-01T00:00:00+05:30`);
  if (Number.isNaN(dt.getTime())) return ym;
  return new Intl.DateTimeFormat('en-IN', {
    month: 'short',
    year: '2-digit',
    timeZone: 'Asia/Kolkata'
  }).format(dt);
}

function formatDayLabel(ymd: string): string {
  const dt = new Date(`${ymd}T00:00:00+05:30`);
  if (Number.isNaN(dt.getTime())) return ymd;
  return new Intl.DateTimeFormat('en-IN', {
    day: 'numeric',
    month: 'short',
    timeZone: 'Asia/Kolkata'
  }).format(dt);
}

function toIstDateKey(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return '';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).format(dt);
}

function buildPolyline(
  points: { x: number; y: number }[]
): string {
  return points.map((p) => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
}

function buildAreaPath(
  points: { x: number; y: number }[],
  baselineY: number
): string {
  if (points.length === 0) return '';
  const line = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const last = points[points.length - 1];
  const first = points[0];
  return `${line} L${last.x.toFixed(1)},${baselineY.toFixed(1)} L${first.x.toFixed(1)},${baselineY.toFixed(1)} Z`;
}

interface SingleLineChartProps {
  points: ChartPoint[];
  stroke: string;
  fillId: string;
  valueFormatter: (v: number) => string;
  yMaxOverride?: number;
  emptyText: string;
}

function SingleLineChart({
  points,
  stroke,
  fillId,
  valueFormatter,
  yMaxOverride,
  emptyText
}: SingleLineChartProps) {
  if (points.length === 0) {
    return <div className="home-chart-empty">{emptyText}</div>;
  }

  const width = 460;
  const height = 165;
  const padL = 48;
  const padR = 18;
  const padT = 18;
  const padB = 30;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;
  const rawMax = Math.max(...points.map((p) => p.value), 0);
  const yMax = yMaxOverride !== undefined ? yMaxOverride : rawMax > 0 ? rawMax * 1.2 : 10;

  const coords = points.map((p, idx) => {
    const x =
      points.length === 1
        ? padL + innerW / 2
        : padL + (idx / (points.length - 1)) * innerW;
    const clamped = Math.max(0, Math.min(yMax, p.value));
    const y = padT + innerH - (clamped / yMax) * innerH;
    return { x, y, ...p };
  });

  const ticks = [0, yMax / 2, yMax];

  return (
    <svg
      className="home-chart-svg"
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label="Trend line chart"
    >
      <defs>
        <linearGradient id={fillId} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor={stroke} stopOpacity="0.28" />
          <stop offset="100%" stopColor={stroke} stopOpacity="0.02" />
        </linearGradient>
      </defs>

      {ticks.map((t, i) => {
        const y = padT + innerH - (t / yMax) * innerH;
        return (
          <g key={i}>
            <line
              x1={padL}
              y1={y}
              x2={width - padR}
              y2={y}
              stroke="rgba(167, 243, 208, 0.1)"
              strokeDasharray={i === 0 ? undefined : '4 4'}
            />
            <text
              x={padL - 8}
              y={y + 4}
              textAnchor="end"
              fill="rgba(158, 188, 176, 0.8)"
              fontSize="10"
            >
              {valueFormatter(t)}
            </text>
          </g>
        );
      })}

      {coords.length >= 2 && (
        <>
          <path d={buildAreaPath(coords, padT + innerH)} fill={`url(#${fillId})`} />
          <polyline
            fill="none"
            stroke={stroke}
            strokeWidth="2.5"
            strokeLinecap="round"
            strokeLinejoin="round"
            points={buildPolyline(coords)}
          />
        </>
      )}

      {coords.map((pt, idx) => (
        <g key={idx}>
          <circle cx={pt.x} cy={pt.y} r="4.5" fill={stroke} stroke="#082016" strokeWidth="2">
            <title>
              {pt.label}: {valueFormatter(pt.value)}
              {pt.sub ? ` (${pt.sub})` : ''}
            </title>
          </circle>
          {(coords.length <= 7 || idx === 0 || idx === coords.length - 1 || idx % Math.ceil(coords.length / 5) === 0) && (
            <text
              x={pt.x}
              y={height - 10}
              textAnchor="middle"
              fill="rgba(158, 188, 176, 0.85)"
              fontSize="10"
            >
              {pt.label}
            </text>
          )}
          {coords.length <= 5 && (
            <text
              x={pt.x}
              y={Math.max(12, pt.y - 10)}
              textAnchor="middle"
              fill="#f2f7f4"
              fontSize="10"
              fontWeight="600"
            >
              {valueFormatter(pt.value)}
            </text>
          )}
        </g>
      ))}
    </svg>
  );
}

interface DualLineChartProps {
  labels: string[];
  seriesA: { name: string; color: string; values: number[] };
  seriesB: { name: string; color: string; values: number[] };
  valueFormatter: (v: number) => string;
  emptyText: string;
}

function DualLineChart({
  labels,
  seriesA,
  seriesB,
  valueFormatter,
  emptyText
}: DualLineChartProps) {
  if (labels.length === 0) {
    return <div className="home-chart-empty">{emptyText}</div>;
  }

  const width = 460;
  const height = 165;
  const padL = 44;
  const padR = 18;
  const padT = 18;
  const padB = 30;
  const innerW = width - padL - padR;
  const innerH = height - padT - padB;
  const maxVal = Math.max(...seriesA.values, ...seriesB.values, 0);
  const yMax = maxVal > 0 ? Math.ceil(maxVal * 1.2) : 5;

  const toCoords = (vals: number[]) =>
    vals.map((v, idx) => {
      const x =
        labels.length === 1
          ? padL + innerW / 2
          : padL + (idx / (labels.length - 1)) * innerW;
      const y = padT + innerH - (Math.max(0, v) / yMax) * innerH;
      return { x, y, value: v, label: labels[idx] };
    });

  const coordsA = toCoords(seriesA.values);
  const coordsB = toCoords(seriesB.values);
  const ticks = [0, yMax / 2, yMax];

  return (
    <svg
      className="home-chart-svg"
      viewBox={`0 0 ${width} ${height}`}
      role="img"
      aria-label="Comparison line chart"
    >
      {ticks.map((t, i) => {
        const y = padT + innerH - (t / yMax) * innerH;
        return (
          <g key={i}>
            <line
              x1={padL}
              y1={y}
              x2={width - padR}
              y2={y}
              stroke="rgba(167, 243, 208, 0.1)"
              strokeDasharray={i === 0 ? undefined : '4 4'}
            />
            <text
              x={padL - 8}
              y={y + 4}
              textAnchor="end"
              fill="rgba(158, 188, 176, 0.8)"
              fontSize="10"
            >
              {valueFormatter(t)}
            </text>
          </g>
        );
      })}

      {coordsA.length >= 2 && (
        <polyline
          fill="none"
          stroke={seriesA.color}
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
          points={buildPolyline(coordsA)}
        />
      )}
      {coordsB.length >= 2 && (
        <polyline
          fill="none"
          stroke={seriesB.color}
          strokeWidth="2.4"
          strokeLinecap="round"
          strokeLinejoin="round"
          points={buildPolyline(coordsB)}
        />
      )}

      {coordsA.map((pt, idx) => (
        <g key={`a-${idx}`}>
          <circle cx={pt.x} cy={pt.y} r="4" fill={seriesA.color} stroke="#082016" strokeWidth="1.8">
            <title>{`${pt.label} · ${seriesA.name}: ${valueFormatter(pt.value)}`}</title>
          </circle>
          {(labels.length <= 7 || idx === 0 || idx === labels.length - 1 || idx % Math.ceil(labels.length / 5) === 0) && (
            <text
              x={pt.x}
              y={height - 10}
              textAnchor="middle"
              fill="rgba(158, 188, 176, 0.85)"
              fontSize="10"
            >
              {pt.label}
            </text>
          )}
        </g>
      ))}
      {coordsB.map((pt, idx) => (
        <circle key={`b-${idx}`} cx={pt.x} cy={pt.y} r="4" fill={seriesB.color} stroke="#082016" strokeWidth="1.8">
          <title>{`${pt.label} · ${seriesB.name}: ${valueFormatter(pt.value)}`}</title>
        </circle>
      ))}
    </svg>
  );
}

export default function CafeHomeCharts({
  customers,
  visits,
  report,
  avgOrderDefault,
  onOpenAnalysis
}: CafeHomeChartsProps) {
  const stats = useMemo(() => {
    const nowMs = Date.now();
    const totalCustomers = customers.length;
    const returningCount = customers.filter((c) => c.visits >= 2).length;
    const returningRatePct =
      totalCustomers > 0 ? Math.round((returningCount / totalCustomers) * 100) : 0;

    const totalVisits = customers.reduce((s, c) => s + c.visits, 0);
    const totalRevenue = customers.reduce((s, c) => s + c.totalSpentInr, 0);
    const visitLedgerRev = visits.reduce((s, v) => s + v.netAmountInr, 0);
    const avgOrderInr =
      visits.length > 0
        ? Math.round(visitLedgerRev / visits.length)
        : totalVisits > 0
        ? Math.round(totalRevenue / totalVisits)
        : Math.round(avgOrderDefault);

    // 1. Returning customer rate series (from real visits ledger by month, else current real snapshot point)
    let returningPoints: ChartPoint[] = [];
    let returningNote = 'Trend line grows automatically as visits are logged across days.';
    if (report?.retention.firstTimeVsRepeatTrend && report.retention.firstTimeVsRepeatTrend.length >= 2) {
      returningPoints = report.retention.firstTimeVsRepeatTrend.map((m) => {
        const total = m.firstTimeVisits + m.repeatVisits;
        return {
          label: formatMonthLabel(m.month),
          value: total > 0 ? Math.round((m.repeatVisits / total) * 100) : 0,
          sub: `${m.repeatVisits} repeat of ${total}`
        };
      });
      returningNote = 'Monthly share of repeat visits from logged counter bills.';
    } else if (visits.length > 0) {
      const byDay = new Map<string, { repeat: number; total: number }>();
      for (const v of visits) {
        const k = toIstDateKey(v.visitedAt || v.createdAt);
        if (!k) continue;
        const cur = byDay.get(k) || { repeat: 0, total: 0 };
        cur.total += 1;
        if (!v.isFirstVisit) cur.repeat += 1;
        byDay.set(k, cur);
      }
      const sorted = Array.from(byDay.entries()).sort(([a], [b]) => a.localeCompare(b)).slice(-10);
      if (sorted.length >= 1) {
        returningPoints = sorted.map(([day, row]) => ({
          label: formatDayLabel(day),
          value: row.total > 0 ? Math.round((row.repeat / row.total) * 100) : 0,
          sub: `${row.repeat} repeat of ${row.total}`
        }));
        returningNote = sorted.length >= 2
          ? 'Daily repeat-visit share from logged counter bills (IST).'
          : '1 day of counter bills logged so far — chart extends automatically.';
      }
    } else if (totalCustomers > 0) {
      returningPoints = [{ label: 'Now', value: returningRatePct, sub: `${returningCount} of ${totalCustomers} guests` }];
    }

    // 2. Avg per order amount series
    let aovPoints: ChartPoint[] = [];
    let aovNote = 'Log new bills at Reception Register to plot daily average order value.';
    if (visits.length > 0) {
      const byDay = new Map<string, { sum: number; count: number }>();
      for (const v of visits) {
        const k = toIstDateKey(v.visitedAt || v.createdAt);
        if (!k) continue;
        const cur = byDay.get(k) || { sum: 0, count: 0 };
        cur.sum += v.netAmountInr;
        cur.count += 1;
        byDay.set(k, cur);
      }
      const sorted = Array.from(byDay.entries()).sort(([a], [b]) => a.localeCompare(b)).slice(-10);
      aovPoints = sorted.map(([day, row]) => ({
        label: formatDayLabel(day),
        value: Math.round(row.sum / row.count),
        sub: `${row.count} bill${row.count === 1 ? '' : 's'}`
      }));
      aovNote = sorted.length >= 2
        ? 'Daily average bill amount from real reception logs (IST).'
        : '1 day of bills logged — daily trend grows as you record more days.';
    } else if (totalVisits > 0) {
      aovPoints = [{ label: 'All-time', value: avgOrderInr, sub: `${totalVisits} lifetime visits` }];
    }

    // 3. Inactive customer rate (real snapshot across recency buckets — always accurate!)
    const bucketDefs = [
      { label: '0–7d', min: 0, max: 7 },
      { label: '8–14d', min: 8, max: 14 },
      { label: '15–20d', min: 15, max: 20 },
      { label: '21–30d', min: 21, max: 30 },
      { label: '31d+', min: 31, max: Infinity }
    ];
    const bucketCounts = bucketDefs.map(() => 0);
    let inactive21Count = 0;
    for (const c of customers) {
      const ts = new Date(c.lastVisitAt || c.createdAt).getTime();
      const days = Number.isNaN(ts) ? 0 : Math.max(0, Math.floor((nowMs - ts) / 86400000));
      if (days >= 21) inactive21Count += 1;
      const idx = bucketDefs.findIndex((b) => days >= b.min && days <= b.max);
      if (idx >= 0) bucketCounts[idx] += 1;
    }
    const inactiveRatePct =
      totalCustomers > 0 ? Math.round((inactive21Count / totalCustomers) * 100) : 0;
    const inactivePoints: ChartPoint[] =
      totalCustomers > 0
        ? bucketDefs.map((b, i) => ({
            label: b.label,
            value: Math.round((bucketCounts[i] / totalCustomers) * 100),
            sub: `${bucketCounts[i]} guest${bucketCounts[i] === 1 ? '' : 's'}`
          }))
        : [];

    // 4. Regular Customer Ratio (dual-line chart: Regular 3+ vs New/Casual 1-2, or monthly repeat vs first-time)
    const regularCount = customers.filter((c) => c.visits >= 3).length;
    const casualCount = totalCustomers - regularCount;
    const regularPct = totalCustomers > 0 ? Math.round((regularCount / totalCustomers) * 100) : 0;

    let ratioLabels: string[] = [];
    let ratioA: { name: string; color: string; values: number[] } = {
      name: 'Regular (3+v)',
      color: '#a7f3d0',
      values: []
    };
    let ratioB: { name: string; color: string; values: number[] } = {
      name: 'New / Casual',
      color: '#93c5fd',
      values: []
    };
    let ratioNote = 'Guests grouped by visit count from your live customer list.';

    if (report?.retention.firstTimeVsRepeatTrend && report.retention.firstTimeVsRepeatTrend.length >= 2) {
      ratioLabels = report.retention.firstTimeVsRepeatTrend.map((m) => formatMonthLabel(m.month));
      ratioA = {
        name: 'Repeat visits',
        color: '#a7f3d0',
        values: report.retention.firstTimeVsRepeatTrend.map((m) => m.repeatVisits)
      };
      ratioB = {
        name: 'First-time visits',
        color: '#93c5fd',
        values: report.retention.firstTimeVsRepeatTrend.map((m) => m.firstTimeVisits)
      };
      ratioNote = 'Monthly repeat vs first-time visits from counter logs (IST).';
    } else if (totalCustomers > 0) {
      const tiers = [
        { label: '1v', min: 1, max: 1 },
        { label: '2v', min: 2, max: 2 },
        { label: '3–4v', min: 3, max: 4 },
        { label: '5–7v', min: 5, max: 7 },
        { label: '8v+', min: 8, max: Infinity }
      ];
      ratioLabels = tiers.map((t) => t.label);
      ratioA = {
        name: 'Regular (3+v)',
        color: '#a7f3d0',
        values: tiers.map((t) =>
          customers.filter((c) => c.visits >= 3 && c.visits >= t.min && c.visits <= t.max).length
        )
      };
      ratioB = {
        name: 'New / Casual',
        color: '#93c5fd',
        values: tiers.map((t) =>
          customers.filter((c) => c.visits < 3 && c.visits >= t.min && c.visits <= t.max).length
        )
      };
      ratioNote = 'Current guest mix by total visits (regulars vs new/casual).';
    }

    return {
      totalCustomers,
      returningCount,
      returningRatePct,
      returningPoints,
      returningNote,
      avgOrderInr,
      aovPoints,
      aovNote,
      inactive21Count,
      inactiveRatePct,
      inactivePoints,
      regularCount,
      casualCount,
      regularPct,
      ratioLabels,
      ratioA,
      ratioB,
      ratioNote
    };
  }, [customers, visits, report, avgOrderDefault]);

  return (
    <div className="home-charts-grid">
      {/* Top Left: Returning Customer Rate */}
      <article className="card home-chart-card">
        <div className="home-chart-head">
          <div>
            <h3>Returning customer rate</h3>
            <div className="home-chart-kpi tabular" style={{ color: 'var(--accent)' }}>
              {stats.returningRatePct}%
            </div>
          </div>
          <span className="badge badge-success tabular">
            {stats.returningCount}/{stats.totalCustomers} returned
          </span>
        </div>
        <SingleLineChart
          points={stats.returningPoints}
          stroke="#6ee7b7"
          fillId="grad-returning"
          valueFormatter={(v) => `${Math.round(v)}%`}
          yMaxOverride={100}
          emptyText="Add your first customer at Reception Register to see returning rate."
        />
        <p className="home-chart-note">{stats.returningNote}</p>
      </article>

      {/* Top Right: Avg per Order Amount */}
      <article className="card home-chart-card">
        <div className="home-chart-head">
          <div>
            <h3>Avg per order amount</h3>
            <div className="home-chart-kpi tabular">{formatShortInr(stats.avgOrderInr)}</div>
          </div>
          <button
            type="button"
            className="btn btn-secondary btn-sm"
            style={{ whiteSpace: 'nowrap', flexShrink: 0 }}
            onClick={onOpenAnalysis}
          >
            Sales details &rarr;
          </button>
        </div>
        <SingleLineChart
          points={stats.aovPoints}
          stroke="#a7f3d0"
          fillId="grad-aov"
          valueFormatter={(v) => formatShortInr(v)}
          emptyText="Record a bill at Reception Register to track average order amount."
        />
        <p className="home-chart-note">{stats.aovNote}</p>
      </article>

      {/* Bottom Left: Inactive Customer Rate */}
      <article className="card home-chart-card">
        <div className="home-chart-head">
          <div>
            <h3>Inactive customer rate</h3>
            <div
              className="home-chart-kpi tabular"
              style={{ color: stats.inactiveRatePct > 0 ? 'var(--warn)' : 'var(--accent)' }}
            >
              {stats.inactiveRatePct}%
            </div>
          </div>
          <span className={`badge tabular ${stats.inactive21Count > 0 ? 'badge-warn' : 'badge-neutral'}`}>
            {stats.inactive21Count} inactive (21d+)
          </span>
        </div>
        <SingleLineChart
          points={stats.inactivePoints}
          stroke="#fcd34d"
          fillId="grad-inactive"
          valueFormatter={(v) => `${Math.round(v)}%`}
          yMaxOverride={100}
          emptyText="No customers recorded yet — add guests to track inactivity."
        />
        <p className="home-chart-note">
          Share of guests by days since their last visit (21d+ needs a win-back offer).
        </p>
      </article>

      {/* Bottom Right: Regular Customer Ratio */}
      <article className="card home-chart-card">
        <div className="home-chart-head">
          <div>
            <h3>Regular customer ratio</h3>
            <div className="home-chart-kpi tabular">
              {stats.regularPct}%{' '}
              <span className="muted" style={{ fontSize: '0.82rem', fontWeight: 500 }}>
                ({stats.regularCount} regular &bull; {stats.casualCount} casual)
              </span>
            </div>
          </div>
          <div className="home-chart-legend">
            <span>
              <i style={{ background: stats.ratioA.color }} />
              {stats.ratioA.name}
            </span>
            <span>
              <i style={{ background: stats.ratioB.color }} />
              {stats.ratioB.name}
            </span>
          </div>
        </div>
        <DualLineChart
          labels={stats.ratioLabels}
          seriesA={stats.ratioA}
          seriesB={stats.ratioB}
          valueFormatter={(v) => `${Math.round(v)}`}
          emptyText="No customers recorded yet — regulars (3+ visits) appear here."
        />
        <p className="home-chart-note">{stats.ratioNote}</p>
      </article>
    </div>
  );
}
