// Where each lamp or block of the stage plan shapes Dots and Panel sits (web/shared/stage.js).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { DOT_LAYOUTS, PLAN_ASPECT, cellsOf, flowerFits, gridColumns, planCells } from '../../web/shared/stage.js';

const near = (a: number, b: number, what = '') => assert.ok(Math.abs(a - b) < 1e-6, `${what} ${a} is not ${b}`);
const square = { left: 0, top: 0, width: 100, height: 100 };
const angleOf = (c: any, m: any) => (Math.atan2(c.y - m.y, c.x - m.x) * 180) / Math.PI;
const dots = (layout: string, n: number, extra: any = {}, box = square) => cellsOf({ shape: 'dots', layout, ...extra }, n, box).cells;
const noOverlap = (cells: any[]) => {
  for (let i = 0; i < cells.length; i++) for (let j = i + 1; j < cells.length; j++) {
    const dist = Math.hypot(cells[i].x - cells[j].x, cells[i].y - cells[j].y);
    assert.ok(dist >= cells[i].w - 1e-9, `dots ${i} and ${j} overlap`);
  }
};
const inside = (c: any, b: any) => {
  assert.ok(c.x - c.w / 2 >= b.left - 1e-9 && c.x + c.w / 2 <= b.left + b.width + 1e-9, 'inside across');
  assert.ok(c.y - c.h / 2 >= b.top - 1e-9 && c.y + c.h / 2 <= b.top + b.height + 1e-9, 'inside down');
};

test('how many columns a grid gets', () => {
  assert.equal(gridColumns(8, 2.4), 4);
  assert.equal(gridColumns(9, 1), 3);
  assert.equal(gridColumns(7, 1), 3);
  assert.equal(gridColumns(1, 2.4), 1);
  assert.equal(gridColumns(8, 2.4, 2), 2);
  assert.equal(gridColumns(8, 2.4, 50), 8);
  assert.equal(gridColumns(8, 2.4, 0), 1);
});

test('only 7 and 19 make a flower', () => {
  assert.deepEqual([7, 19].map(flowerFits), [true, true]);
  assert.deepEqual([1, 6, 8].map(flowerFits), [false, false, false]);
  assert.deepEqual([...DOT_LAYOUTS], ['row', 'grid', 'ring', 'flower']);
});

test('a flower of 7: the middle, then six clockwise from the top', () => {
  const c = dots('flower', 7);
  near(c[0].x, 50); near(c[0].y, 50);
  near(c[1].x, 50);
  assert.ok(c[1].y < 50);
  for (let k = 1; k < 6; k++) {
    const turn = (angleOf(c[k + 1], c[0]) - angleOf(c[k], c[0]) + 360) % 360;
    near(turn, 60, `turn ${k}`);
  }
  const r = dots('flower', 7, { reversed: true });
  near(r[0].x, 50); near(r[1].x, 50);
  assert.ok(r[1].y < 50);
  assert.ok(r[2].x < 50 && r[2].y < 50, 'segment 2 to the upper left');
  noOverlap(c);
});

test('a flower of 19', () => {
  const c = dots('flower', 19);
  assert.equal(c.length, 19);
  near(c[7].x, c[1].x);
  assert.ok(c[7].y < c[1].y);
  noOverlap(c);
  c.forEach((x) => inside(x, square));
});

test('a flower of another count is a ring', () => {
  assert.deepEqual(dots('flower', 8), dots('ring', 8));
});

test('a ring starts at the top and goes clockwise', () => {
  const c = dots('ring', 5);
  near(c[0].x, 50);
  assert.ok(c[0].y < 50);
  assert.ok(c[1].x > 50 && c[1].y < 50, 'segment 1 to the upper right');
  const r = Math.hypot(c[0].x - 50, c[0].y - 50);
  c.forEach((x) => near(Math.hypot(x.x - 50, x.y - 50), r));
  c.forEach((x) => inside(x, square));
  noOverlap(c);
});

test('a row goes left to right, or right to left when reversed', () => {
  const box = { left: 0, top: 0, width: 240, height: 100 };
  const c = dots('row', 4, {}, box);
  c.forEach((x) => near(x.y, 50));
  for (let k = 1; k < 4; k++) assert.ok(c[k].x > c[k - 1].x);
  const r = dots('row', 4, { reversed: true }, box);
  for (let k = 1; k < 4; k++) assert.ok(r[k].x < r[k - 1].x);
});

test('a panel fills its box in rows from the top left', () => {
  const box = { left: 0, top: 0, width: 240, height: 100 };
  const p = cellsOf({ shape: 'panel' }, 8, box);
  assert.equal(p.kind, 'panel');
  near(p.cells[0].w, 60); near(p.cells[0].h, 50);
  near(p.cells[4].x, p.cells[0].x);
  assert.ok(p.cells[4].y > p.cells[0].y);
  const s = cellsOf({ shape: 'panel', snake: true }, 8, box).cells;
  near(s[4].x, s[3].x);
  assert.ok(s[4].y > s[3].y);
  const r = cellsOf({ shape: 'panel', reversed: true }, 8, box).cells;
  assert.ok(r[0].x > 120 && r[0].y < 50, 'segment 0 at the top right');
});

test('a grid of 7 with 4 to a row', () => {
  const c = dots('grid', 7, { perRow: 4 });
  assert.equal(c.filter((x) => x.y > c[3].y + 1e-9).length, 3);
  near(c[4].x, c[0].x);
  for (const extra of [{ perRow: 4, snake: true, reversed: true }, { perRow: 4, snake: true }, { perRow: 3, reversed: true }]) {
    const g = dots('grid', 7, extra);
    assert.equal(new Set(g.map((x) => `${x.x.toFixed(6)},${x.y.toFixed(6)}`)).size, 7, 'each placed once');
    g.forEach((x) => inside(x, square));
    noOverlap(g);
  }
});

test('one segment sits in the middle of its box', () => {
  for (const shape of ['dots', 'panel']) {
    const [c] = cellsOf({ shape, layout: 'grid' }, 1, { left: 10, top: 20, width: 200, height: 80 }).cells;
    near(c.x, 110); near(c.y, 60);
    assert.ok(c.w > 0 && c.h > 0);
  }
});

test('tiny and thin boxes keep every cell inside, with a size', () => {
  for (const [w, h] of [[0.02, 0.02], [0.5, 0.02]]) {
    const f = { x: 0.5, y: 0.5, w, h };
    const box = { left: (0.5 - w / 2) * 2.4, top: 0.5 - h / 2, width: w * 2.4, height: h };
    for (const shape of ['dots', 'panel']) for (const layout of DOT_LAYOUTS) for (const snake of [false, true]) {
      const { cells } = planCells({ ...f, shape, layout, snake }, 7);
      assert.equal(cells.length, 7);
      for (const c of cells) {
        assert.ok(c.w > 0 && c.h > 0 && [c.x, c.y, c.w, c.h].every(Number.isFinite), 'a size, no NaN');
        inside({ x: c.x * 2.4, y: c.y, w: c.w * 2.4, h: c.h }, box);
      }
    }
  }
});

test('no layout of dots overlaps, on screen', () => {
  for (const layout of DOT_LAYOUTS) for (const n of [1, 2, 7, 12, 19]) {
    noOverlap(dots(layout, n, {}, { left: 0, top: 0, width: 240, height: 100 }));
    const { cells } = planCells({ shape: 'dots', layout, x: 0.5, y: 0.5, w: 0.2, h: 0.1 }, n);
    noOverlap(cells.map((c) => ({ ...c, x: c.x * 2.4, w: c.w * 2.4 })));
  }
});

test('a grid in a box of another shape picks its columns from the plan shape when given the aspect', () => {
  // The small map's box is far wider than the plan's: without the aspect, 8 blocks would be one row there.
  const f = { shape: 'panel', x: 0.5, y: 0.5, w: 0.12, h: 0.12 };
  const aspect = (f.w * PLAN_ASPECT) / f.h;
  const plan = planCells(f, 8).cells;
  const rowsOf = (cells: any[]) => new Set(cells.map((c) => Math.round(c.y * 1e6))).size;
  const wide = { left: 0, top: 0, width: 500, height: 94 };
  assert.equal(rowsOf(cellsOf(f, 8, wide).cells), 1, 'by its own box it would be one row');
  assert.equal(rowsOf(cellsOf(f, 8, { ...wide, aspect }).cells), rowsOf(plan));
  assert.equal(rowsOf(plan), 2);
});
