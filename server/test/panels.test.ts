// Each device keeps its own panel layout on the Live page (Arrange), on the server, known by its cookie.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { App } from '../src/app.ts';
import { DEFAULT_LAYOUT, DEVICES_KEPT, Panels } from '../src/panels.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));
const seedPath = join(root, 'server/seed/demo-show.json');

const FULL = {
  stage: { x: 0, y: 0, w: 8, h: 7 },
  who: { x: 0, y: 7, w: 8, h: 1 },
  pads: { x: 8, y: 0, w: 4, h: 5 },
  colour: null,
};

test('Panels: kept per device, read back after a restart, checked, and only the newest devices kept', () => {
  const dir = mkdtempSync(join(tmpdir(), 'light-runner-panels-'));
  try {
    const file = join(dir, 'panels.json');
    const a = new Panels(file);
    assert.deepEqual(a.get('x'.repeat(32)), DEFAULT_LAYOUT);
    a.set('a'.repeat(32), { use: 'full', full: FULL, simple: null });
    const b = new Panels(file);
    assert.deepEqual(b.get('a'.repeat(32)).full, FULL);
    assert.deepEqual(b.get(undefined), DEFAULT_LAYOUT);
    // Off the page, or covering another panel: refused.
    assert.throws(() => b.set('a'.repeat(32), { use: 'full', full: { ...FULL, pads: { x: 10, y: 0, w: 4, h: 2 } }, simple: null }));
    assert.throws(() => b.set('a'.repeat(32), { use: 'full', full: { ...FULL, pads: { x: 7, y: 0, w: 4, h: 2 } }, simple: null }));
    assert.throws(() => b.set('a'.repeat(32), { use: 'full', full: { ...FULL, stage: null }, simple: null }), 'the stage always shows');
    // Who in the top bar: its row is free for the others.
    const docked = { ...FULL, who: 'top', stage: { x: 0, y: 0, w: 8, h: 8 } };
    assert.deepEqual(b.set('a'.repeat(32), { use: 'full', full: docked, simple: null }).full, docked);
    assert.throws(() => b.set('a'.repeat(32), { use: 'full', full: { ...FULL, pads: 'top' }, simple: null }), 'only Who docks');
    // Fade, Tempo and Master: top, bottom or hidden.
    const moved = { ...FULL, controls: { fade: 'bottom', tempo: 'hidden', master: 'top' } };
    assert.deepEqual(b.set('a'.repeat(32), { use: 'full', full: moved, simple: null }).full, moved);
    assert.throws(() => b.set('a'.repeat(32), { use: 'full', full: { ...FULL, controls: { fade: 'left', tempo: 'top', master: 'top' } }, simple: null }));
    for (let i = 0; i < DEVICES_KEPT + 5; i++) b.set(i.toString(16).padStart(32, '0'), DEFAULT_LAYOUT);
    assert.deepEqual(new Panels(file).get('a'.repeat(32)), DEFAULT_LAYOUT, 'the oldest device was let go');
    writeFileSync(file, '{ not json');
    assert.deepEqual(new Panels(file).get('a'.repeat(32)), DEFAULT_LAYOUT);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('/api/panels: a new device gets a cookie, and its layout comes back to it only', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'light-runner-panels-'));
  const app = new App({ port: 0, host: '127.0.0.1', dataDir: dir, seedPath, webDir: join(root, 'web'), log: () => {} });
  await app.start();
  try {
    const url = `http://127.0.0.1:${app.port}/api/panels`;
    const first = await fetch(url);
    const cookie = (first.headers.get('set-cookie') ?? '').split(';')[0];
    assert.match(cookie, /^lr_device=[a-f0-9]{32}$/);
    assert.deepEqual(await first.json(), DEFAULT_LAYOUT);
    const layout = { use: 'simple', full: null, simple: FULL };
    const put = await fetch(url, { method: 'PUT', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify(layout) });
    assert.equal(put.status, 200);
    assert.equal(put.headers.get('set-cookie'), null, 'a known device keeps its cookie');
    assert.deepEqual(await (await fetch(url, { headers: { cookie } })).json(), layout);
    // Another device still has the built-in layout.
    assert.deepEqual(await (await fetch(url)).json(), DEFAULT_LAYOUT);
    const bad = await fetch(url, { method: 'PUT', headers: { cookie, 'content-type': 'application/json' }, body: JSON.stringify({ use: 'full', full: { ...FULL, pads: { x: 7, y: 0, w: 4, h: 2 } }, simple: null }) });
    assert.equal(bad.status, 400);
    assert.match((await bad.json()).error, /cover/);
  } finally {
    await app.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
