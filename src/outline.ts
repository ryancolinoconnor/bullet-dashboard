// Group outlines drawn over the normal card grid. Cards are laid out exactly as ungrouped cards
// would be; afterwards the view measures where a group's cards landed and draws one outline that
// hugs them. Pure geometry here (rects in, polygons / SVG path out), so it is unit-testable.

export interface Rect {
	left: number;
	top: number;
	width: number;
	height: number;
}

/** One grid row's slice of a group: x from l to r, y from t to b. */
export interface Band {
	l: number;
	r: number;
	t: number;
	b: number;
}

export type Pt = [number, number];

/**
 * Group card rects into row bands (cards whose tops are within `tol` px share a row), each grown
 * by `pad` px on every side. Bands come back top to bottom.
 */
export function rowBands(rects: Rect[], pad = 0, tol = 2): Band[] {
	const sorted = rects.filter((r) => r.width > 0 && r.height > 0).sort((a, b) => a.top - b.top || a.left - b.left);
	const bands: Band[] = [];
	let rowTop = -Infinity;
	for (const r of sorted) {
		const box = { l: r.left - pad, r: r.left + r.width + pad, t: r.top - pad, b: r.top + r.height + pad };
		const last = bands[bands.length - 1];
		if (last && Math.abs(r.top - rowTop) <= tol) {
			last.l = Math.min(last.l, box.l);
			last.r = Math.max(last.r, box.r);
			last.t = Math.min(last.t, box.t);
			last.b = Math.max(last.b, box.b);
		} else {
			bands.push(box);
			rowTop = r.top;
		}
	}
	return bands;
}

/**
 * Split bands into runs that read as one shape: consecutive rows whose x ranges overlap. Within a
 * run each band is stretched down to the next band's top, so the rows join with no gap.
 */
export function bandRuns(bands: Band[]): Band[][] {
	const runs: Band[][] = [];
	let cur: Band[] = [];
	for (const raw of bands) {
		const b = { ...raw };
		const prev = cur[cur.length - 1];
		if (prev && Math.max(prev.l, b.l) < Math.min(prev.r, b.r) && b.t >= prev.t) {
			if (prev.b < b.t) prev.b = b.t;
			else if (prev.b > b.t) b.t = prev.b;
			cur.push(b);
		} else {
			if (cur.length) runs.push(cur);
			cur = [b];
		}
	}
	if (cur.length) runs.push(cur);
	return runs;
}

/** Clockwise rectilinear polygon around a run of stacked bands, with redundant points removed. */
export function runPolygon(run: Band[]): Pt[] {
	if (!run.length) return [];
	const pts: Pt[] = [[run[0].l, run[0].t], [run[0].r, run[0].t]];
	for (let i = 0; i < run.length; i++) {
		pts.push([run[i].r, run[i].b]);
		if (i < run.length - 1) pts.push([run[i + 1].r, run[i].b]);
	}
	const k = run.length - 1;
	pts.push([run[k].l, run[k].b]);
	for (let i = k; i > 0; i--) {
		pts.push([run[i].l, run[i].t]);
		pts.push([run[i - 1].l, run[i].t]);
	}
	return simplify(pts);
}

/** Drop repeated points and middle points of straight runs (closed polygon). */
export function simplify(pts: Pt[]): Pt[] {
	let out = pts.filter((p, i) => {
		const q = pts[(i + pts.length - 1) % pts.length];
		return i === 0 || p[0] !== q[0] || p[1] !== q[1];
	});
	if (out.length > 1 && out[0][0] === out[out.length - 1][0] && out[0][1] === out[out.length - 1][1]) out.pop();
	let changed = true;
	while (changed && out.length > 2) {
		changed = false;
		for (let i = 0; i < out.length; i++) {
			const a = out[(i + out.length - 1) % out.length];
			const b = out[i];
			const c = out[(i + 1) % out.length];
			if ((a[0] === b[0] && b[0] === c[0]) || (a[1] === b[1] && b[1] === c[1])) {
				out = out.slice(0, i).concat(out.slice(i + 1));
				changed = true;
				break;
			}
		}
	}
	return out;
}

const n = (v: number) => String(Math.round(v * 10) / 10);

/** Closed SVG path through a polygon, every corner (convex or concave) rounded by up to `radius`. */
export function roundedPath(pts: Pt[], radius: number): string {
	const len = pts.length;
	if (len < 3) return "";
	const corner = (i: number) => {
		const v = pts[i];
		const p = pts[(i + len - 1) % len];
		const q = pts[(i + 1) % len];
		const dIn = Math.hypot(v[0] - p[0], v[1] - p[1]);
		const dOut = Math.hypot(q[0] - v[0], q[1] - v[1]);
		const r = Math.max(0, Math.min(radius, dIn / 2, dOut / 2));
		const a: Pt = [v[0] - ((v[0] - p[0]) / (dIn || 1)) * r, v[1] - ((v[1] - p[1]) / (dIn || 1)) * r];
		const b: Pt = [v[0] + ((q[0] - v[0]) / (dOut || 1)) * r, v[1] + ((q[1] - v[1]) / (dOut || 1)) * r];
		return { a, v, b };
	};
	const c0 = corner(0);
	let d = `M${n(c0.b[0])} ${n(c0.b[1])}`;
	for (let k = 1; k <= len; k++) {
		const c = corner(k % len);
		d += `L${n(c.a[0])} ${n(c.a[1])}Q${n(c.v[0])} ${n(c.v[1])} ${n(c.b[0])} ${n(c.b[1])}`;
	}
	return d + "Z";
}

/** Everything the view needs for one group: SVG path data and where to pin its label. */
export function groupOutline(rects: Rect[], pad: number, radius: number): { d: string; label: Band | null } {
	const runs = bandRuns(rowBands(rects, pad));
	const d = runs.map((run) => roundedPath(runPolygon(run), radius)).join("");
	return { d, label: runs.length ? runs[0][0] : null };
}
