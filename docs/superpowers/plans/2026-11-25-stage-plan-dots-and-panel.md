# Stage plan shapes Dots and Panel: implementation plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Two new stage plan shapes, Dots (round lamps in a Row, Grid, Ring or Flower) and Panel (a rectangle cut into blocks), drawn on the Patch plan, both operator stage views and the operator page's small map.

**Architecture:** One pure function in `web/shared/stage.js` places every segment of a Dots or Panel fixture inside a box; every view calls it. Three optional fixture fields (`layout`, `perRow`, `snake`) are stored, sent in the layout and kept by Compare with a file. Patch gets the two shapes, their choices and Outline's corner handle.

**Tech Stack:** Node.js 24 with type stripping (`.ts`, no build), zod schema, plain HTML + JS pages, `node:test`.

**Spec:** `docs/superpowers/specs/2026-11-25-stage-plan-dots-and-panel-design.md`

## Global Constraints

- Shapes are drawing only: no change to the engine, the DMX output or the visualiser buffer ("fixtures in show order, each fixture's segments in channel order").
- A fixture without a stored `shape`, and a stored `'dot'` with several segments, draw exactly as today.
- The count of lamps or blocks is always the fixture's segment count (`segments` in the layout, `planChannels(...).cells` on the server, `profileById.get(f.profile).segments` on the Patch page).
- Shape row order: **Dot · Beam · Bar · Outline · Dots · Panel · Smoke**; one line on the iPad (1080 px); quiet controls (`ds-btn--quiet`, like Across/Upright).
- Help lines, word for word: Dots "For a light with separate lamps, like a cluster or a blinder. Drag the corner handle to change its size." Panel "For a light whose face is cut into blocks, like an LED panel. Drag the corner handle to change its size." Flower warning "Flower needs 7 or 19 lamps; drawn as a ring."
- New sizes: Dots w 0.06, h 0.14; Panel w 0.12, h 0.12.
- Reversed mirrors the layout left to right in every Dots layout and in Panel (segment 1 keeps its starting place). Dots and Panel are not flipped by `coloursOf` in `web/shared/stagedraw.js`.
- The Patch plan shows no live colour; the operator views follow docs/design-system.md's brightness rules as today's LEDs do.
- Manual control's "Segments of …" row (`buildSegRow`) is not changed.
- TypeScript: erasable syntax only, `.ts` imports, `import type` for types. Writing: plain words, sentence case.
- Before every commit: `npm test` and `npm run typecheck` pass. On this PC two data-marker LAN tests and the APC "Flash is held" test can fail in a full run; rerun a failing file alone before calling it real.

## Review Focus

1. A fixture whose type changes to a different segment count after its shape was set (Flower with 8, `perRow` larger than the count): draws without errors (Flower falls back to Ring, `perRow` is capped at the count). Test in Task 1.
2. A Dots or Panel fixture with 1 segment: one lamp or block filling the box, no division by zero. Test in Task 1.
3. A tiny box (0.02 × 0.02) or a long thin one (Panel w 0.5, h 0.02): every cell has a positive size and stays inside the box. Test in Task 1.
4. Reversed with Snake and a short last row together: every segment placed once, inside the box, mirrored. Test in Task 1.
5. A Lightkey file (no shape fields) compared with a show where a fixture is Dots · Flower with a size: taking the file keeps `shape`, `layout`, `perRow`, `snake`, `w` and `h`. Test in Task 2.

---

### Task 1: Where each segment sits (geometry)

**Files:**
- Modify: `web/shared/stage.js` (after `outlineCells`), `web/shared/stage.d.ts`
- Test: create `server/test/stage-cells.test.ts`

**Interfaces:**
- Produces:
  - `export const DOT_LAYOUTS = ['row', 'grid', 'ring', 'flower']`
  - `export function flowerFits(count: number): boolean`: true for 7 and 19.
  - `export function gridColumns(count: number, aspect: number, perRow?: number | null): number`: `perRow` capped to 1..count when given; otherwise the columns with the lowest score `|ln(cellAspect)| + 0.5 * empty / cols`, where `rows = ceil(count / cols)`, `cellAspect = (aspect / cols) / (1 / rows)`, `empty = rows * cols - count`; ties go to more columns.
  - `export function cellsOf(f, count, box): { kind: 'dots' | 'panel'; cells: { x: number; y: number; w: number; h: number; segment: number }[] }`: `f` has `shape` (`'dots'` or `'panel'`), `layout`, `perRow`, `snake`, `reversed`; `box` is `{ left, top, width, height }` in any units equal across and down on screen. Each cell's `x, y` is its middle; a dot's `w` and `h` are its diameter. Cells are listed by segment (index k is segment k).
  - `export function planCells(f, count)`: the same in plan fractions (box `f.x ± w/2`, `f.y ± h/2`, measured on screen with `PLAN_ASPECT`, converted back).

Placement rules (from the spec): Row left to right; Grid and Panel in rows from the top-left, Snake turning every second row; a short last row starts where its row starts; Ring evenly from the top, clockwise (screen y down); Flower 7: the middle, then six at one pitch at −90°, −30°, 30°, 90°, 150°, 210°; Flower 19: then twelve clockwise from the top, alternating 2 pitches at −90° + 60°·k and √3 pitches at −60° + 60°·k; Flower with another count draws as Ring; Reversed mirrors every x about the box's middle. Dots: diameter 0.75 of the pitch (gaps a third of a lamp), scaled so all lamps fit inside the box. Panel: blocks fill the box edge to edge (`w = width / cols`, `h = height / rows`).

- [ ] **Step 1: Write the failing tests** in `server/test/stage-cells.test.ts`:
  - `gridColumns`: `(8, 2.4) === 4`, `(9, 1) === 3`, `(7, 1) === 3`, `(1, 2.4) === 1`, `(8, 2.4, 2) === 2`, `(8, 2.4, 50) === 8`, `(8, 2.4, 0) === 1`.
  - `flowerFits`: true for 7 and 19, false for 1, 6, 8.
  - Flower 7 in a square box: segment 0 at the middle; segment 1 straight above it; segments 1 to 6 go clockwise (each angle from the middle 60° more than the last); reversed: segment 0 still in the middle, segment 1 still above, segment 2 to the upper left.
  - Flower 19: 19 cells, segment 7 straight above segment 1, no two dots overlapping.
  - Flower with 8: same positions as Ring with 8.
  - Ring 5: segment 0 at the top, clockwise; all cells the same distance from the middle.
  - Row 4: y all at the middle, x increasing; reversed: x decreasing.
  - Panel, 8 in a box 240 × 100, no `perRow`: 4 columns, 2 rows, blocks 60 × 50; segment 4 under segment 0. With `snake`: segment 4 under segment 3. With `reversed`: segment 0 at the top right.
  - Grid, 7 with `perRow` 4: row 2 has 3 cells starting at the left; with `snake` and `reversed` the 7 segments are each placed once, inside the box (Review Focus 4).
  - 1 segment, Dots and Panel: one cell centred in the box, `w > 0` (Review Focus 2).
  - Boxes 0.02 × 0.02 and 0.5 × 0.02 (via `planCells`), every layout, count 7: all `w, h > 0`, every cell inside the box, no NaN (Review Focus 3).
  - Every Dots layout: no two dots overlap.

- [ ] **Step 2: Run** `node --test server/test/stage-cells.test.ts`. Expected: FAIL (`cellsOf` is not exported).

- [ ] **Step 3: Implement** `DOT_LAYOUTS`, `flowerFits`, `gridColumns`, `cellsOf` and `planCells` in `web/shared/stage.js` per the Interfaces block and placement rules, and add their types to `web/shared/stage.d.ts`.

- [ ] **Step 4: Run** `node --test server/test/stage-cells.test.ts` and `npm run typecheck`. Expected: PASS, no type errors.

- [ ] **Step 5: Commit**: `git add web/shared/stage.js web/shared/stage.d.ts server/test/stage-cells.test.ts` and `git commit -m "Stage plan: where each lamp or block of Dots and Panel sits"`.

### Task 2: Storing the shapes, sending them, comparing them

**Files:**
- Modify: `packages/shared/src/schema.ts:51-80` (FixtureShape, Fixture), `server/src/layout.ts:140-150` (the layout's fixture type) and `:287-292` (where it is filled), `packages/shared/src/merge.ts:80-100` (`takenShape`) and `:136` (the compare line), `web/shared/stageview.d.ts` (`ViewFixture`), `web/patch/plan.d.ts` (`Shape`, `PlanFixture`)
- Test: `packages/shared/test/stage.test.ts`, `packages/shared/test/merge.test.ts`, `server/test/stageview.test.ts`

**Interfaces:**
- Produces: `FixtureShape` = `'dot' | 'beam' | 'bar' | 'outline' | 'dots' | 'panel' | 'smoke'`; on `Fixture`: `layout?: 'row' | 'grid' | 'ring' | 'flower'`, `perRow?: number` (int, 1 to 512), `snake?: boolean`; on the layout's fixture: `layout: string | null; perRow: number | null; snake: boolean`.

- [ ] **Step 1: Write the failing tests**:
  - `stage.test.ts`, test `'Dots and Panel and their choices pass the schema; bad ones do not'`: a fixture with `shape: 'dots', layout: 'flower', perRow: 3, snake: true` parses; `layout: 'hex'`, `perRow: 0` and `perRow: 1.5` each throw.
  - `merge.test.ts`, test `'a Lightkey file keeps our Dots or Panel, its choices and its size'`: ours `{ shape: 'dots', layout: 'flower', w: 0.06, h: 0.14 }`, theirs without shape fields and with `w: 0.2, h: 0`: the taken fixture has `shape 'dots'`, `layout 'flower'`, `w 0.06`, `h 0.14` (Review Focus 5). Same for `{ shape: 'panel', perRow: 4, snake: true }`.
  - `merge.test.ts`, test `'a change of layout, in a row or snake is a change on the stage plan'`: the compare reports `'changed on the stage plan'` for each.
  - `stageview.test.ts`, test `'the layout sends Dots choices, or null'`: build the layout from a show with one Dots · Grid fixture (`perRow: 4, snake: true`) and one Dot; the first has `layout 'grid', perRow 4, snake true`, the second `layout null, perRow null, snake false`.

- [ ] **Step 2: Run** those three files with `node --test`. Expected: FAIL.

- [ ] **Step 3: Implement**: extend `FixtureShape` and `Fixture` in `schema.ts`; in `merge.ts`, `takenShape` treats `layout`, `perRow` and `snake` like `angle` (a file with any shape field is taken as is) and keeps `w` and `h` for `'dots'` and `'panel'` as for `'outline'`, and the compare line includes the three fields; in `layout.ts`, add the three fields to the type and fill them as `f.layout ?? null`, `f.perRow ?? null`, `f.snake ?? false`; update `ViewFixture` and `PlanFixture`/`Shape`.

- [ ] **Step 4: Run** the three files and `npm run typecheck`. Expected: PASS.

- [ ] **Step 5: Commit**: `git add` the files above, `git commit -m "Dots and Panel are stored, sent in the layout and kept by Compare with a file"`.

### Task 3: Choosing Dots or Panel and its choices (Patch editing logic)

**Files:**
- Modify: `web/patch/plan.js` (`setShape`, `boundsOf`, `changeTogether`), `web/patch/plan.d.ts`
- Test: `server/test/stage-plan.test.ts`

**Interfaces:**
- Consumes: `DOT_LAYOUTS` (Task 1).
- Produces: `export const DOTS_W = 0.06, DOTS_H = 0.14, PANEL_W = 0.12, PANEL_H = 0.12`; `export function setDotsLayout(f, layout: string): void` (ignores a layout not in `DOT_LAYOUTS`; `'row'` is stored as missing); `export function setPerRow(f, n: number | null): void` (null, 0 or not a whole number drops it); `export function setSnake(f, on: boolean): void` (false drops it). `resizeOutline` is used for the Dots and Panel corner too; `changeTogether(lead, 'corner', ...)` uses each shape's own default size as its fallback.

- [ ] **Step 1: Write the failing tests** in `stage-plan.test.ts`:
  - `'choosing Dots or Panel gives it a starting box and keeps it on the plan'`: `setShape(f, 'dots')` gives `w 0.06, h 0.14`, no `angle` or `reach`; near the right edge (`x 0.99`) it moves to `x 0.97`; Panel gives `w 0.12, h 0.12`.
  - `'another shape drops the Dots choices'`: a Dots fixture with `layout, perRow, snake` set to Bar has none of the three.
  - `'Dots choices are stored only when they say something'`: `setDotsLayout(f, 'flower')` stores it, `'row'` and `'hex'` leave none; `setPerRow(f, 4)` stores 4, `setPerRow(f, null)` and `(f, 1.5)` drop it; `setSnake(f, false)` drops it.
  - `'Dots and Panel take up their box, like an outline'`: `boundsOf` of a Panel at 0.5, 0.5 with w 0.12, h 0.12 is left 0.44, right 0.56, top 0.44, bottom 0.56.
  - `'several Dots and Panels grow by the same size'`: `changeTogether` with `'corner'` as in the outline test.

- [ ] **Step 2: Run** `node --test server/test/stage-plan.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement** the Interfaces in `plan.js`; `setShape` to `'dots'`/`'panel'` sets the box, drops `angle` and `reach`, and clamps x, y as for Outline; every other shape drops `layout`, `perRow`, `snake`. Update `plan.d.ts`.

- [ ] **Step 4: Run** `node --test server/test/stage-plan.test.ts` and `npm run typecheck`. Expected: PASS.

- [ ] **Step 5: Commit**: `git commit -m "Patch: choosing Dots or Panel, their layout, in a row and snake"` with the three files.

### Task 4: The Patch page

**Files:**
- Modify: `web/patch/index.html:208-222` (shape row and the choices next to it), `web/patch/patch.js` (`renderStage` ~1534, `placeFixture` ~1493, `SHAPE_HINTS` ~1648, `renderPlanTools` ~1657, the shape click handler ~1708), the Patch page's stylesheet (where `.plan-item.outline` is styled), `docs/setting-up-a-show.md:77-82`, `docs/DECISIONS.md`
- Test: browser check (below); the logic is covered by Tasks 1 and 3.

**Interfaces:**
- Consumes: `planCells`, `flowerFits` (Task 1); `setDotsLayout`, `setPerRow`, `setSnake`, `resizeOutline` (Task 3).

- [ ] **Step 1: Shape row**: add `<button type="button" role="radio" data-shape="dots">Dots</button>` and `data-shape="panel">Panel</button>` after Outline. Next to the row, beside `planTurn`, add a quiet `planCellsTools` group: a Layout segmented control (Row, Grid, Ring, Flower; Dots only), an "In a row" number field (Dots Grid and Panel; empty = worked out) and a Snake toggle (same). Every change applies to each selected fixture of that shape, then `changed()` and `renderStage()`.

- [ ] **Step 2: Drawing on the plan**: a Dots or Panel fixture's body is sized like an Outline (`w`, `h`, label below its box). Inside it, one child per cell from `planCells(f, segments)`, positioned in percent of the body: circles for Dots, blocks with thin dark lines for Panel, in the plan's quiet colours. A selected one gets the corner handle (`handle('corner', 'corner', 'Drag to change its size', 'nwse-resize', f, (p) => resizeOutline(f, p))`).

- [ ] **Step 3: Hints**: add the two `SHAPE_HINTS` lines from Global Constraints; include `'dots'` and `'panel'` in the "Drag a handle on any of them" line; when a selected Dots fixture is Flower and its segment count fails `flowerFits`, show the Flower warning in `planToolsHint`.

- [ ] **Step 4: Docs**: in `docs/setting-up-a-show.md`, add Dots and Panel to the shape list and a line each for their choices, with the P1 Mini (Dots · Flower) and a panel light as examples. In `docs/DECISIONS.md`, add a dated entry (25 Nov 2026): Dots and Panel as two shapes, segment count from the type, Reversed mirrors, the segment buttons stay a row; link the spec.

- [ ] **Step 5: Check in the browser**: start the preview (`preview_start` with `start`), open `/patch/`, add a fixture of type `portman-p1-mini-pixel`, choose Dots, then Flower: 7 circles, the middle one first, the box with a corner handle, the Flower hint absent. Choose Grid, set In a row to 4, toggle Snake: circles move. Choose Panel: blocks fill the box. Resize with the corner. No console errors (`read_console_messages`). Take a screenshot.

- [ ] **Step 6: Run** `npm test` and `npm run typecheck`. Expected: PASS.

- [ ] **Step 7: Commit**: `git commit -m "Patch: Dots and Panel on the stage plan"` with the files above.

### Task 5: The operator stage views

**Files:**
- Modify: `web/shared/stageview.js` (`lengthOf` ~165, `poolOf` ~123, `frontPlacement` ~178), `web/shared/stagedraw.js` (`coloursOf` ~171, the LED painting loop ~286, `buildAbove` ~445, `buildFront` ~588), `web/shared/stageview.d.ts`
- Test: `server/test/stageview.test.ts`

**Interfaces:**
- Consumes: `cellsOf`, `planCells` (Task 1); the layout's `layout`, `perRow`, `snake` (Task 2).
- Produces: `frontPlacement` returns, for Dots and Panel, `cells` (from `cellsOf`, in pixels) and `segments` (one per cell, at the cell's middle x and the face's bottom); an LED entry may be a block `{ x, y, w, h, seg, block: true }` (x, y its top-left), painted with `ctx.rect`.

- [ ] **Step 1: Write the failing tests** in `stageview.test.ts`:
  - `'Dots and Panel throw a pool from each lamp or block'`: `poolOf` of a Dots · Flower fixture with 7 segments hung on the truss gives 7 spots, spot 0 straight below the middle lamp's plan position by the truss's `dy`.
  - `'from the audience, Dots and Panel keep their box's shape and place each lamp'`: `frontPlacement` of a Panel (`w 0.24, h 0.1`, 8 segments) hung on the truss in a 640 × 300 box: `width` = 0.24 × 640; `height` = `width` ÷ (0.24 × 2.4 ÷ 0.1); 8 `cells` inside the face; 8 `segments` with x at the cells' middles.
  - `'Dots and Panel guess where they hang like a Dot'`: `hangsOf` of Dots at y 0.85 is `'stand'`, at y 0.5 `'truss'`.

- [ ] **Step 2: Run** `node --test server/test/stageview.test.ts`. Expected: FAIL.

- [ ] **Step 3: Implement in `stageview.js`**: `lengthOf` gives `(f.w ?? 0) * w` for Dots and Panel; `poolOf` gives one spot per `planCells` cell (moved by the hang's `dx, dy`, radius `p.r`); `frontPlacement` gives Dots and Panel the face size from the Interfaces, placed vertically by hangs as other lights (truss under the truss, wall and riser standing on the floor line, stand at the stand's top, side with its bottom on the floor line), with `cells` and `segments` from `cellsOf`.

- [ ] **Step 4: Implement in `stagedraw.js`**:
  - `coloursOf` doesn't flip Dots and Panel, since their geometry already places Reversed.
  - The LED loop paints `block` entries with `ctx.rect(d.x, d.y, d.w, d.h)`.
  - `buildAbove`: Dots as round LEDs at the `planCells` positions (mapped by `P`), with `ledGlows`; Panel as a dark rect the box's size (`box(...)`) with block LEDs one line-width inside each block.
  - `buildFront`: for every hang but stand, the face as in `buildAbove` at `place.cells` (Panel's dark rect; Dots without a housing), then that hang's light per `place.segments` as today (truss beams and pools, wall arches, riser glow, side pool). On a stand, what today's stand draws.

- [ ] **Step 5: Run** `node --test server/test/stageview.test.ts`, `npm test`, `npm run typecheck`. Expected: PASS.

- [ ] **Step 6: Check in the browser**: with the preview from Task 4 (a P1 Mini as Dots · Flower and a Panel fixture saved), open `/operator/`, switch the stage view between Above and Audience, and set each fixture's group to a colour: lamps and blocks lit in place, nothing bright. Screenshot both views.

- [ ] **Step 7: Commit**: `git commit -m "Stage views: Dots and Panel from above and from the audience"` with the files above.

### Task 6: The operator page's small map and the last checks

**Files:**
- Modify: `web/operator/app.js` (~5405 building `manualFix`, ~5469 `placeManual`), the operator stylesheet where `.mvis.outline` is styled
- Test: browser check; `npm test`, `npm run typecheck`, `npm run jump-check`

**Interfaces:**
- Consumes: `cellsOf` (Task 1).

- [ ] **Step 1: Implement**: `stored === 'dots' || stored === 'panel'` keeps that shape; its `vis` is an SVG like the outline's, with one `circle` (Dots) or `rect` (Panel) per segment, in segment order (`cells[s]` is segment s), so the existing painting by segment works. In `placeManual`, size it like an Outline (`vw`, `vh` from `w`, `h`, 14 px at least) and set each cell from `cellsOf(f, segs, { left: 1.5, top: 1.5, width: vw - 3, height: vh - 3 })`.

- [ ] **Step 2: Check in the browser**: on `/operator/`, open manual control: the P1 Mini shows its flower, the Panel its blocks, each lit in its segment's colour as segments are picked; the "Segments of …" row is still a straight row. No console errors. Screenshot.

- [ ] **Step 3: Run** `npm test`, `npm run typecheck` and `npm run jump-check`. Expected: all pass (jump-check: no fixture steps more than 5% per frame).

- [ ] **Step 4: Commit**: `git commit -m "Operator page: Dots and Panel on the small map"` with the files above. Stop the preview server.
