# Stage plan shapes Dots and Panel: design

Date: 25 Nov 2026. Status: draft for Ilmārs's approval. It builds on the stage plan shapes (docs/superpowers/specs/2026-10-20-stage-plan-shapes-design.md), which left "panels (grids of cells)" out.

## Why

Some lights are several lamps or blocks in one housing, each its own segment, and none of today's shapes draws them as they look:

- **Portman P1 Mini LED** (built in since 25 Nov, patched as M1): seven hexagonal cells in a flower, one in the middle and six round it, in a round frame on a yoke. Each cell is a 1800 K filament with an RGBW glow behind it: seven segments.
- **A POLET 200 W "8+8 partition" strobe** (being considered, not bought): one rectangular face cut into 8 RGB blocks, 2 rows of 4, with a white strobe strip across the middle.

Today a Dot with several segments draws on the operator page's stage view as a tiny grid of square LEDs and on the Patch plan as one dot; a Bar draws them in a line. Ilmārs wants such lights drawn like the real thing, now and for lights bought later, so each lamp or block shows its own live colour.

## Goals

- Two new shapes on the Patch plan's shape row: **Dots** (round lamps with gaps between them) and **Panel** (a rectangle filled edge to edge with blocks). Ilmārs picked two shapes over one shape with a switch (see Approaches).
- The number of lamps or blocks is always the fixture type's segment count (as for Bar and Outline): nothing extra to type.
- Each lamp or block shows its segment's live colour on the operator page's stage views (from the front and from above) and its small map of fixtures (manual control). The Patch plan shows the lamps or blocks in their layout in its quiet colours, without live colour, as it draws every shape today.
- The numbering of the segments over the lamps or blocks can be matched to the real light.

## Non-goals

- Changing what is sent to the lights: shapes are drawing only. The engine and the visualiser buffer ("fixtures in show order, each fixture's segments in channel order") don't change.
- A type choosing its own default shape (for example the P1 Mini arriving as Dots · Flower). A fixture added from a type with several segments still arrives as a Bar, as now; the programmer picks Dots or Panel.
- Drawing a fixture-wide channel (the POLET's single white strip) as its own strip. As today, a colour channel shared by all segments shows in every segment (it follows the brightest one).
- Turning Dots or Panel at an angle.
- Lamp sizes, paths along several points, separate Ring or Matrix shapes (a ring is a Dots layout; a matrix is a Panel).

## Anti-goals

- Existing shows drawing differently. A fixture without a stored `shape` is worked out as today, and a stored Dot with several segments keeps today's drawing.
- Controls that stand out: the new choices are quiet, like Across/Upright for a Bar, and the shape row stays one line on the iPad (1080 px).
- Anything bright: the lamps and blocks follow the brightness rules in docs/design-system.md like today's LEDs.

## What it does

### The shape row

**Dot · Beam · Bar · Outline · Dots · Panel · Smoke** (Dots and Panel go after Outline, the other shapes with a size). While one of them is chosen, its own quiet choices show next to the row, as Across and Upright do for a Bar:

| Shape | Choices | Handle on the Patch plan |
| --- | --- | --- |
| Dots | Layout: **Row · Grid · Ring · Flower**. With Grid: **In a row** (a number) and **Snake** | One corner handle: its width and height, evenly about its middle (as Outline) |
| Panel | **In a row** (a number) and **Snake** | One corner handle, as Outline |

The help line under the plan says what each is for, as for the other shapes: Dots "For a light with separate lamps, like a cluster or a blinder", Panel "For a light whose face is cut into blocks, like an LED panel".

### Where each segment goes

Segments are numbered from 1 in channel order, as the engine numbers them. **Reversed** (already on every fixture) keeps segment 1 at its starting place and runs the rest the other way *(my call; it is how Outline already reverses)*: in Row, Grid and Panel it is the same layout mirrored left to right (segment 1 at the top right, rows running leftwards); in Ring and Flower, anticlockwise from the top (Flower's middle stays first). The geometry places the segments itself, reversed or not; the operator views' present trick of flipping a fixture's colours before drawing (`coloursOf` in `web/shared/stagedraw.js`) is not used for Dots and Panel.

- **Row:** left to right across the box.
- **Grid** (Dots) and **Panel:** rows of "In a row" from the top-left, each row left to right ("like reading"). **Snake**: every second row runs right to left, so the first of a row sits under the last of the row above. The last row may be short; it starts where its row starts (left, or right in a snake's leftward row). "In a row" is at least 1 and at most the count. Left empty (the default), it is worked out from the count and the box's shape on screen *(my call)*: the number of columns that makes each block or lamp closest to square in the box. So 8 in a new Panel (about 2.4 : 1 wide on screen) is 2 rows of 4, like the POLET, and 9 in a square box is 3 × 3.
- **Ring:** evenly round a circle, the first at the top, then clockwise.
- **Flower:** for 7 segments, the first in the middle and six round it, starting at the top and going clockwise; for 19, a second ring of twelve the same way. For any other count it draws as a Ring, and Patch says "Flower needs 7 or 19 lamps; drawn as a ring" under the row.

The P1 Mini's real order is not known yet (its manual numbers pixels 1 to 7 without a picture). Flower's order is a guess until Ilmārs checks it on the light; if the real one differs, the order changes before anything else is built on it, or a fixture setting fixes it (left to the owner when the answer is in).

### How they look

- **Dots:** round lamps with gaps of about a third of a lamp between them, as big as fit the box in the layout. On the Patch plan each lamp is a small circle in the plan's quiet colours; on the operator views each lamp glows in its segment's colour like today's LEDs. The box itself is not drawn.
- **Panel:** a dark rectangle the size of the box, cut into blocks edge to edge with thin dark lines between them; each block lit in its segment's colour on the operator views.
- From the front (the stage view from the audience), they hang where Hangs on says, as other shapes do; with no Hangs on, it is guessed from where the fixture sits on the plan, as for a Dot *(my call: these are lamps, not strips round something)*. The face keeps the box's width-to-height shape as it is on the Patch plan, and its width is the box's width in the view *(my call)*. Truss: the housing with its lamps or blocks, a beam down and a pool per segment from where that lamp is. Wall, riser, stand and side: as today's panel face, but with the layout's real positions instead of the square grid.
- From above: the lamps or blocks in their layout at the box's size.
- On the operator page's small map (manual control): the box at its size with its lamps or blocks, like an Outline there.

### Picking single lamps in manual control (owner's choice)

When one light with several segments is picked, manual control shows "Segments of …" with one button per segment (`buildSegRow` in `web/operator/app.js`), today in a straight line in bar order. For Dots and Panel the buttons sit **in the light's layout**: the P1 Mini's seven in a flower, the POLET's eight in 2 rows of 4, a ring round a circle, from the same geometry as the drawings (Reversed and Snake included). Ilmārs chose this so volunteers can see which button is which lamp.

- Each button stays a thumb-sized target on the iPad (the same size as today's segment buttons); the layout is spaced out to fit them, not shrunk to the light's real proportions.
- Tapping, the picked-segment markers and live colours work as today; only where each button sits changes.
- Bars, outlines, and a Dot (the single-point shape) with several segments keep today's straight row.

### Size

`w` and `h` are the box's width and height as fractions of the plan, as for an Outline. A new Dots box is about square on screen (w 0.06, h 0.14 on the 2.4:1 plan); a new Panel is w 0.12, h 0.12 *(both my call)*. Changing to Dots or Panel moves the fixture just enough to fit on the plan, as Outline does.

### Storage

On a fixture, all optional:

- `shape` gains `'dots'` and `'panel'`.
- `layout`: `'row' | 'grid' | 'ring' | 'flower'`, for Dots; missing = Row.
- `perRow`: whole number ≥ 1, for a Dots Grid and a Panel; missing = the squarest grid.
- `snake`: boolean, for a Dots Grid and a Panel; missing = false.

Changing to another shape drops `layout`, `perRow` and `snake` (as `angle` and `reach` are dropped today). `w`, `h` and `reversed` keep their meanings.

## Constraints

- The server sends the operator page each fixture's worked-out shape and, now, `layout`, `perRow` and `snake` in the layout (`server/src/layout.ts`), next to `angle` and `reach`.
- Where each segment sits is pure geometry, in `web/shared/stage.js` next to `outlineCells`, so the Patch plan, both operator views and the small map use the same positions, and it is tested without a browser.
- Compare with a file reports a change of `layout`, `perRow` or `snake` as "changed on the stage plan". Shapes belong to this installation (as now in `packages/shared/src/merge.ts`): a file's fixture with none of the shape fields keeps ours, and for Dots and Panel that includes their size (`w`, `h`), as for an Outline.
- Nothing is kept until Save, as on the rest of the Patch page. Several selected fixtures change together with the corner handle and the choices, as Outline's handle does now.
- The church's show (`shows/stage-l1.json`) is not changed here: Ilmārs sets M1 to Dots · Flower in Patch.
- Tests: the geometry (every layout, Snake, Reversed, short last rows, the worked-out grid, Flower's fallback, where the segment buttons sit), setting a shape and its choices, the schema, the layout the server sends, and Compare with a file. `npm test`, `npm run typecheck` and `npm run jump-check` stay green.
- Docs: docs/setting-up-a-show.md (the shape row) and docs/DECISIONS.md (why two shapes).

## Approaches

1. **Two shapes, Dots and Panel** (picked by Ilmārs). Each reads like the real light and its name says what it is; the shape row grows from five to seven quiet buttons, still one line on the iPad.
2. **One shape, Cells, with a round-or-square switch.** A shorter row, but one more switch to find on every such light, and "Cells" says less.
3. **Dots now, Panel later.** Less work now, but both share the layout and numbering, so the same code would be opened twice.

## Left to the builder

The exact gaps, line weights and minimum sizes in pixels; how the new choices sit in the row on narrow screens; the wording of the help lines beyond the above; how the front view spreads one segment's beam or wash so neighbours join; test names and file split.

## Open

- The P1 Mini's pixel order (which cell is 1 and which way they run). Ilmārs to check on the light; until then Flower uses middle first, then clockwise from the top.
