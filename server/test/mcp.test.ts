// Claude's tools end to end: the MCP server (stdio) → a Light Runner server that never sends DMX. Checks the protocol,
// that a plan and a save leave the stage alone, and that go_live, Blackout and replacing a song need confirm: true.

import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { App } from '../src/app.ts';

const root = fileURLToPath(new URL('../../', import.meta.url));

async function start(t: TestContext) {
  const dataDir = mkdtempSync(join(tmpdir(), 'light-runner-mcp-'));
  const app = new App({ port: 0, host: '127.0.0.1', dataDir, seedPath: join(root, 'server/seed/demo-show.json'), webDir: join(root, 'web'), output: { kind: 'none' }, log: () => {} });
  await app.start();
  const url = `http://127.0.0.1:${app.port}`;
  const proc = spawn(process.execPath, [join(root, 'mcp/server.ts')], { env: { ...process.env, LIGHT_RUNNER_URL: url }, stdio: ['pipe', 'pipe', 'inherit'] });
  t.after(async () => {
    proc.kill();
    await app.stop();
    rmSync(dataDir, { recursive: true, force: true });
  });
  const waiting = new Map<number, (m: any) => void>();
  createInterface({ input: proc.stdout }).on('line', (l) => { const m = JSON.parse(l); waiting.get(m.id)?.(m); });
  let next = 1;
  const request = (method: string, params?: unknown) => new Promise<any>((resolve) => {
    const id = next++;
    waiting.set(id, resolve);
    proc.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n');
  });
  const call = async (name: string, args: object = {}) => {
    const r = (await request('tools/call', { name, arguments: args })).result;
    return { text: r.content[0].text as string, isError: !!r.isError };
  };
  return {
    app,
    request,
    call,
    ok: async (name: string, args: object = {}) => {
      const r = await call(name, args);
      assert.equal(r.isError, false, `${name}: ${r.text}`);
      return r.text;
    },
    refused: async (name: string, args: object, why: RegExp) => {
      const r = await call(name, args);
      assert.equal(r.isError, true, `${name} was not refused: ${r.text}`);
      assert.match(r.text, why);
    },
    get: async (path: string) => (await fetch(url + path)).json() as Promise<any>,
  };
}
type Rig = Awaited<ReturnType<typeof start>>;

/** What is on stage, without the parts that move by themselves. */
async function stage(rig: Rig) {
  const s = await rig.get('/api/state');
  return { look: s.look, master: s.master, tempo: s.tempo, groups: Object.fromEntries(Object.entries<any>(s.groups).map(([k, g]) => [k, [g.preset, g.level]])) };
}
const planId = (text: string) => /Plan (\w+)/.exec(text)![1]!;

test('the protocol: initialize, the tool list and its hints, unknown tools and wrong arguments', async (t) => {
  const rig = await start(t);
  const init = (await rig.request('initialize', { protocolVersion: '2025-06-18' })).result;
  assert.equal(init.protocolVersion, '2025-06-18');
  assert.match(init.instructions, /lights are real/);
  const { tools } = (await rig.request('tools/list')).result;
  const hint = (name: string) => tools.find((x: any) => x.name === name).annotations;
  assert.equal(hint('get_state').readOnlyHint, true);
  assert.equal(hint('blackout').destructiveHint, true);
  assert.equal(hint('prepare_look').destructiveHint, false);
  for (const x of tools) assert.equal(x.inputSchema.type, 'object', x.name);
  assert.equal((await rig.request('tools/call', { name: 'send_dmx' })).error.code, -32602);
  await rig.refused('set_master', { level: 140 }, /level/);
  await rig.refused('set_group', { group: 'Pulpit', level: 50, dmx: 1 }, /Invalid/);
});

test('reading: the stage and what there is to light, by name', async (t) => {
  const rig = await start(t);
  const state = JSON.parse(await rig.ok('get_state'));
  assert.equal(state.sending, 'off');
  assert.equal(state.next, 'Song 1');
  assert.ok(state.groups['Front wash']);
  const lights = JSON.parse(await rig.ok('get_lights'));
  assert.ok(lights.groups.find((g: any) => g.name === 'Front wash').colours.some((c: any) => c.name === 'Warm'));
  assert.equal(lights.runningOrder.find((l: any) => l.name === 'Song 1').groups['Back wall'], 'Purple');
  assert.match(await rig.ok('get_songs'), /No service is loaded/);
});

test('changing the stage now: songs, groups by name, Master, Undo, and plain refusals', async (t) => {
  const rig = await start(t);
  assert.match(await rig.ok('start_song', { song: 'song 1' }), /Song 1 started[\s\S]*Send DMX is off/);
  assert.equal((await stage(rig)).look, 'song-1');
  assert.match(await rig.ok('next'), /Song 2 started/);
  await rig.ok('set_group', { group: 'back wall', colour: 'Deep blue', level: 40 });
  assert.deepEqual((await stage(rig)).groups['back-wall'], ['back-deep-blue', 0.4]);
  await rig.ok('set_group', { group: 'back-wall', colour: '#ff0000' });
  assert.match((await stage(rig)).groups['back-wall'][0], /^live:back-wall:#ff0000/);
  await rig.ok('undo');
  assert.equal((await stage(rig)).groups['back-wall'][0], 'back-deep-blue');
  await rig.ok('back_to_saved');
  assert.equal((await stage(rig)).groups['back-wall'][0], 'back-purple');
  await rig.ok('set_master', { level: 80 });
  assert.equal((await stage(rig)).master, 0.8);
  await rig.ok('quick_look', { look: 'Walk-in' });
  assert.equal((await stage(rig)).groups['back-wall'][0], 'back-deep-blue');
  await rig.ok('basic_lights');
  assert.equal((await stage(rig)).look, 'safe');

  const before = await stage(rig);
  await rig.refused('start_song', { song: 'Nope' }, /no song in the running order "Nope".*Song 1/);
  await rig.refused('set_group', { group: 'Pulpit', colour: 'Nope' }, /no colour for Pulpit/);
  await rig.refused('set_group', { group: 'Pulpit', colour: '#12' }, /isn't a colour/);
  await rig.refused('set_group', { group: 'Pulpit' }, /colour or a level/);
  assert.deepEqual(await stage(rig), before);
});

test('Blackout needs a clear yes', async (t) => {
  const rig = await start(t);
  await rig.ok('start_song', { song: 'Song 1' });
  await rig.refused('blackout', { confirm: false }, /Not done/);
  assert.equal((await stage(rig)).look, 'song-1');
  await rig.ok('blackout', { confirm: true });
  assert.equal((await stage(rig)).look, 'blackout');
});

test('a plan leaves the stage alone until go_live with a yes; it is one Undo step', async (t) => {
  const rig = await start(t);
  await rig.ok('basic_lights'); // every group set, so Undo has something to put back in each
  await rig.ok('start_song', { song: 'Song 1' });
  const before = await stage(rig);
  const id = planId(await rig.ok('prepare_look', { changes: [{ group: 'Front wash', colour: 'Dim', level: 25 }, { group: 'Back wall', colour: 'Deep blue', level: 40 }] }));
  assert.deepEqual(await stage(rig), before);
  await rig.refused('go_live', { plan_id: id, confirm: false }, /Not sent/);
  await rig.refused('go_live', { plan_id: 'nope', confirm: true }, /no plan/);
  assert.deepEqual(await stage(rig), before);

  await rig.ok('go_live', { plan_id: id, confirm: true });
  const live = await stage(rig);
  assert.deepEqual(live.groups['front-wash'], ['front-dim', 0.25]);
  assert.deepEqual(live.groups['back-wall'], ['back-deep-blue', 0.4]);
  assert.deepEqual(live.groups['audience'], before.groups['audience']);
  await rig.ok('undo');
  assert.deepEqual((await stage(rig)).groups, before.groups);
});

test('saving a plan: a new song, a quick look, and over a song only with a yes; the stage never moves', async (t) => {
  const rig = await start(t);
  await rig.ok('start_song', { song: 'Song 3' });
  const before = await stage(rig);
  const id = planId(await rig.ok('prepare_look', { start_from: 'Song 1', changes: [{ group: 'Back wall', colour: 'Deep blue', level: 30 }] }));

  await rig.ok('save_look', { plan_id: id, as: 'song', name: 'Lūgšana', after: 'Song 2' });
  let layout = await rig.get('/api/layout');
  const at = layout.runningOrder.findIndex((l: any) => l.name === 'Lūgšana');
  assert.equal(layout.runningOrder[at - 1].name, 'Song 2');
  const back = layout.groups.findIndex((g: any) => g.id === 'back-wall');
  assert.equal(layout.runningOrder[at].entries[back].name, 'Deep blue');
  assert.equal(layout.runningOrder[at].levels[back], 0.3);

  await rig.ok('save_look', { plan_id: id, as: 'quick_look', name: 'Soft blue' });
  await rig.refused('save_look', { plan_id: id, as: 'replace_song', name: 'Song 4' }, /replaces the look of "Song 4"/);
  layout = await rig.get('/api/layout');
  assert.ok(layout.quickLooks.some((l: any) => l.name === 'Soft blue'));
  assert.equal(layout.runningOrder.find((l: any) => l.name === 'Song 4').entries[back].name, 'Purple');
  await rig.ok('save_look', { plan_id: id, as: 'replace_song', name: 'Song 4', confirm: true });
  layout = await rig.get('/api/layout');
  assert.equal(layout.runningOrder.find((l: any) => l.name === 'Song 4').entries[back].name, 'Deep blue');
  await rig.refused('save_look', { plan_id: id, as: 'replace_song', name: 'Basic lights', confirm: true }, /safe look/);
  assert.deepEqual(await stage(rig), before);
});

test('when Light Runner is not running, the tools say so', async (t) => {
  const rig = await start(t);
  await rig.app.stop();
  await rig.refused('get_state', {}, /doesn't answer/);
  await rig.refused('set_master', { level: 50 }, /connection to Light Runner|doesn't answer/);
});
