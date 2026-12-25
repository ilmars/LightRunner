// MCP server: the tools Claude uses to run the lights.
//
// Every tool goes through the running Light Runner server, with the same commands the pages send, so the server's own
// checks, the smooth fades and Undo apply to Claude exactly as to a person at the iPad. Two kinds of change:
//   - on the stage at once (start_song, set_group, ...), for when the person asked for the lights to change now;
//   - a plan (prepare_look), which changes nothing until go_live or save_look. It is built in Prepare, on a draft.
// Left out on purpose: Send DMX and the outputs, the PIN, backups, patching, deleting, Auto-follow, flash and smoke.
// Those are the person's, on Light Runner's own pages.
//
// Plain JSON-RPC 2.0 over stdio, one message per line (the MCP stdio transport); no SDK needed.
//
//   claude mcp add --scope user lights -- node /path/to/LightRunner/mcp/server.ts
//   LIGHT_RUNNER_URL=http://localhost:8080 (default) points it at the server.

import { randomBytes } from 'node:crypto';
import { createInterface } from 'node:readline';
import WebSocket from 'ws';
import { z } from 'zod';
import { HEX_COLOUR, SAFE_PRESET, BLACKOUT_PRESET } from '../packages/shared/src/index.ts';
import type { Command, LiveState, StageCommand } from '../packages/shared/src/index.ts';

const BASE = (process.env.LIGHT_RUNNER_URL ?? 'http://localhost:8080').replace(/\/+$/, '');
const VERSION = '0.1.0';
const TIMEOUT = 10_000;
const PLAN_MINUTES = 10;
/** The server answers a command before the stage it publishes shows it (on the next frame, 25 ms): wait for that. */
const SETTLE = 150;
const settle = () => new Promise((r) => setTimeout(r, SETTLE));

/** A refusal or problem in plain words, for Claude to pass on. */
class ToolError extends Error {}

// ---------- the parts of the server's layout used here ----------

interface Preset { id: string; name: string; light: { hex: string } | null; level: number }
interface Group { id: string; name: string; kind: string; presets: Preset[] }
interface Look {
  id: string;
  name: string;
  tempo: number | null;
  entries: ({ name: string } | null)[];
  levels: (number | null)[];
}
interface Song {
  sections: { kind: string; name: string; look: string | null }[];
  key: string | null;
  tempo: number | null;
  timeSignature: string | null;
  artist: string | null;
  notes: string | null;
}
interface Layout {
  show: string;
  groups: Group[];
  runningOrder: Look[];
  quickLooks: Look[];
  basicLights: string | null;
  songs: Record<string, Song>;
}

// ---------- talking to the server ----------

async function http<T>(method: 'GET' | 'POST', path: string): Promise<T> {
  let res: Response;
  try {
    res = await fetch(BASE + path, { method, signal: AbortSignal.timeout(TIMEOUT) });
  } catch {
    throw new ToolError(`Light Runner doesn't answer at ${BASE}. Is it running?`);
  }
  const body = (await res.json().catch(() => null)) as T & { error?: string } | null;
  if (!res.ok || body === null) throw new ToolError(body?.error ?? `Light Runner answered ${res.status}.`);
  return body;
}
const getLayout = () => http<Layout>('GET', '/api/layout');
const getState = () => http<LiveState>('GET', '/api/state');

/** Sends commands on one connection, in order, waiting for each answer. Stops at the first one refused. */
async function send(commands: Command[]): Promise<void> {
  const ws = new WebSocket(`${BASE.replace(/^http/, 'ws')}/ws`);
  let fail: (e: Error) => void = () => {};
  const broken = new Promise<never>((_, reject) => { fail = reject; });
  broken.catch(() => {}); // it may break after the last answer, when nobody is waiting
  const waiting = new Map<number, (error: string | null) => void>();
  const lost = () => fail(new ToolError(`The connection to Light Runner at ${BASE} was lost. Read get_state to see what is on stage.`));
  ws.on('error', lost);
  ws.on('close', lost);
  ws.on('message', (data, binary) => {
    if (binary) return;
    const msg = JSON.parse(String(data)) as { type?: string; ref?: number; error?: string | null };
    if (msg.type === 'result' && msg.ref !== undefined) waiting.get(msg.ref)?.(msg.error ?? null);
  });
  const timer = setTimeout(() => fail(new ToolError('Light Runner took too long to answer. Read get_state to see what is on stage.')), TIMEOUT);
  try {
    await Promise.race([new Promise((r) => ws.once('open', r)), broken]);
    for (const [ref, cmd] of commands.entries()) {
      const answer = new Promise<string | null>((r) => waiting.set(ref, r));
      ws.send(JSON.stringify({ type: 'command', ref, cmd }));
      const error = await Promise.race([answer, broken]);
      if (error) throw new ToolError(error);
    }
    await Promise.race([settle(), broken]);
  } finally {
    clearTimeout(timer);
    ws.close(); // a draft that is still open goes with its connection; the lights never saw it
  }
}

// ---------- names ----------

/** Finds one thing by its id, or by its name in any case. */
function find<T extends { id: string; name: string }>(list: T[], asked: string, what: string): T {
  const byId = list.find((x) => x.id === asked);
  if (byId) return byId;
  const same = (s: string) => s.trim().normalize('NFC').toLocaleLowerCase('lv');
  const named = list.filter((x) => same(x.name) === same(asked));
  if (named.length === 1) return named[0]!;
  if (named.length > 1) throw new ToolError(`There are ${named.length} called "${asked}". Use the id: ${named.map((x) => x.id).join(', ')}.`);
  throw new ToolError(`There is no ${what} "${asked}". There is: ${list.map((x) => `${x.name} (${x.id})`).join(', ') || 'none'}.`);
}

const lightGroups = (layout: Layout) => layout.groups.filter((g) => g.kind === 'light');
const percent = (v: number) => `${Math.round(v * 100)}%`;

function runs(group: Group, status: LiveState['groups'][string] | undefined): string {
  if (!status?.preset) return 'not set';
  if (status.preset === SAFE_PRESET) return 'Basic lights';
  if (status.preset === BLACKOUT_PRESET) return 'dark';
  if (status.live) return status.live.display;
  if (status.effect) return `effect ${status.effect.effect}`;
  return group.presets.find((p) => p.id === status.preset)?.name ?? status.preset;
}

function lookName(layout: Layout, id: string | null): string | null {
  if (id === null) return null;
  if (id === 'safe') return 'Basic lights';
  if (id === 'blackout') return 'Blackout';
  return [...layout.runningOrder, ...layout.quickLooks].find((l) => l.id === id)?.name ?? id;
}

function lookSummary(layout: Layout, look: Look) {
  const groups: Record<string, string> = {};
  layout.groups.forEach((g, i) => {
    const entry = look.entries[i];
    const level = look.levels[i];
    if (entry || typeof level === 'number') groups[g.name] = [entry?.name, typeof level === 'number' ? percent(level) : null].filter(Boolean).join(' at ');
  });
  return { id: look.id, name: look.name, groups };
}

// ---------- changes to groups ----------

const level = z.number().min(0).max(100).describe('percent, 0 to 100');
const colour = z.string().min(1).max(64).describe('the name or id of one of the group\'s own colours or effects (from get_lights), or any colour as #rrggbb');
const GroupChange = z.object({ group: z.string().describe('group name or id from get_lights'), colour: colour.optional(), level: level.optional() }).strict();
type GroupChange = z.infer<typeof GroupChange>;

/** The commands for one group's change, and the change in words. */
function groupCommands(layout: Layout, change: GroupChange, fade?: number): { commands: StageCommand[]; text: string; group: string } {
  const group = find(lightGroups(layout), change.group, 'light group');
  if (change.colour === undefined && change.level === undefined) throw new ToolError(`Say a colour or a level for ${group.name}.`);
  const commands: StageCommand[] = [];
  const words: string[] = [];
  if (change.colour !== undefined) {
    if (change.colour.startsWith('#')) {
      if (!HEX_COLOUR.test(change.colour)) throw new ToolError(`"${change.colour}" isn't a colour. Write it like #ffb46b.`);
      commands.push({ type: 'groupColour', group: group.id, colour: change.colour, ...(fade !== undefined ? { fade } : {}) });
      words.push(change.colour);
    } else {
      const preset = find(group.presets, change.colour, `colour for ${group.name}`);
      commands.push({ type: 'groupPreset', group: group.id, preset: preset.id, ...(fade !== undefined ? { fade } : {}) });
      words.push(preset.name);
    }
  }
  if (change.level !== undefined) {
    // Without a fade of its own a level follows as fast as a finger on the slider: too sudden for a change nobody drags.
    commands.push({ type: 'groupLevel', group: group.id, value: change.level / 100, fade: fade ?? 2 });
    words.push(percent(change.level / 100));
  }
  return { commands, text: `${group.name}: ${words.join(' at ')}`, group: group.id };
}

// ---------- plans ----------

interface Plan { id: string; draft: Command[]; groups: string[]; steps: string[]; made: number }
const plans = new Map<string, Plan>();

function planById(id: string): Plan {
  const plan = plans.get(id);
  if (!plan || Date.now() - plan.made > PLAN_MINUTES * 60_000) {
    plans.delete(id);
    throw new ToolError(`There is no plan ${id} (plans last ${PLAN_MINUTES} minutes). Make a new one with prepare_look.`);
  }
  return plan;
}

// ---------- results ----------

/** What was done, with anything the person should know about where the lights are now. */
async function done(what: string, before?: LiveState): Promise<string> {
  const lines = [`Done: ${what}.`];
  const state = await getState();
  if (state.output === 'off') lines.push('Note: Send DMX is off, so nothing reaches the real lights now. The stage shows this as soon as it is switched on.');
  if (state.output === 'lost') lines.push(`Note: the lights may not have changed. ${state.outputProblem ?? 'The DMX node does not answer.'}`);
  if (before?.follow?.on && state.follow && !state.follow.on) lines.push('Note: this paused Auto-follow. Switching it on again is the person\'s choice, on the Live page.');
  return lines.join('\n');
}

// ---------- tools ----------

interface Tool {
  name: string;
  description: string;
  /** read: changes nothing. plan: changes no lights. stage: changes the lights now. */
  kind: 'read' | 'plan' | 'stage';
  input: z.ZodType;
  run(args: any): Promise<string | object>;
}
const none = z.object({}).strict();
const NOW = 'Changes the real lights now: only when the person asked for the stage to change now.';
const fade = z.number().min(1).max(60).optional().describe('seconds; leave out for the usual fade');

export const TOOLS: Tool[] = [
  {
    name: 'get_state',
    kind: 'read',
    description: 'Read first, before any change. What is on stage now: the song or look, its section, what Next would start, each light group\'s colour and level, Master, tempo, Auto-follow, and whether Light Runner is sending to the real lights (sending: ok, off, or lost with the problem).',
    input: none,
    run: async () => {
      const [state, layout, short] = await Promise.all([getState(), getLayout(), http<{ nextName: string }>('GET', '/api/companion')]);
      return {
        sending: state.output,
        problem: state.outputProblem,
        onStage: lookName(layout, state.look),
        changedByHand: state.lookChanged,
        section: state.section ?? null,
        next: short.nextName || null,
        groups: Object.fromEntries(lightGroups(layout).map((g) => {
          const s = state.groups[g.id];
          return [g.name, { runs: runs(g, s), level: s ? percent(s.level) : null, ...(s?.manual ? { heldByHand: true } : {}), ...(s?.pinned ? { pinned: true } : {}) }];
        })),
        master: percent(state.master),
        tempo: state.tempo,
        autoFollow: state.follow ? state.follow.on : null,
        timeline: state.timeline?.name ?? null,
        canUndo: state.canUndo,
      };
    },
  },
  {
    name: 'get_lights',
    kind: 'read',
    description: 'What there is to work with: the light groups with their own colours and effects (name, id, hex; an effect has hex null), the running order and the quick looks with what each sets.',
    input: none,
    run: async () => {
      const layout = await getLayout();
      return {
        show: layout.show,
        groups: lightGroups(layout).map((g) => ({ id: g.id, name: g.name, colours: g.presets.map((p) => ({ id: p.id, name: p.name, hex: p.light?.hex ?? null, level: percent(p.level) })) })),
        runningOrder: layout.runningOrder.map((l) => lookSummary(layout, l)),
        quickLooks: layout.quickLooks.map((l) => lookSummary(layout, l)),
      };
    },
  },
  {
    name: 'get_songs',
    kind: 'read',
    description: 'What is known about the songs of the loaded service: sections (and which have a look of their own), key, tempo, time signature, artist and the worship leader\'s notes. Empty when no service is loaded.',
    input: none,
    run: async () => {
      const layout = await getLayout();
      const songs = layout.runningOrder.filter((l) => layout.songs[l.id]).map((l) => ({ id: l.id, name: l.name, ...layout.songs[l.id] }));
      return songs.length ? songs : 'No service is loaded. The person can load one on the Live page (Load service).';
    },
  },
  {
    name: 'prepare_look',
    kind: 'plan',
    description: 'Plan a look WITHOUT touching the lights. Starts from what is on stage now, or from a song or quick look (start_from), and changes the groups given. Tried on a draft first, so a mistake shows now. Returns the plan in words and a plan_id. Show it to the person, then go_live after a yes, or save_look to keep it. For moody or soft, think 25-40 percent with the front lower than the background; give groups different levels.',
    input: z.object({ start_from: z.string().optional().describe('song or quick look, name or id'), changes: z.array(GroupChange).max(64).default([]), tempo: z.number().min(40).max(240).optional() }).strict(),
    run: async (a) => {
      const layout = await getLayout();
      const draft: Command[] = [];
      const steps: string[] = [];
      const groups = new Set<string>();
      if (a.start_from !== undefined) {
        const song = [...layout.runningOrder, ...layout.quickLooks];
        const look = find(song, a.start_from, 'song or quick look');
        const cmd: StageCommand = look.id === layout.basicLights ? { type: 'safe' }
          : layout.runningOrder.includes(look) ? { type: 'look', id: look.id } : { type: 'quickLook', id: look.id };
        draft.push({ type: 'draft', cmd });
        steps.push(`Start from ${look.name}`);
        layout.groups.forEach((g, i) => { if (g.kind === 'light' && look.entries[i]) groups.add(g.id); });
      }
      for (const change of a.changes as GroupChange[]) {
        const c = groupCommands(layout, change);
        draft.push(...c.commands.map((cmd): Command => ({ type: 'draft', cmd })));
        steps.push(c.text);
        groups.add(c.group);
      }
      if (a.tempo !== undefined) {
        draft.push({ type: 'draft', cmd: { type: 'tempo', bpm: a.tempo } });
        steps.push(`Tempo ${a.tempo}`);
      }
      if (!steps.length) throw new ToolError('Nothing to plan: give start_from, changes or a tempo.');
      await send([{ type: 'blindStart' }, ...draft, { type: 'blindEnd' }]);
      for (const [id, p] of plans) if (Date.now() - p.made > PLAN_MINUTES * 60_000) plans.delete(id);
      const plan: Plan = { id: randomBytes(4).toString('hex'), draft, groups: [...groups], steps, made: Date.now() };
      plans.set(plan.id, plan);
      return [
        `Plan ${plan.id} (the lights have not changed):`,
        ...steps.map((s, i) => `${i + 1}. ${s}`),
        a.start_from === undefined ? 'Groups not named stay as they are on stage.' : '',
        `Show this to the person. After a clear yes: go_live with plan_id "${plan.id}" and confirm: true. To keep it without touching the lights: save_look. The plan lasts ${PLAN_MINUTES} minutes.`,
      ].filter(Boolean).join('\n');
    },
  },
  {
    name: 'go_live',
    kind: 'stage',
    description: 'Fade a plan from prepare_look onto the real stage, in one smooth change (one Undo step). Only after the person clearly said yes to that plan: set confirm to true.',
    input: z.object({ plan_id: z.string(), confirm: z.boolean().describe('true only after the person said yes to this plan') }).strict(),
    run: async (a) => {
      if (!a.confirm) throw new ToolError('Not sent: show the person the plan, and call again with confirm: true only after a clear yes.');
      const plan = planById(a.plan_id);
      const before = await getState();
      await send([{ type: 'blindStart' }, ...plan.draft, { type: 'blindGo' }]);
      return done(`the plan is on stage (${plan.steps.join('; ')})`, before);
    },
  },
  {
    name: 'save_look',
    kind: 'plan',
    description: 'Keep a plan from prepare_look in the show. The lights do not change. as "song": a new row in the running order (after the row given, else at the end). as "quick_look": sets only the groups in the plan, on top of anything. as "replace_song": overwrites the song called name; needs confirm: true after the person said yes to replacing it.',
    input: z.object({
      plan_id: z.string(),
      as: z.enum(['song', 'quick_look', 'replace_song']),
      name: z.string().trim().min(1).max(40),
      after: z.string().optional().describe('for "song": the row it goes after, name or id'),
      confirm: z.boolean().optional(),
    }).strict(),
    run: async (a) => {
      const plan = planById(a.plan_id);
      const layout = await getLayout();
      const store = (cmd: Command) => send([{ type: 'blindStart' }, ...plan.draft, cmd, { type: 'blindEnd' }]);
      if (a.as === 'replace_song') {
        const row = find(layout.runningOrder, a.name, 'song');
        if (row.id === layout.basicLights) throw new ToolError('Basic lights is the safe look volunteers fall back on. It can only be changed on Light Runner\'s own pages.');
        if (a.confirm !== true) throw new ToolError(`Not saved: this replaces the look of "${row.name}". Ask the person, and call again with confirm: true after a clear yes.`);
        await store({ type: 'saveItem', id: row.id });
        return `Saved over "${row.name}" (${row.id}). The lights did not change.`;
      }
      if (a.as === 'quick_look') {
        if (!plan.groups.length) throw new ToolError('This plan sets no groups, so there is nothing for a quick look.');
        await store({ type: 'saveQuickLook', name: a.name, tab: 'plain', groups: plan.groups });
        return `Saved as the quick look "${a.name}". The lights did not change.`;
      }
      const after = a.after !== undefined ? find(layout.runningOrder, a.after, 'row in the running order') : layout.runningOrder.at(-1);
      if (!after) throw new ToolError('The running order is empty.');
      await store({ type: 'addSong', after: after.id });
      // The server names it "Song N" and doesn't say its id: it is the row that wasn't there before, after that one.
      const rows = (await getLayout()).runningOrder;
      const added = rows[rows.findIndex((l) => l.id === after.id) + 1];
      if (!added || layout.runningOrder.some((l) => l.id === added.id)) throw new ToolError('The song was saved, but it could not be found to name it. Look for the newest "Song" with get_lights.');
      await send([{ type: 'renameItem', id: added.id, name: a.name }]);
      return `Saved as the song "${a.name}" (${added.id}) after ${after.name}. The lights did not change.`;
    },
  },
  {
    name: 'start_song',
    kind: 'stage',
    description: `Start a row of the running order, by name or id. ${NOW}`,
    input: z.object({ song: z.string(), fade }).strict(),
    run: async (a) => {
      const layout = await getLayout();
      const row = find(layout.runningOrder, a.song, 'song in the running order');
      const before = await getState();
      await send([row.id === layout.basicLights ? { type: 'safe' } : { type: 'look', id: row.id, ...(a.fade !== undefined ? { fade: a.fade } : {}) }]);
      return done(`${row.name} started`, before);
    },
  },
  {
    name: 'start_section',
    kind: 'stage',
    description: `Start a section (verse, chorus, bridge...) of a song from get_songs. ${NOW}`,
    input: z.object({ song: z.string(), section: z.string().describe('its kind or name from get_songs, like chorus') }).strict(),
    run: async (a) => {
      const layout = await getLayout();
      const row = find(layout.runningOrder, a.song, 'song in the running order');
      const sections = (layout.songs[row.id]?.sections ?? []).map((s) => ({ ...s, id: s.kind }));
      const section = find(sections, a.section, `section of ${row.name}`);
      const before = await getState();
      await send([{ type: 'section', song: row.id, kind: section.kind } as Command]);
      return done(`${section.name} of ${row.name} started`, before);
    },
  },
  {
    name: 'next',
    kind: 'stage',
    description: `Start the next row of the running order (get_state says which). ${NOW}`,
    input: none,
    run: async () => {
      const before = await getState();
      await http('POST', '/api/next');
      await settle();
      const [layout, state] = await Promise.all([getLayout(), getState()]);
      return done(`${lookName(layout, state.look) ?? 'the next row'} started`, before);
    },
  },
  {
    name: 'quick_look',
    kind: 'stage',
    description: `Put a quick look on top of what is on stage: it changes only its own groups. ${NOW}`,
    input: z.object({ look: z.string(), fade }).strict(),
    run: async (a) => {
      const look = find((await getLayout()).quickLooks, a.look, 'quick look');
      await send([{ type: 'quickLook', id: look.id, ...(a.fade !== undefined ? { fade: a.fade } : {}) }]);
      return done(`quick look ${look.name}`);
    },
  },
  {
    name: 'basic_lights',
    kind: 'stage',
    description: `Fade to Basic lights, the safe warm look. Also the way back from Blackout. ${NOW}`,
    input: none,
    run: async () => {
      const before = await getState();
      await send([{ type: 'safe' }]);
      return done('Basic lights', before);
    },
  },
  {
    name: 'set_group',
    kind: 'stage',
    description: `Change one light group's colour and/or level. For "a bit brighter" or "a bit lower", read its level first and move 10 to 15 percent. For several groups at once, use prepare_look. ${NOW}`,
    input: GroupChange.extend({ fade }).strict(),
    run: async ({ fade: seconds, ...change }) => {
      const c = groupCommands(await getLayout(), change, seconds);
      await send(c.commands);
      return done(c.text);
    },
  },
  {
    name: 'set_master',
    kind: 'stage',
    description: `Set Master, which dims everything together. ${NOW}`,
    input: z.object({ level }).strict(),
    run: async (a) => {
      await send([{ type: 'master', value: a.level / 100 }]);
      return done(`Master ${percent(a.level / 100)}`);
    },
  },
  {
    name: 'back_to_saved',
    kind: 'stage',
    description: `Put the song on stage back as it was saved, dropping changes made by hand. ${NOW}`,
    input: none,
    run: async () => {
      await send([{ type: 'backToLook' }]);
      return done('back to the saved song');
    },
  },
  {
    name: 'undo',
    kind: 'stage',
    description: `Take back the last change, whoever made it (a volunteer's tap too): read get_state first if others are using the iPads. ${NOW}`,
    input: none,
    run: async () => {
      await send([{ type: 'undo' }]);
      return done('the last change is taken back');
    },
  },
  {
    name: 'blackout',
    kind: 'stage',
    description: 'Make the whole stage dark. People may be moving on it, so only when the person clearly asked for a blackout now: set confirm to true. basic_lights, a song or next brings the lights back.',
    input: z.object({ confirm: z.boolean().describe('true only after the person clearly asked for a blackout now') }).strict(),
    run: async (a) => {
      if (!a.confirm) throw new ToolError('Not done: ask the person whether the whole stage should go dark now, and call again with confirm: true after a clear yes.');
      const before = await getState();
      await send([{ type: 'blackout' }]);
      return done('Blackout', before);
    },
  },
];

// ---------- JSON-RPC over stdio ----------

const SUPPORTED = ['2025-06-18', '2025-03-26', '2024-11-05'];
const INSTRUCTIONS = `Tools for the church's lights, through the running Light Runner. The lights are real and people may be in the room.
Read get_state before any change. When the person describes a look, plan it with prepare_look, show the plan, and go_live only after a yes. Use the tools that change the stage at once only when they asked for that change now.
Use group, song and colour names as the person knows them, not ids. Song and colour names may be Latvian: keep them as they are.
Send DMX, outputs, the PIN, patching, deleting and Auto-follow are not here on purpose: they are the person's, on Light Runner's own pages. If something is refused, say why and don't look for a way around it.`;

export function toolList() {
  return TOOLS.map((t) => {
    const schema = z.toJSONSchema(t.input, { io: 'input' }) as Record<string, unknown>;
    delete schema.$schema;
    return { name: t.name, description: t.description, inputSchema: schema, annotations: { readOnlyHint: t.kind === 'read', destructiveHint: t.kind === 'stage', openWorldHint: false } };
  });
}

export async function handle(msg: any): Promise<object | undefined> {
  if (msg?.id === undefined) return undefined; // notifications (initialized, cancelled): nothing to answer
  const reply = (result: unknown) => ({ jsonrpc: '2.0', id: msg.id, result });
  const fail = (code: number, message: string) => ({ jsonrpc: '2.0', id: msg.id, error: { code, message } });
  const problem = (text: string) => reply({ content: [{ type: 'text', text }], isError: true });
  switch (msg.method) {
    case 'initialize': {
      const asked = msg.params?.protocolVersion;
      return reply({
        protocolVersion: SUPPORTED.includes(asked) ? asked : SUPPORTED[0],
        capabilities: { tools: {} },
        serverInfo: { name: 'light-runner', version: VERSION },
        instructions: INSTRUCTIONS,
      });
    }
    case 'ping':
      return reply({});
    case 'tools/list':
      return reply({ tools: toolList() });
    case 'tools/call': {
      const tool = TOOLS.find((t) => t.name === msg.params?.name);
      if (!tool) return fail(-32602, `Unknown tool: ${msg.params?.name}`);
      const args = tool.input.safeParse(msg.params?.arguments ?? {});
      if (!args.success) return problem(`Invalid arguments: ${args.error.issues.map((i) => `${i.path.join('.') || 'arguments'}: ${i.message}`).join('; ')}`);
      try {
        const out = await tool.run(args.data);
        return reply({ content: [{ type: 'text', text: typeof out === 'string' ? out : JSON.stringify(out, null, 1) }] });
      } catch (e) {
        return problem(e instanceof ToolError ? e.message : `Error: ${(e as Error).message}`);
      }
    }
    default:
      return fail(-32601, `Method not found: ${msg.method}`);
  }
}

if (import.meta.main) {
  const write = (o: object) => process.stdout.write(JSON.stringify(o) + '\n');
  // One at a time, in the order asked: two changes sent together must not cross on their way to the stage.
  let turn = Promise.resolve();
  const lines = createInterface({ input: process.stdin });
  lines.on('line', (line) => {
    if (!line.trim()) return;
    let msg: unknown;
    try {
      msg = JSON.parse(line);
    } catch {
      write({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } });
      return;
    }
    turn = turn.then(async () => {
      const out = await handle(msg);
      if (out) write(out);
    });
  });
  lines.on('close', () => void turn.then(() => process.exit(0)));
}
