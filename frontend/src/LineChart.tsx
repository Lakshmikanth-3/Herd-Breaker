import { useMemo, useRef, useState } from "react";

// Minimal SVG line chart: one y-axis, recessive grid, 2px lines, direct
// labels at line ends, crosshair + tooltip on hover. Step lines for prices
// that hold flat across a window.

export type Series = {
  name: string;
  color: string; // a CSS var, e.g. "var(--series-1)"
  points: { x: number; y: number }[];
  step?: boolean;
};

type Props = {
  series: Series[];
  xLabel: string;
  yLabel: string;
  formatX: (x: number) => string;
  formatY: (y: number) => string;
  height?: number;
  /** horizontal reference line, e.g. the starting price */
  refLine?: { y: number; label: string };
};

const W = 560;
const PAD = { l: 52, r: 96, t: 12, b: 34 };

function niceTicks(lo: number, hi: number, n = 5): number[] {
  const span = hi - lo || 1;
  const step0 = span / n;
  const mag = 10 ** Math.floor(Math.log10(step0));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= n) ?? step0;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-12; v += step) out.push(Number(v.toFixed(10)));
  return out;
}

export function LineChart({ series, xLabel, yLabel, formatX, formatY, height = 260, refLine }: Props) {
  const H = height;
  const box = useRef<HTMLDivElement>(null);
  const [hover, setHover] = useState<{ x: number; px: number; py: number } | null>(null);

  const { xs, x0, x1, y0, y1 } = useMemo(() => {
    const all = series.flatMap((s) => s.points);
    const ys = all.map((p) => p.y).concat(refLine ? [refLine.y] : []);
    const xs = [...new Set(all.map((p) => p.x))].sort((a, b) => a - b);
    const ylo = Math.min(...ys);
    const yhi = Math.max(...ys);
    const padY = (yhi - ylo) * 0.08 || 0.01;
    return { xs, x0: Math.min(...xs), x1: Math.max(...xs), y0: ylo - padY, y1: yhi + padY };
  }, [series, refLine]);

  const sx = (x: number) => PAD.l + ((x - x0) / (x1 - x0 || 1)) * (W - PAD.l - PAD.r);
  const sy = (y: number) => PAD.t + (1 - (y - y0) / (y1 - y0 || 1)) * (H - PAD.t - PAD.b);

  const path = (s: Series) =>
    s.points
      .map((p, i) => {
        if (i === 0) return `M${sx(p.x)},${sy(p.y)}`;
        if (s.step) return `H${sx(p.x)}V${sy(p.y)}`;
        return `L${sx(p.x)},${sy(p.y)}`;
      })
      .join("");

  const valueAt = (s: Series, x: number) => {
    let v: { x: number; y: number } | undefined;
    for (const p of s.points) if (p.x <= x) v = p;
    return v;
  };

  // de-collide end labels
  const ends = series
    .map((s) => ({ s, y: sy(s.points.at(-1)!.y) }))
    .sort((a, b) => a.y - b.y);
  for (let i = 1; i < ends.length; i++) if (ends[i].y - ends[i - 1].y < 16) ends[i].y = ends[i - 1].y + 16;

  const onMove = (e: React.PointerEvent<SVGRectElement>) => {
    const rect = (e.currentTarget.ownerSVGElement as SVGSVGElement).getBoundingClientRect();
    const px = ((e.clientX - rect.left) / rect.width) * W;
    const xv = x0 + ((px - PAD.l) / (W - PAD.l - PAD.r)) * (x1 - x0);
    const nearest = xs.reduce((a, b) => (Math.abs(b - xv) < Math.abs(a - xv) ? b : a), xs[0]);
    setHover({ x: nearest, px: (sx(nearest) / W) * rect.width, py: e.clientY - rect.top });
  };

  const yt = niceTicks(y0, y1);
  const xt = niceTicks(x0, x1, 6);

  return (
    <div className="chart" ref={box}>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`${yLabel} by ${xLabel}`}>
        {yt.map((t) => (
          <g key={t}>
            <line x1={PAD.l} x2={W - PAD.r} y1={sy(t)} y2={sy(t)} stroke="var(--grid)" />
            <text x={PAD.l - 8} y={sy(t)} dy="0.32em" textAnchor="end" fontSize="11" fill="var(--text-secondary)">
              {formatY(t)}
            </text>
          </g>
        ))}
        {xt.map((t) => (
          <text key={t} x={sx(t)} y={H - PAD.b + 16} textAnchor="middle" fontSize="11" fill="var(--text-secondary)">
            {formatX(t)}
          </text>
        ))}
        <text x={(PAD.l + W - PAD.r) / 2} y={H - 4} textAnchor="middle" fontSize="11" fill="var(--text-secondary)">
          {xLabel}
        </text>
        {refLine && (
          <g>
            <line x1={PAD.l} x2={W - PAD.r} y1={sy(refLine.y)} y2={sy(refLine.y)} stroke="var(--text-secondary)" strokeDasharray="3 4" />
            <text x={PAD.l + 4} y={sy(refLine.y) - 5} fontSize="11" fill="var(--text-secondary)">{refLine.label}</text>
          </g>
        )}
        {series.map((s) => (
          <path key={s.name} d={path(s)} fill="none" stroke={s.color} strokeWidth="2" strokeLinejoin="round" />
        ))}
        {ends.map(({ s, y }) => (
          <g key={s.name}>
            <circle cx={sx(s.points.at(-1)!.x)} cy={sy(s.points.at(-1)!.y)} r="4" fill={s.color} stroke="var(--surface-1)" strokeWidth="2" />
            <text x={W - PAD.r + 8} y={y} dy="0.32em" fontSize="12" fill="var(--text-primary)">{s.name}</text>
          </g>
        ))}
        {hover && (
          <g pointerEvents="none">
            <line x1={sx(hover.x)} x2={sx(hover.x)} y1={PAD.t} y2={H - PAD.b} stroke="var(--text-secondary)" strokeOpacity="0.5" />
            {series.map((s) => {
              const v = valueAt(s, hover.x);
              return v ? <circle key={s.name} cx={sx(hover.x)} cy={sy(v.y)} r="4.5" fill={s.color} stroke="var(--surface-1)" strokeWidth="2" /> : null;
            })}
          </g>
        )}
        <rect
          x={PAD.l} y={PAD.t} width={W - PAD.l - PAD.r} height={H - PAD.t - PAD.b}
          fill="transparent" onPointerMove={onMove} onPointerLeave={() => setHover(null)}
        />
      </svg>
      {hover && (
        <div className="tooltip" style={{ left: Math.min(hover.px + 12, (box.current?.clientWidth ?? 400) - 170), top: 10 }}>
          <div style={{ color: "var(--text-secondary)", marginBottom: 4 }}>{xLabel}: {formatX(hover.x)}</div>
          {series.map((s) => {
            const v = valueAt(s, hover.x);
            return (
              <div key={s.name}>
                <span className="swatch" style={{ background: s.color }} />
                {s.name}: <strong>{v ? formatY(v.y) : "—"}</strong>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
