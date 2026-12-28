'use client';

import type { ReportSummary } from '@clientflow/shared';
import { useState } from 'react';
import type { Formatter } from '@/lib/format';

type Month = ReportSummary['monthly'][number];

const W = 720;
const H = 248;
const PAD = { top: 12, right: 8, bottom: 28, left: 56 };

function niceStep(max: number) {
  if (max <= 0) return 100_00;
  const raw = max / 4;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const norm = raw / mag;
  return (norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10) * mag;
}

/** Bar with a 4px rounded top, square at the baseline. */
function barPath(x: number, y: number, w: number, h: number) {
  if (h <= 0) return '';
  const r = Math.min(4, w / 2, h);
  return `M${x},${y + h}V${y + r}Q${x},${y} ${x + r},${y}H${x + w - r}Q${x + w},${y} ${x + w},${y + r}V${y + h}Z`;
}

function short(f: Formatter, minor: number) {
  const major = minor / 100;
  if (major >= 1000) {
    const k = major / 1000;
    return `${f.money(0).replace(/[\d.,\s]+/g, '')}${k % 1 === 0 ? k : k.toFixed(1)}k`;
  }
  return f.money(minor).replace(/\.00$/, '');
}

export function MonthlyChart({ months, f }: { months: Month[]; f: Formatter }) {
  const [active, setActive] = useState<number | null>(null);
  const max = Math.max(0, ...months.flatMap((m) => [m.bookedMinor, m.collectedMinor]));
  const step = niceStep(max);
  const top = Math.max(step, Math.ceil(max / step) * step);
  const ticks = Array.from({ length: Math.round(top / step) + 1 }, (_, i) => i * step);
  const plotW = W - PAD.left - PAD.right;
  const plotH = H - PAD.top - PAD.bottom;
  const group = plotW / Math.max(1, months.length);
  const barW = Math.max(6, Math.min(26, group * 0.28));
  const y = (v: number) => PAD.top + plotH - (v / top) * plotH;
  const a = active !== null ? months[active] : null;
  const tipX = active !== null ? ((PAD.left + group * active + group / 2) / W) * 100 : 0;
  const tipY = a ? (y(Math.max(a.bookedMinor, a.collectedMinor)) / H) * 100 : 0;

  return (
    <div className="chart-wrap" onMouseLeave={() => setActive(null)}>
      <svg
        className="chart"
        viewBox={`0 0 ${W} ${H}`}
        role="img"
        aria-label={`Booked and collected by month, ${months[0]?.label ?? ''} to ${months.at(-1)?.label ?? ''}. The table view lists every value.`}
      >
        {ticks.map((t) => (
          <g key={t}>
            <line
              className={t === 0 ? 'axis' : 'grid'}
              x1={PAD.left}
              x2={W - PAD.right}
              y1={y(t)}
              y2={y(t)}
            />
            <text x={PAD.left - 8} y={y(t) + 4} textAnchor="end">
              {short(f, t)}
            </text>
          </g>
        ))}
        {months.map((m, i) => {
          const cx = PAD.left + group * i + group / 2;
          return (
            <g
              key={m.month}
              tabIndex={0}
              role="button"
              aria-label={`${m.label}: booked ${f.money(m.bookedMinor)}, collected ${f.money(m.collectedMinor)}`}
              onMouseEnter={() => setActive(i)}
              onFocus={() => setActive(i)}
              onBlur={() => setActive(null)}
              style={{ outline: 'none' }}
            >
              <rect
                className={`hit${active === i ? ' active' : ''}`}
                x={PAD.left + group * i + 2}
                y={PAD.top}
                width={group - 4}
                height={plotH}
                rx={4}
              />
              <path
                className="bar-booked"
                d={barPath(cx - barW - 1, y(m.bookedMinor), barW, y(0) - y(m.bookedMinor))}
              />
              <path
                className="bar-collected"
                d={barPath(cx + 1, y(m.collectedMinor), barW, y(0) - y(m.collectedMinor))}
              />
              <text x={cx} y={H - 8} textAnchor="middle">
                {m.label.split(' ')[0]}
              </text>
            </g>
          );
        })}
      </svg>
      {a ? (
        <div className="chart-tip" style={{ left: `${tipX}%`, top: `calc(${tipY}% - 8px)` }} role="status">
          <div style={{ fontWeight: 600, marginBottom: 4 }}>{a.label}</div>
          <div className="row">
            <span className="row" style={{ gap: 6 }}>
              <i style={{ background: 'var(--chart-1)' }} /> Booked
            </span>
            <span className="tnum">{f.money(a.bookedMinor)}</span>
          </div>
          <div className="row">
            <span className="row" style={{ gap: 6 }}>
              <i style={{ background: 'var(--chart-2)' }} /> Collected
            </span>
            <span className="tnum">{f.money(a.collectedMinor)}</span>
          </div>
        </div>
      ) : null}
    </div>
  );
}
