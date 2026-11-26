// Stage plan shapes, for drawing them on the Patch plan and the operator's stage view. No DOM, so it can be tested.
// Positions are fractions of the plan (x across, y down). Angles and lengths along an angle are measured in the
// Patch plan's proportions (PLAN_ASPECT wide to 1 high), so a turned bar ends at the same points in every view.

export const PLAN_ASPECT = 2.4;
/** A beam's cone opens this many degrees each side of where it points. */
export const BEAM_HALF_SPREAD = 20;
/** A new beam reaches about a third of the plan's height. */
export const BEAM_REACH = 0.14;

const rad = (deg) => (deg * Math.PI) / 180;

/**
 * A bar's middle line: length (a fraction of the plan's width), thickness (a fraction of its height) and angle
 * (degrees clockwise, 0 = across). A bar from before angles that is taller than wide is an upright bar:
 * its w is its thickness and its h its length.
 */
export function barAxis(f) {
  const w = f.w ?? 0, h = f.h ?? 0;
  if (f.angle == null && h > w * PLAN_ASPECT) return { length: h / PLAN_ASPECT, thickness: w * PLAN_ASPECT, angle: 90 };
  return { length: w, thickness: h, angle: f.angle ?? 0 };
}

/** A step of `length` along `angle`, as fractions of the plan. */
export function along(length, angle) {
  return { x: length * Math.cos(rad(angle)), y: length * Math.sin(rad(angle)) * PLAN_ASPECT };
}

/** A bar's two ends as fractions of the plan; segment 0 is at the first (the left or top end at 0° or 90°). */
export function barEnds(f) {
  const { length, angle } = barAxis(f);
  const d = along(length / 2, angle);
  return [{ x: f.x - d.x, y: f.y - d.y }, { x: f.x + d.x, y: f.y + d.y }];
}

/** A beam's cone: the lamp, the far corners of the cone and the tip in the middle, as fractions of the plan. */
export function beamCone(f) {
  const angle = f.angle ?? -90, reach = f.reach ?? BEAM_REACH;
  const tip = along(reach, angle);
  const side = (sign) => along(reach / Math.cos(rad(BEAM_HALF_SPREAD)), angle + sign * BEAM_HALF_SPREAD);
  const at = (d) => ({ x: f.x + d.x, y: f.y + d.y });
  return { lamp: { x: f.x, y: f.y }, left: at(side(-1)), right: at(side(1)), tip: at(tip) };
}

/** Half the width of a beam's cone where it reaches, as a fraction of the plan's width (the spread and its reach). */
export function beamHalfWidth(f) {
  return (f.reach ?? BEAM_REACH) * Math.tan(rad(BEAM_HALF_SPREAD));
}

/**
 * The cells of an outline, clockwise round its edge from the top-left corner (anticlockwise when reversed),
 * each as a list of points in pixels. `box` is the outline's left, top, width and height in pixels.
 */
export function outlineCells(box, count, reversed = false) {
  const { left, top, width, height } = box;
  let corners = [[left, top], [left + width, top], [left + width, top + height], [left, top + height]];
  if (reversed) corners = [corners[0], ...corners.slice(1).reverse()];
  const sides = corners.map((c, k) => [c, corners[(k + 1) % 4]]);
  const lengths = sides.map(([a, b]) => Math.hypot(b[0] - a[0], b[1] - a[1]));
  const total = lengths.reduce((s, l) => s + l, 0);
  // The point at distance d along the edge.
  const pointAt = (d) => {
    for (let k = 0; k < 4; k++) {
      if (d <= lengths[k] || k === 3) {
        const t = lengths[k] ? Math.min(1, d / lengths[k]) : 0;
        const [a, b] = sides[k];
        return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
      }
      d -= lengths[k];
    }
  };
  // Corners along the way, so a cell bends round them.
  const cornerAt = [];
  let run = 0;
  for (let k = 0; k < 3; k++) cornerAt.push((run += lengths[k]));
  const n = Math.max(1, count);
  return Array.from({ length: n }, (_, s) => {
    const from = (total * s) / n, to = (total * (s + 1)) / n;
    return [pointAt(from), ...cornerAt.filter((c) => c > from && c < to).map(pointAt), pointAt(to)];
  });
}

/** The ways a Dots shape can lay out its lamps. */
export const DOT_LAYOUTS = ['row', 'grid', 'ring', 'flower'];

/** Whether Flower can draw this many lamps as a flower: a middle lamp with one ring (7) or two rings (19) round it. */
export function flowerFits(count) {
  return count === 7 || count === 19;
}

/**
 * How many columns a grid of `count` cells has. `perRow` decides when given (kept between 1 and `count`). Otherwise
 * the columns whose cells come out nearest square in a box `aspect` times wider than high, without many empty
 * places in the last row; a tie goes to more columns.
 */
export function gridColumns(count, aspect, perRow = null) {
  const n = Math.max(1, count);
  if (perRow != null) return Math.min(n, Math.max(1, Math.floor(perRow)));
  let best = 1, bestScore = Infinity;
  for (let cols = 1; cols <= n; cols++) {
    const rows = Math.ceil(n / cols), empty = rows * cols - n;
    const score = Math.abs(Math.log((aspect / cols) / (1 / rows))) + (0.5 * empty) / cols;
    if (score <= bestScore + 1e-12) { best = cols; bestScore = score; }
  }
  return best;
}

/**
 * Where each lamp (Dots) or block (Panel) of a fixture sits in `box` (left, top, width and height, in units that are
 * the same across and down on screen). Each cell's x and y is its middle; a lamp's w and h are its diameter.
 * Cells are listed by segment: index k is segment k. A grid picks its columns from the box's own shape, or from
 * `box.aspect` (wide over high) when a view draws the box in another shape than the plan's, so every view agrees.
 */
export function cellsOf(f, count, box) {
  const n = Math.max(1, count);
  const { left, top, width, height } = box;
  const midX = left + width / 2, midY = top + height / 2;
  const panel = f.shape === 'panel';
  const layout = panel ? 'grid' : DOT_LAYOUTS.includes(f.layout) ? f.layout : 'row';
  const mirror = (x) => (f.reversed ? 2 * midX - x : x);
  const small = Math.min(width, height);
  const dot = (x, y, d) => ({ x: mirror(x), y, w: d, h: d });
  let cells;

  if (layout === 'ring' || (layout === 'flower' && !flowerFits(n))) {
    if (n === 1) {
      cells = [dot(midX, midY, 0.75 * small)];
    } else {
      // Lamps are 3/4 of the way between neighbours; the outermost edge of the lamps touches the box.
      const sin = Math.sin(Math.PI / n);
      const radius = small / 2 / (1 + 0.75 * sin);
      const d = 1.5 * radius * sin;
      cells = Array.from({ length: n }, (_, k) => {
        const a = rad(-90 + (360 * k) / n);
        return dot(midX + radius * Math.cos(a), midY + radius * Math.sin(a), d);
      });
    }
  } else if (layout === 'flower') {
    const pitch = small / 2 / ((n === 19 ? 2 : 1) + 0.375);
    const at = (dist, deg) => dot(midX + dist * pitch * Math.cos(rad(deg)), midY + dist * pitch * Math.sin(rad(deg)), 0.75 * pitch);
    cells = [at(0, 0)];
    for (let k = 0; k < 6; k++) cells.push(at(1, -90 + 60 * k));
    if (n === 19) for (let k = 0; k < 6; k++) cells.push(at(2, -90 + 60 * k), at(Math.sqrt(3), -60 + 60 * k));
  } else {
    const cols = layout === 'row' ? n : gridColumns(n, box.aspect ?? width / Math.max(height, 1e-9), f.perRow);
    const rows = Math.ceil(n / cols);
    const cw = width / cols, ch = height / rows;
    const pitch = Math.min(cw, ch);
    // The lamps are centred in the box; a panel's blocks fill it.
    const gridLeft = midX - (cols * pitch) / 2, gridTop = midY - (rows * pitch) / 2;
    cells = Array.from({ length: n }, (_, k) => {
      const row = Math.floor(k / cols);
      let col = k % cols;
      if (f.snake && row % 2 === 1) col = cols - 1 - col;
      if (panel) return { x: mirror(left + (col + 0.5) * cw), y: top + (row + 0.5) * ch, w: cw, h: ch };
      return dot(gridLeft + (col + 0.5) * pitch, gridTop + (row + 0.5) * pitch, 0.75 * pitch);
    });
  }
  return { kind: panel ? 'panel' : 'dots', cells: cells.map((c, segment) => ({ ...c, segment })) };
}

/** The same as `cellsOf`, in fractions of the plan, for a fixture with x, y, w and h (its box's middle and size). */
export function planCells(f, count) {
  const w = (f.w ?? 0) * PLAN_ASPECT, h = f.h ?? 0;
  const out = cellsOf(f, count, { left: f.x * PLAN_ASPECT - w / 2, top: f.y - h / 2, width: w, height: h });
  return {
    kind: out.kind,
    cells: out.cells.map((c) => ({ x: c.x / PLAN_ASPECT, y: c.y, w: c.w / PLAN_ASPECT, h: c.h, segment: c.segment })),
  };
}
