// The new operator page (25 Nov 2026 design; docs/user-stories.md and the 25 Nov entries in docs/DECISIONS.md).
// Built so far: the layout (the stage as the audience sees it, your changes, who the pads work on, the pads, the colour
// square, the song's steps with Next and Blackout), Prepare, the faders with Master and single lights, the song list
// with Edit list and Load service, saving (to the step, a song's part, or a new look), a running effect's speed, Pin,
// Freeze and Stop, favourite effects, each song's colour square, the problem pill and a running timeline.
// The server is the single source of truth: every tap becomes a Command and the page only shows the state it gets back.
//
// Prepare works on this tablet's own draft of the stage (the server's blindStart, draft, blindGo and blindEnd): a short
// hold of Prepare peeks, about 1 s keeps it on, and a tap turns it off. While it is on, the pads, the colour square,
// your changes and the steps go to the draft; Next, Flash, Blackout, Fade and Tempo always go to the real stage.
// Save keeps the draft in the step being prepared; Go fades the draft onto the stage; Back to live drops it.

import { drawStagePicture } from '/shared/stagedraw.js';
import { frontPlacement, hangsOf } from '/shared/stageview.js';
import { setupPageTabs } from '/shared/pagetabs.js';
import { setupFullscreen } from '/shared/fullscreen.js';

const $ = (id) => document.getElementById(id);
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

let layout = null;
let state = null;
let visual = null;
let socket = null;
let connected = false;
let ref = 0;
/** Who the pads and the colour square work on: 'all' or a group id. Kept per page (each tablet picks its own). */
let who = 'all';
/** Where the colour square was last tapped, for its dot: { u, v, colour }. */
let puck = null;
// What the pads and the square start lasts until it is changed or the next cue; the effect bar's Pin keeps an effect
// through Next. (The engine can also end a change after some beats, `lasts`; the page doesn't offer it now: next to the
// pads a beats control reads as the effect's speed.)
/** The `lasts` a command carries for the choice (see Lasts in protocol.ts); nothing for Stay. */
const lastsNow = () => ({});

/**
 * Prepare. `state` and `visual` are the draft's (null until the server sends them). `session` counts the times it went on
 * or off, so a hold that started in one never lands in the other. `startRef` and `goRef` match the server's answers
 * to the start and Go.
 */
const prep = { on: false, locked: false, session: 0, state: null, visual: null, startRef: null, starting: false, goRef: null };
/** The server's answer to a draft command when it has no draft for this tablet. */
const PREPARE_OFF = 'Prepare is off.';
/** The stage the page works on: the draft while Prepare is on, else the live stage. */
const shown = () => (prep.on ? prep.state ?? state : state);

setupPageTabs($('pageTabs'));
setupFullscreen($('fsBtn'));

// ---- Connection: reconnect every 2 s ----

function connect() {
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const ws = new WebSocket(`${proto}://${location.host}/ws`);
  ws.binaryType = 'arraybuffer';
  socket = ws;
  ws.onopen = () => setConnected(true);
  ws.onclose = () => {
    setConnected(false);
    setTimeout(connect, 2000);
  };
  ws.onerror = () => ws.close();
  ws.onmessage = (ev) => {
    if (ev.data instanceof ArrayBuffer) {
      visual = new Uint8Array(ev.data);
      if (!prep.on) drawStage();
      return;
    }
    const msg = JSON.parse(ev.data);
    if (msg.type === 'layout') {
      layout = msg.layout;
      if (who !== 'all' && !lightGroups().some((g) => g.id === who)) who = 'all';
      render();
      drawStage();
    } else if (msg.type === 'state') {
      state = msg.state;
      render();
    } else if (msg.type === 'draftState') {
      // Only while Prepare is on here (one may still be on its way after it went off).
      if (!prep.on) return;
      prep.state = msg.state;
      render();
    } else if (msg.type === 'draftVisual') {
      if (!prep.on) return;
      prep.visual = Uint8Array.from(atob(msg.data), (c) => c.charCodeAt(0));
      drawStage();
    } else if (msg.type === 'draftEnded') {
      // The server met a problem in this tablet's draft and dropped it; the lights were not changed.
      if (!prep.on || prep.starting) return;
      setPrepare(false, false);
      toast(msg.reason);
    } else if (msg.type === 'result') {
      result(msg);
    }
  };
}

function setConnected(on) {
  connected = on;
  $('banner').hidden = on;
  // The server drops a tablet's draft when the connection goes.
  if (!on && prep.on) setPrepare(false, false);
  if (!on) {
    // Answers that can no longer come: let the buttons be tapped again.
    waits.clear();
    loadSvc.ref = null;
    renderSongs();
  }
}

/** Sends a command; returns its ref (to match the server's answer), or null when not connected. */
function send(cmd) {
  if (!connected) {
    toast('Not connected. Lights keep running; try again in a moment.');
    return null;
  }
  socket.send(JSON.stringify({ type: 'command', ref: ++ref, cmd }));
  return ref;
}

/** Sends a stage command to the stage the page works on: this tablet's draft while Prepare is on. */
const sendStage = (cmd) => send(prep.on ? { type: 'draft', cmd } : cmd);

/** The server's answer to a command. */
function result(msg) {
  if (prep.on && msg.ref !== null) {
    if (msg.ref === prep.startRef) {
      prep.starting = false;
      // No draft was made (too many tablets preparing, a problem): Prepare goes off again; the toast says why.
      if (msg.error) {
        setPrepare(false, false);
        toast(msg.error);
        return;
      }
    }
    // The server has no draft for this tablet (it ended it): Prepare is off here too.
    if (msg.error === PREPARE_OFF && !prep.starting && msg.ref > prep.startRef) {
      setPrepare(false, false);
      return;
    }
    if (msg.ref === prep.goRef) {
      prep.goRef = null;
      // On an error the draft stays, to try again.
      if (!msg.error) setPrepare(false, false);
    }
  }
  const w = msg.ref !== null ? waits.get(msg.ref) : undefined;
  if (w) {
    waits.delete(msg.ref);
    // true: the waiting part has shown the problem itself.
    if (w(msg) === true) return;
  }
  if (msg.error) toast(msg.error);
}

/** Answers waited for, by ref: what to do with the server's answer (return true when it shows the problem itself). */
const waits = new Map();
/** Waits for the answer to the command sent as `r` (nothing when it wasn't sent); returns `r`. */
function waitFor(r, fn) {
  if (r !== null) waits.set(r, fn);
  return r;
}

let toastTimer = 0;
function toast(text) {
  const t = $('toast');
  t.textContent = text;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 3000);
}

// ---- What the layout and state say ----

const lightGroups = () => (layout?.groups ?? []).filter((g) => g.kind !== 'smoke');
const groupIndex = (id) => (layout?.groups ?? []).findIndex((g) => g.id === id);
const groupById = (id) => (layout?.groups ?? []).find((g) => g.id === id);
const lookById = (id) => (layout?.looks ?? []).find((l) => l.id === id) ?? (layout?.runningOrder ?? []).find((l) => l.id === id) ?? null;
const isBasic = (item) => item.id === layout?.basicLights;
/** The groups the pads work on now. */
const targets = () => (who === 'all' ? lightGroups().map((g) => g.id) : [who]);
/** A group's name for its small button: "Front lights" is "Front" (the row is narrow); the whole name is its title. */
const shortName = (name) => name.replace(/\s+lights?$/i, '') || name;
const whoName = () => (who === 'all' ? 'all lights' : groupById(who)?.name ?? '');

/** A preset's name and colour, from the group's colours or its hidden ones (an Any colour, a live effect). */
function presetOf(groupId, presetId) {
  const g = groupById(groupId);
  if (!g || !presetId) return null;
  return g.presets.find((p) => p.id === presetId) ?? g.hidden.find((p) => p.id === presetId) ?? null;
}

/** The colour a group shows on stage `s`, for its dot. */
function groupColour(groupId, s = shown()) {
  const st = s?.groups?.[groupId];
  if (st?.hold) return st.hold.colour;
  if (st?.live) return st.live.display;
  return presetOf(groupId, st?.preset)?.swatch ?? '#3a3f4b';
}

/** Index in the running order of what stage `s` shows (Basic lights for Safe); after Blackout, the item before it. */
function stageIndex(s) {
  const order = layout?.runningOrder ?? [];
  if (!s) return -1;
  if (s.look === 'safe') return order.findIndex(isBasic);
  let k = order.findIndex((i) => i.id === s.look);
  if (k < 0 && s.lastLook) k = order.findIndex((i) => i.id === s.lastLook);
  // A section's own look belongs to its song.
  if (k < 0 && s.section) k = order.findIndex((i) => i.id === s.section.song);
  return k;
}

/** The song (running-order item) on stage `s`, its sections (when the planned service gives them) and which is on. */
function songOf(s) {
  const order = layout?.runningOrder ?? [];
  const k = stageIndex(s);
  const item = k >= 0 ? order[k] : null;
  const sections = item ? layout?.songs?.[item.id]?.sections ?? [] : [];
  const sec = s?.section && item && s.section.song === item.id ? sections.findIndex((x) => x.kind === s.section.kind) : -1;
  return { order, k, item, sections, sec };
}

/** A step's name: "Song 2", or "Chorus · Song 2" while a section is on. */
function stepName(s) {
  if (s?.look === 'blackout') return 'Blackout';
  const { item, sections, sec } = songOf(s);
  if (!item) return '—';
  return sec >= 0 ? `${sections[sec].name} · ${item.name}` : item.name;
}

/** What Next starts on the real stage: the song's next section, else the next running-order item (kept rows passed over). */
function nextStep() {
  const { order, k, item, sections, sec } = songOf(state);
  if (item && sections.length && sec < sections.length - 1) {
    const s = sections[sec + 1];
    return { name: s.name, look: lookById(s.look ?? item.id), cmd: { type: 'section', song: item.id, kind: s.kind } };
  }
  const skip = new Set(layout?.skip ?? []);
  const next = k < 0 ? order.find((i) => !isBasic(i) && !skip.has(i.id)) : order.slice(k + 1).find((i) => !skip.has(i.id));
  if (!next) return null;
  return { name: next.name, look: next, cmd: isBasic(next) ? { type: 'safe' } : { type: 'look', id: next.id } };
}

/** In plain words, a list of group changes ("Background to Violets, Key lights to Zils."). */
function sayChanges(names, none) {
  if (!names.length) return none;
  if (names.length > 3) return `${names.slice(0, 2).join(', ')} and ${names.length - 2} more change.`;
  return `${names.join(', ')}.`;
}

/** Which groups the look would change from what is on stage now. */
function whatChanges(look) {
  if (!look || !state) return '';
  if (isBasic(look)) return 'Every group to Basic lights.';
  const names = [];
  (layout.groups ?? []).forEach((g, i) => {
    const entry = look.entries?.[i];
    if (!entry || g.kind === 'smoke') return;
    if (state.groups?.[g.id]?.preset !== entry.preset) names.push(`${g.name} to ${entry.name}`);
  });
  return sayChanges(names, 'Same colours as now.');
}

/** Which groups Go would change: where the draft runs something else than the stage. */
function whatGoChanges() {
  if (!prep.state || !state) return '';
  if (prep.state.look === 'blackout') return 'Every group off.';
  const names = [];
  for (const g of lightGroups()) {
    const to = prep.state.groups?.[g.id];
    if (!to || to.preset === state.groups?.[g.id]?.preset) continue;
    const p = presetOf(g.id, to.preset);
    names.push(`${g.name} to ${changeName(to, p)}`);
  }
  return sayChanges(names, 'The same as the stage.');
}

/** The library effect a running effect is (the same movement, speed and colours), by name; null when none is. */
function libraryName(layer) {
  const key = effectKey(layer);
  return (layout?.effects ?? []).find((e) => effectKey(libraryLayer(e)) === key)?.name ?? null;
}

/** What a group runs, in a word or two: its colour's name, "own colour" for a colour from the square. */
function changeName(st, p) {
  if (st.effect) return p?.name && p.name !== 'Custom' ? p.name : libraryName(st.effect) ?? 'effect';
  if (st.live || !p || p.name === 'Custom') return 'own colour';
  return p.name;
}

// ---- Drawing ----

/** Sets innerHTML only when it changed, so state updates during a fade don't rebuild the buttons under a finger. */
function setHtml(el, html) {
  if (el.dataset.html !== html) {
    el.innerHTML = html;
    el.dataset.html = html;
  }
}

function render() {
  if (!layout || !state) return;
  renderTop();
  renderChanges();
  renderWho();
  renderPads();
  renderSquare();
  renderBottom();
  renderFaders();
  renderSongs();
  renderLookSheet();
  renderProblem();
  renderTimeline();
}

function renderTop() {
  $('nowLabel').textContent = prep.on ? "Preparing · the lights don't change" : 'On stage';
  $('nowName').textContent = prep.on ? `${stepName(shown())}  ·  on stage: ${stepName(state)}` : stepName(state);
  $('fadeValue').textContent = state.fadeTime === null ? 'Auto' : state.fadeTime === 0 ? 'Instant' : `${state.fadeTime} s`;
  $('tempoValue').textContent = String(Math.round(state.tempo));
  if (menuOpen?.menu === $('tempoMenu') && document.activeElement !== $('tempoField')) $('tempoField').value = String(Math.round(state.tempo));
  if (menuOpen?.menu === $('fadeMenu')) renderFadeMenu();
  $('masterValue').textContent = `${Math.round(state.master * 100)} %`;
  $('liveBtn').classList.toggle('on', !prep.on);
  $('liveBtn').setAttribute('aria-pressed', String(!prep.on));
  $('prepBtn').setAttribute('aria-pressed', String(prep.on));
  $('prepBtn').classList.toggle('locked', prep.locked);
}

/** How long a group's change lasts, in a word: "pinned", "6 beats left", "frozen" (or nothing for until Next). */
function lastingTag(st) {
  const words = [];
  if (st.pinned) words.push('pinned');
  if (st.beatsLeft !== null && st.beatsLeft !== undefined) {
    const n = Math.max(1, Math.ceil(st.beatsLeft));
    words.push(`${n} beat${n === 1 ? '' : 's'} left`);
  }
  if (st.frozen) words.push('frozen');
  return words.join(' · ');
}

function renderChanges() {
  const s = shown();
  const look = lookById(s.look);
  const chips = [];
  for (const g of lightGroups()) {
    const st = s.groups?.[g.id];
    if (!st?.changed) continue;
    const back = look?.entries?.[groupIndex(g.id)]?.preset ?? null;
    const tag = lastingTag(st);
    const what = g.whiteOnly && (st.live || presetOf(g.id, st.preset)?.name === 'Custom') ? 'own white' : changeName(st, presetOf(g.id, st.preset));
    chips.push(`<span class="chip${st.pinned ? ' pinned' : ''}"><i style="background:${esc(groupColour(g.id, s))}"></i>${esc(shortName(g.name))} · ${esc(what)}` +
      (tag ? ` <span class="tag">· ${esc(tag)}</span>` : '') +
      (back ? `<button type="button" data-back="${esc(g.id)}" data-preset="${esc(back)}" aria-label="Back to the saved colour for ${esc(g.name)}">×</button>` : '') + '</span>');
  }
  // Single lights held (always the real stage's): how many, and Let go of all.
  const heldLights = new Set((state.held ?? []).map((h) => h.fixture));
  if (heldLights.size && !prep.on) {
    chips.push(`<span class="chip held"><i></i>${esc(plural(heldLights.size, 'single light'))} held` +
      '<button type="button" data-letgo="1" aria-label="Let go of every single light">×</button></span>');
  }
  // Flash is always the real stage's.
  for (const id of state.flashing ?? []) {
    const g = groupById(id);
    if (g) chips.push(`<span class="chip flash">${esc(g.name)} · Flash</span>`);
  }
  setHtml($('changes'), chips.join(''));
  $('noChanges').hidden = chips.length > 0;
  $('noChanges').textContent = prep.on ? 'None. The step is as it was saved.' : 'None. The stage is as the cue was saved.';
  // Save: with a step to save to, when the stage was changed (in Prepare, always: the draft goes to the step).
  const ready = !prep.on || !!prep.state;
  const item = ready && s.look !== 'blackout' ? songOf(s).item : null;
  const part = item ? partOn(s, item) : null;
  const changed = part ? part.changed : !!s.lookChanged;
  $('saveBtn').hidden = !item || (!prep.on && !changed);
  $('saveSong').hidden = !item || !part?.changed;
  for (const id of ['saveBtn', 'saveSong']) $(id).classList.toggle('live', !prep.on);
  if (item) $('saveText').textContent = `Save to ${stepName(s)}`;
  $('backAll').hidden = !item || !changed;
}

/** The part of song `item` on stage `s` (with `changed`), or null. */
const partOn = (s, item) => (s?.section && s.section.song === item.id ? s.section : null);
$('changes').addEventListener('click', (ev) => {
  const b = ev.target.closest('button[data-back]');
  if (b) sendStage({ type: 'groupPreset', group: b.dataset.back, preset: b.dataset.preset });
  if (ev.target.closest('button[data-letgo]')) send({ type: 'releaseAll' });
});

function renderWho() {
  const lights = lightsMode();
  const chip = lights
    ? `<button type="button" class="btn on lights-chip" data-who="lights" role="radio" aria-checked="true" title="Tap to clear the picked lights"><span class="dot held-dot"></span><span>${esc(plural(pickCount(), 'light'))}</span><b aria-hidden="true">×</b></button>`
    : '';
  const all = `<button type="button" class="btn${!lights && who === 'all' ? ' on' : ''}" data-who="all" role="radio" aria-checked="${!lights && who === 'all'}"><span class="dot" style="background:#b8bcc6"></span><span>All</span></button>`;
  const rest = lightGroups().map((g) =>
    `<button type="button" class="btn${!lights && who === g.id ? ' on' : ''}" data-who="${esc(g.id)}" role="radio" aria-checked="${!lights && who === g.id}" title="${esc(g.name)}"><span class="dot" style="background:${esc(groupColour(g.id))}"></span><span>${esc(shortName(g.name))}</span></button>`);
  setHtml($('who'), chip + all + rest.join(''));
}
$('who').addEventListener('click', (ev) => {
  const b = ev.target.closest('button[data-who]');
  if (!b) return;
  clearPicks();
  if (b.dataset.who !== 'lights') who = b.dataset.who;
  puck = null;
  render();
});

/** Picks a light, or unpicks it (and its segments). */
function togglePick(id) {
  if (picked.has(id)) picked.delete(id);
  else picked.add(id);
  if (segs.fixture === id) { segs.fixture = null; segs.picked.clear(); }
  puck = null;
  render();
  drawStage();
}

/** A look pad's colours, as a soft gradient of the colours it gives (back to front). */
function lookFill(look) {
  const cols = [...new Set((look.colours ?? []).filter(Boolean))].slice(0, 3);
  if (!cols.length) return 'background:transparent';
  if (cols.length === 1) cols.push(cols[0]);
  return `background:linear-gradient(135deg,${cols.join(',')})`;
}

/** Showing every effect (More) instead of the favourites. */
let padsAll = false;

/** The groups a library effect runs on: the picked ones that have colour (white-only groups can't run one). */
const effectTargets = () => targets().filter((g) => !groupById(g)?.whiteOnly);

/** A library effect as it runs now: in the song's square's colours when it is set to, else its own. */
function libraryLayer(e) {
  const square = squareSong()?.square ?? layout?.square ?? null;
  if (!e.songColours || !square) return e.layer;
  const seen = new Set();
  const colours = square.map((c) => c.colour).filter((c) => !seen.has(c.hex.toLowerCase()) && seen.add(c.hex.toLowerCase()));
  return { ...e.layer, colours };
}

/** What makes two effects the same on the pads: the movement, its direction and colours (not the speed: Speed changes it). */
const effectKey = (l) => JSON.stringify([l.effect, l.direction ?? 'ltr', (l.colours ?? []).map((c) => (c.hex ?? '').toLowerCase())]);

/** Runs a library effect on the picked groups that have colour, lasting as the Stay / Pin / beats switch says. */
function runLibraryEffect(id) {
  const e = (layout.effects ?? []).find((x) => x.id === id);
  if (!e) return;
  const layer = libraryLayer(e);
  for (const g of effectTargets()) sendStage({ type: 'groupEffect', group: g, effect: layer, ...lastsNow() });
}

function renderPads() {
  const s = shown();
  $('padsFor').textContent = `for ${lightsMode() ? squareWho() : whoName()}`;
  if (lightsMode()) return renderLightPads();
  renderSpeed(s);
  renderFxBar(s);
  const pads = [];
  // Looks: the quick looks; with a group picked, only those that set it, for that group alone.
  for (const q of layout.quickLooks ?? []) {
    const sets = who === 'all' ? q.groups : q.groups.filter((g) => g === who);
    const on = sets.length > 0 && sets.every((g) => s.groups?.[g]?.preset === q.entries?.[groupIndex(g)]?.preset);
    pads.push(`<button type="button" class="pad${on ? ' active' : ''}" data-look="${esc(q.id)}"${sets.length ? '' : ' aria-disabled="true" style="opacity:.35"'}>` +
      `<span class="fill" style="${esc(lookFill(q))}"></span><i>Look</i><b>${esc(q.name)}</b></button>`);
  }
  // Effects from the library (the Effects page): the favourites; More shows the rest and the group's own effects.
  const lib = layout.effects ?? [];
  const fxGroups = effectTargets();
  for (const e of lib) {
    if (!e.favourite && !padsAll) continue;
    const layer = libraryLayer(e);
    const key = effectKey(layer);
    const on = fxGroups.length > 0 && fxGroups.every((g) => s.groups?.[g]?.effect && effectKey(s.groups[g].effect) === key);
    const stripe = `linear-gradient(90deg,${layer.colours.map((c) => c.hex).join(',')}${layer.colours.length < 2 ? ',' + layer.colours[0].hex : ''})`;
    pads.push(`<button type="button" class="pad effect${on ? ' active' : ''}" data-lib="${esc(e.id)}"${fxGroups.length ? '' : ' disabled style="opacity:.35"'}>` +
      `<span class="fill"></span><span class="stripe" style="background:${esc(stripe)}"></span><i>${on ? 'Effect · on' : e.favourite ? 'Effect ★' : 'Effect'}</i><b>${esc(e.name)}</b></button>`);
  }
  const own = who === 'all' ? [] : (groupById(who)?.presets ?? []).filter((p) => p.effect);
  if (padsAll) {
    for (const p of own) {
      const on = s.groups?.[who]?.preset === p.id;
      pads.push(`<button type="button" class="pad effect${on ? ' active' : ''}" data-preset="${esc(p.id)}"><span class="fill"></span><i>${on ? 'Effect · on' : 'Group'}</i><b>${esc(p.name)}</b></button>`);
    }
  }
  const more = lib.some((e) => !e.favourite) || own.length > 0;
  if (padsAll) pads.push('<button type="button" class="pad more" data-more="0"><i>Back to</i><b>Favourites</b></button>');
  else if (more) pads.push(`<button type="button" class="pad more" data-more="1"><i>${lib.filter((e) => !e.favourite).length + own.length} more</i><b>More…</b></button>`);
  $('pads').classList.toggle('all', padsAll);
  // A new look on the pads from the stage as it is (the draft in Prepare).
  pads.push(`<button type="button" class="pad more" data-newlook="1"><i>New</i><b>＋ Look</b></button>`);
  // Hold: Flash, full white while held, always on the real stage.
  const down = targets().length > 0 && targets().every((g) => state.flashing?.includes(g));
  pads.push(`<button type="button" class="pad hold${down ? ' down' : ''}" data-flash="1"><span class="fill" style="background:#ffffff"></span><i>Hold · live</i><b>Flash</b></button>`);
  setHtml($('pads'), pads.join(''));
}
/** The level the picked lights are at now: the first one's hold, else its group's level. */
function pickedLevel() {
  const t = pickTargets()[0];
  if (!t) return 0;
  const h = (state?.held ?? []).find((x) => x.fixture === t.fixture && x.segment === (t.segment ?? null))
    ?? (state?.held ?? []).find((x) => x.fixture === t.fixture && x.segment === null);
  if (h) return h.level;
  const g = groupOfFixture(t.fixture);
  return g ? shown().groups?.[g.id]?.level ?? 0 : 0;
}
/** The level being dragged on the picked lights' level strip, or null. */
let lightLevelDrag = null;

/** The pads while single lights are picked: a level strip, their groups' colours (a tap holds them at it), Full, Off and Let go. */
function renderLightPads() {
  const groups = [...new Set([...picked, segs.fixture].filter(Boolean).map((id) => groupOfFixture(id)?.id).filter(Boolean))];
  const seen = new Set();
  const level = lightLevelDrag ?? pickedLevel();
  const pads = [`<div class="pad level-strip" data-llevel="1" role="slider" aria-label="Level of the picked lights" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(level * 100)}">` +
    `<span class="l-fill" style="width:${(level * 100).toFixed(1)}%"></span><i>Level · drag sideways</i><b>${pct(level)}</b></div>`];
  for (const gid of groups) {
    for (const p of groupById(gid)?.presets ?? []) {
      if (p.effect || !p.colour || seen.has(p.colour)) continue;
      seen.add(p.colour);
      pads.push(`<button type="button" class="pad" data-lcolour="${esc(p.colour)}"><span class="fill" style="background:${esc(p.swatch ?? p.colour)}"></span><i>Colour</i><b>${esc(p.name)}</b></button>`);
    }
  }
  pads.push('<button type="button" class="pad more" data-lfull="1"><i>Level</i><b>Full</b></button>');
  pads.push('<button type="button" class="pad more" data-loff="1"><i>Level</i><b>Off</b></button>');
  const heldPicked = pickTargets().some((t) => (state?.held ?? []).some((h) => h.fixture === t.fixture && (t.segment === undefined || h.segment === t.segment)));
  pads.push(`<button type="button" class="pad more" data-lgo="1"${heldPicked ? '' : ' disabled style="opacity:.35"'}><i>Back to the group</i><b>Let go</b></button>`);
  $('pads').classList.remove('all');
  setHtml($('pads'), pads.join(''));
}

$('pads').addEventListener('click', (ev) => {
  const b = ev.target.closest('button');
  if (!b || b.disabled || b.getAttribute('aria-disabled') === 'true') return;
  if (b.dataset.lcolour) return send({ type: 'manual', targets: pickTargets(), colour: b.dataset.lcolour });
  if (b.dataset.loff) return send({ type: 'manual', targets: pickTargets(), intensity: 0 });
  if (b.dataset.lfull) return send({ type: 'manual', targets: pickTargets(), intensity: 1 });
  if (b.dataset.lgo) return send({ type: 'release', targets: pickTargets(), releaseSegments: true });
  if (b.dataset.look) sendStage({ type: 'quickLook', id: b.dataset.look, ...(who === 'all' ? {} : { only: [who] }) });
  else if (b.dataset.preset) sendStage({ type: 'groupPreset', group: who, preset: b.dataset.preset, ...lastsNow() });
  else if (b.dataset.lib) runLibraryEffect(b.dataset.lib);
  else if (b.dataset.newlook) openLookSheet(true);
  else if (b.dataset.more) {
    padsAll = b.dataset.more === '1';
    render();
  }
});

// The picked lights' level strip: a sideways drag moves the level from where it is, so touching it never jumps the
// lights. Listens on the window, since the strip is redrawn as the level changes.
$('pads').addEventListener('pointerdown', (ev) => {
  const strip = ev.target.closest('[data-llevel]');
  if (!strip || !lightsMode()) return;
  ev.preventDefault();
  const targets = pickTargets();
  const startX = ev.clientX;
  const startV = pickedLevel();
  const width = strip.getBoundingClientRect().width || 1;
  let last = 0, pending = null, timer = 0;
  lightLevelDrag = startV;
  const flush = () => {
    timer = 0;
    if (pending === null) return;
    send({ type: 'manual', targets, intensity: pending });
    last = performance.now();
    pending = null;
  };
  const move = (e) => {
    if (e.pointerId !== ev.pointerId) return;
    const v = Math.max(0, Math.min(1, startV + (e.clientX - startX) / width));
    lightLevelDrag = v;
    renderPads();
    pending = Math.round(v * 1000) / 1000;
    // At most 20 sends a second; the engine smooths in between.
    const wait = 50 - (performance.now() - last);
    if (wait <= 0) flush();
    else if (!timer) timer = setTimeout(flush, wait);
  };
  const up = (e) => {
    if (e.pointerId !== ev.pointerId) return;
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', up);
    window.removeEventListener('pointercancel', up);
    clearTimeout(timer);
    flush();
    // Keep showing the dragged level until the state has had a moment to catch up.
    setTimeout(() => {
      lightLevelDrag = null;
      if (layout && state) renderPads();
    }, 300);
  };
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', up);
  window.addEventListener('pointercancel', up);
});

// ---- Speed: one round of the running effect every 1 to 16 beats, on every picked group that runs one ----

const SPEEDS = [1, 2, 4, 8, 16];

/** The effect group `g` runs on stage `s` (a live effect, or a preset that is one), or null. */
function effectOf(g, s) {
  const st = s?.groups?.[g];
  if (!st?.preset) return null;
  return st.effect ?? presetOf(g, st.preset)?.effect ?? null;
}

function renderSpeed(s) {
  const running = targets().map((g) => effectOf(g, s)).filter(Boolean);
  const beats = new Set(running.map((e) => (e.speed && 'beats' in e.speed ? e.speed.beats : null)));
  const now = beats.size === 1 ? [...beats][0] : null;
  const none = running.length === 0;
  setHtml($('padSpeed'), SPEEDS.map((n) =>
    `<button type="button" data-beats="${n}" class="${now === n ? 'on' : ''}"${none ? ' disabled' : ''} title="${none ? 'Start an effect first' : `One round every ${n} beat${n > 1 ? 's' : ''}`}">${n}</button>`).join(''));
}
$('padSpeed').addEventListener('click', (ev) => {
  const b = ev.target.closest('button[data-beats]');
  if (!b || b.disabled) return;
  const s = shown();
  for (const g of targets()) {
    const effect = effectOf(g, s);
    // A copy at the new speed, carrying on from where its pattern is, in the same colours; a pin stays.
    if (effect) sendStage({ type: 'groupEffect', group: g, effect: { ...effect, speed: { beats: Number(b.dataset.beats) } }, fade: 0.5, continues: true });
  }
});

// ---- The picked group's running effect: Pin, Freeze and Stop ----

/** The effect the picked group runs on stage `s`, with its name, or null. */
function runningEffect(s) {
  if (who === 'all') return null;
  const st = s?.groups?.[who];
  if (!st?.preset) return null;
  const p = presetOf(who, st.preset);
  const effect = st.effect ?? p?.effect ?? null;
  if (!effect) return null;
  return { st, effect, name: p?.name && p.name !== 'Custom' ? p.name : libraryName(effect) ?? 'Effect' };
}

function renderFxBar(s) {
  const fx = runningEffect(s);
  // The bar keeps its place with nothing running, so the pads never move when an effect starts or stops.
  $('fxBar').classList.toggle('idle', !fx);
  for (const id of ['fxPin', 'fxFreeze', 'fxStop']) $(id).disabled = !fx;
  if (!fx) {
    $('fxName').textContent = who === 'all' ? 'Effects' : `${shortName(groupById(who)?.name ?? '')} · no effect`;
    $('fxNote').textContent = who === 'all' ? 'pick one group' : 'start one from the pads';
    $('fxPin').setAttribute('aria-pressed', 'false');
    $('fxFreeze').setAttribute('aria-pressed', 'false');
    return;
  }
  $('fxName').textContent = `${shortName(groupById(who)?.name ?? '')} · ${fx.name}`;
  $('fxNote').textContent = lastingTag(fx.st) || 'until Next';
  $('fxPin').setAttribute('aria-pressed', String(fx.st.pinned));
  $('fxFreeze').setAttribute('aria-pressed', String(fx.st.frozen));
}
$('fxPin').addEventListener('click', () => {
  const fx = runningEffect(shown());
  if (fx) sendStage({ type: 'pin', group: who, on: !fx.st.pinned });
});
$('fxFreeze').addEventListener('click', () => {
  const fx = runningEffect(shown());
  if (fx) sendStage({ type: 'freeze', group: who, on: !fx.st.frozen });
});
// Stop: back to what the cue gives the group.
$('fxStop').addEventListener('click', () => {
  const s = shown();
  const back = lookById(s.look)?.entries?.[groupIndex(who)]?.preset;
  if (back) sendStage({ type: 'groupPreset', group: who, preset: back });
  else toast('The cue on stage gives this group nothing to go back to.');
});
// Flash: on while the finger is down, off when it lifts or slides off.
let flashing = null;
$('pads').addEventListener('pointerdown', (ev) => {
  const b = ev.target.closest('button[data-flash]');
  if (!b) return;
  ev.preventDefault();
  flashing = targets();
  send({ type: 'flash', groups: flashing, on: true });
});
const flashOff = () => {
  if (!flashing) return;
  send({ type: 'flash', groups: flashing, on: false });
  flashing = null;
};
for (const type of ['pointerup', 'pointercancel', 'pointerleave']) $('pads').addEventListener(type, flashOff);

// ---- The colour square ----
// Its corners are the song's own square, else the show's (for songs without their own), else the picked group's
// first four colours (with All, the first colour group's). ✎ changes the corners, for this song or every song.

// ---- Colour temperature: the warm-to-cool strip's numbers ----
// The engine turns a white into a colour temperature by its blue-to-red ratio (kelvinOf in packages/engine/src/output.ts,
// with this table). The strip runs evenly in kelvin over the group's own range, and each spot sends the white the
// engine reads as exactly that temperature.

const KELVIN_BY_RATIO = [[0.2, 2000], [0.34, 2700], [0.45, 3200], [0.64, 4000], [0.87, 5600], [1.0, 6500], [1.27, 10000]];
/** The range the strip covers for a group: its CCT channels' range, else 2700–6500 K. */
const kelvinRangeOf = (g) => g?.kelvin ?? { min: 2700, max: 6500 };

/** The blue-to-red ratio of a white at `k` kelvin. */
function ratioOf(k) {
  const T = KELVIN_BY_RATIO;
  if (k <= T[0][1]) return T[0][0];
  for (let i = 1; i < T.length; i++) {
    if (k <= T[i][1]) return T[i - 1][0] + ((k - T[i - 1][1]) / (T[i][1] - T[i - 1][1])) * (T[i][0] - T[i - 1][0]);
  }
  // Past the table: carry on along its last step.
  const [r0, k0] = T[T.length - 2], [r1, k1] = T[T.length - 1];
  return r1 + ((k - k1) / (k1 - k0)) * (r1 - r0);
}

/** A white of `k` kelvin as #rrggbb: red and blue in its ratio (the brighter one full), green between them. */
function whiteOfKelvin(k) {
  const ratio = ratioOf(k);
  const r = ratio <= 1 ? 255 : 255 / ratio;
  const b = ratio <= 1 ? 255 * ratio : 255;
  return hex([r, Math.sqrt(r * b) * 0.97 + 6, b].map((x) => Math.min(255, x)));
}

/** The colour temperature the engine reads from a colour (kelvinOf), in kelvin. */
function kelvinOfHex(h) {
  const [r, , b] = rgb(h).map((x) => x / 255);
  const T = KELVIN_BY_RATIO;
  if (r <= 0) return T[T.length - 1][1];
  const ratio = b / r;
  if (ratio <= T[0][0]) return T[0][1];
  for (let i = 1; i < T.length; i++) {
    if (ratio <= T[i][0]) return T[i - 1][1] + ((ratio - T[i - 1][0]) / (T[i][0] - T[i - 1][0])) * (T[i][1] - T[i - 1][1]);
  }
  return T[T.length - 1][1];
}

/** Kelvin rounded for reading: to 50 K. */
const roundK = (k) => Math.round(k / 50) * 50;

/** The picked white-only group's colour temperature now (on the stage the page works on), or null. */
function kelvinNow() {
  if (lightsMode()) {
    const c = pickedColour();
    return c ? kelvinOfHex(c) : null;
  }
  const st = shown()?.groups?.[who];
  if (!st) return null;
  const colour = st.live?.colour ?? presetOf(who, st.preset)?.colour ?? null;
  return colour ? kelvinOfHex(colour) : null;
}

/** The group the square works for: the picked lights' group, else the picked group (undefined with All). */
const stripGroup = () => groupById(lightsMode() ? groupOfFixture(firstPicked())?.id : who);
/** A white-only group (or lights of one) is picked: the square is a warm-to-cool strip. */
const whiteMode = () => (lightsMode() || who !== 'all') && !!stripGroup()?.whiteOnly;
/** Who a tap on the square colours, in words: "P1, P2", or the pads' "all lights" / group. */
function squareWho() {
  if (!lightsMode()) return whoName();
  const names = [...picked].map((id) => fixtureById(id)?.name ?? id);
  // "B6 SonicPulse LED Bar 10" is "B6" here, when the first words tell the lights apart.
  const short = names.map((n) => n.split(' ')[0]);
  const shown = new Set(short).size === short.length ? short : names;
  if (segs.picked.size) shown.push(`${(fixtureById(segs.fixture)?.name ?? segs.fixture).split(' ')[0]} · ${plural(segs.picked.size, 'part')}`);
  return shown.length > 3 ? plural(pickCount(), 'light') : shown.join(', ');
}
/** The colour a picked single light shows now: its hold, else its group's plain colour; or null. */
function pickedColour() {
  const first = firstPicked();
  const seg = picked.size ? null : [...segs.picked][0];
  const h = first ? (state?.held ?? []).find((x) => x.fixture === first && x.segment === (seg ?? null)) : null;
  if (h) return h.colour;
  const g = first ? groupOfFixture(first)?.id : null;
  const st = g ? shown()?.groups?.[g] : null;
  if (!st || st.effect) return null;
  return st.live?.colour ?? presetOf(g, st.preset)?.colour ?? null;
}
/** The groups a square tap colours: white-only groups are left out (they have their own strip). */
const colourTargets = () => (whiteMode() ? [who] : targets().filter((g) => !groupById(g)?.whiteOnly));

/** The song on the stage the page works on, as the layout gives it (with its `square`), or null. */
function squareSong() {
  const item = songOf(shown()).item;
  return item ? (layout?.runningOrder ?? []).find((l) => l.id === item.id) ?? null : null;
}

/** Where the corners come from now: 'song', 'show', or 'groups' (made from the picked group's colours). */
function cornerSource() {
  if (sqEdit.on) return 'edit';
  if (squareSong()?.square) return 'song';
  if (layout?.square) return 'show';
  return 'groups';
}

function corners() {
  if (sqEdit.on) return sqEdit.draft;
  const own = squareSong()?.square ?? layout?.square ?? null;
  if (own) return own.map((c) => ({ name: c.name, hex: c.colour.hex }));
  return groupCorners();
}

/** Four corners made from the picked group's first colours (with All, the first colour group's). */
function groupCorners() {
  const from = lightsMode() ? stripGroup() : who === 'all' ? lightGroups().find((g) => !g.whiteOnly) : groupById(who);
  if (!from || from.whiteOnly) return [];
  const cols = from.presets.filter((p) => !p.effect && p.colour && p.canRecolour).slice(0, 4);
  while (cols.length && cols.length < 4) cols.push(cols[cols.length - 1]);
  return cols.map((p) => ({ name: p.name, hex: p.colour }));
}

const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
const hex = (c) => '#' + c.map((x) => Math.round(x).toString(16).padStart(2, '0')).join('');
function mix(c, u, v) {
  const C = c.map((p) => rgb(p.hex));
  const w = [(1 - u) * (1 - v), u * (1 - v), (1 - u) * v, u * v];
  return hex([0, 1, 2].map((k) => w[0] * C[0][k] + w[1] * C[1][k] + w[2] * C[2][k] + w[3] * C[3][k]));
}

/** The square, the strip and their dot are dimmed alike, so the dot matches the spot under it and nothing lights the operator's face. */
const DIM = 'linear-gradient(rgba(12,13,17,.42),rgba(12,13,17,.42))';

/** The square as a small picture of the four corners mixed exactly as a tap mixes them (cached per set of corners). */
const squareImages = new Map();
function squareImage(c) {
  const key = c.map((p) => p.hex).join();
  let url = squareImages.get(key);
  if (url) return url;
  const W = 64, H = 32;
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  const cx = cv.getContext('2d');
  const img = cx.createImageData(W, H);
  const C = c.map((p) => rgb(p.hex));
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const u = x / (W - 1), v = y / (H - 1);
      const w = [(1 - u) * (1 - v), u * (1 - v), (1 - u) * v, u * v];
      const o = (y * W + x) * 4;
      for (let k = 0; k < 3; k++) img.data[o + k] = w[0] * C[0][k] + w[1] * C[1][k] + w[2] * C[2][k] + w[3] * C[3][k];
      img.data[o + 3] = 255;
    }
  }
  cx.putImageData(img, 0, 0);
  url = cv.toDataURL();
  squareImages.set(key, url);
  return url;
}

function renderSquare() {
  const sq = $('square');
  const white = whiteMode();
  sq.classList.toggle('white', white);
  $('sqEdit').hidden = white;
  if (white) {
    // A white-only group has the strip, not corners.
    if (sqEdit.on) endSquareEdit();
    sq.disabled = false;
    const range = kelvinRangeOf(stripGroup());
    const now = kelvinNow();
    $('squareFor').textContent = now !== null ? `warm to cool · now ${roundK(now)} K` : `warm to cool, tap for ${squareWho()}`;
    // Evenly in kelvin, in the colours the lights make; dimmed, so the strip never lights the operator's face.
    const stops = [0, 0.2, 0.4, 0.6, 0.8, 1].map((u) => whiteOfKelvin(range.min + u * (range.max - range.min)));
    const bg = `${DIM},linear-gradient(90deg,${stops.join(',')})`;
    if (sq.dataset.bg !== bg) {
      sq.style.background = bg;
      sq.dataset.bg = bg;
    }
    $('cTL').textContent = 'Warm';
    $('cTR').textContent = 'Cool';
    // Ticks every 1000 K (every 500 K on a narrow range).
    const step = range.max - range.min > 3000 ? 1000 : 500;
    const ticks = [];
    for (let k = Math.ceil(range.min / step) * step; k <= range.max; k += step) {
      const u = (k - range.min) / (range.max - range.min);
      const edge = u < 0.04 ? ' class="edge-l"' : u > 0.96 ? ' class="edge-r"' : '';
      ticks.push(`<span${edge} style="left:${(u * 100).toFixed(2)}%">${k}</span>`);
    }
    setHtml($('ticks'), ticks.join(''));
    // The dot sits at the group's temperature now (or where it was last tapped, while that is on its way).
    if (now !== null && (!puck || puck.k === undefined || Math.abs(puck.k - now) < 60)) {
      puck = { u: Math.max(0, Math.min(1, (now - range.min) / (range.max - range.min))), v: 0.45, colour: whiteOfKelvin(now), k: now };
    }
    showPuck();
    return;
  }
  const c = corners();
  const editing = sqEdit.on;
  sq.classList.toggle('editing', editing);
  const ok = c.length === 4 && (editing || lightsMode() || colourTargets().length > 0);
  sq.disabled = !ok;
  const song = squareSong();
  const whose = { song: `${song?.name ?? 'the song'}'s square`, show: "the show's square", groups: "the group's colours" }[cornerSource()] ?? '';
  $('squareFor').textContent = editing ? 'tap a corner to change it' : ok ? `${whose} · tap for ${squareWho()}` : 'no colour lights here';
  renderSquareEdit();
  // Drawn from the same mix a tap sends, so every spot shows the colour the lights get there.
  const bg = ok ? `${DIM}, center / 100% 100% no-repeat url(${squareImage(c)})` : '#1a1730';
  if (sq.dataset.bg !== bg) {
    sq.style.background = bg;
    sq.dataset.bg = bg;
  }
  ['cTL', 'cTR', 'cBL', 'cBR'].forEach((id, i) => { $(id).textContent = ok ? c[i].name : ''; });
  showPuck();
}

/** A spot on the square in words: the corner colours it mixes, biggest first ("Zils 70 % · Rozā 30 %"); small shares left out. */
function mixLabel(c, u, v) {
  const w = [(1 - u) * (1 - v), u * (1 - v), (1 - u) * v, u * v];
  const by = new Map();
  c.forEach((p, i) => by.set(p.name, (by.get(p.name) ?? 0) + w[i]));
  const parts = [...by].filter(([, x]) => x >= 0.1).sort((a, b) => b[1] - a[1]).slice(0, 3);
  const total = parts.reduce((s, [, x]) => s + x, 0) || 1;
  return parts.map(([name, x]) => `${name} ${Math.round((x / total) * 100)} %`).join(' · ');
}

/** The picked group's colour now (#rrggbb, on the stage the page works on), or null (All, or no plain colour). */
function colourNow() {
  if (lightsMode()) return pickedColour();
  if (who === 'all') return null;
  const st = shown()?.groups?.[who];
  if (!st || st.effect) return null;
  return st.live?.colour ?? presetOf(who, st.preset)?.colour ?? null;
}

/** The exact value field: kelvin for a white-only group, a colour code otherwise; it shows the value now unless typed in. */
function renderColourIn() {
  const input = $('colourIn');
  const white = whiteMode();
  $('colourUnit').textContent = white ? 'K' : '';
  input.inputMode = white ? 'numeric' : 'text';
  input.placeholder = white ? `${kelvinRangeOf(stripGroup()).min}` : '#rrggbb';
  if (document.activeElement === input) return;
  const now = white ? kelvinNow() : colourNow();
  input.value = now === null ? '' : white ? String(roundK(now)) : now;
  input.parentElement.classList.remove('bad');
}

/** Sends the typed value to the picked lights (with how long it lasts); a value it can't use is marked and kept. */
function sendColourIn() {
  const input = $('colourIn');
  const text = input.value.trim();
  let colour;
  if (whiteMode()) {
    const range = kelvinRangeOf(stripGroup());
    const k = Number(text.replace(/\s|k$/gi, ''));
    if (!Number.isFinite(k) || k <= 0) return input.parentElement.classList.add('bad');
    // The lights can't go past their own range: a value outside it is taken to the nearest end.
    const kk = Math.max(range.min, Math.min(range.max, k));
    if (kk !== k) toast(`These lights go from ${range.min} to ${range.max} K.`);
    colour = whiteOfKelvin(kk);
    puck = { u: (kk - range.min) / (range.max - range.min), v: 0.45, colour, k: kk };
  } else {
    const m = /^#?([0-9a-f]{6}|[0-9a-f]{3})$/i.exec(text);
    if (!m) return input.parentElement.classList.add('bad');
    const h = m[1].length === 3 ? m[1].split('').map((c) => c + c).join('') : m[1];
    colour = `#${h.toLowerCase()}`;
    puck = null;
  }
  input.parentElement.classList.remove('bad');
  if (!lightsMode() && !colourTargets().length) return toast('Pick a group that has colour.');
  sendColour(colour);
  input.blur();
  renderSquare();
}
$('colourIn').addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter') sendColourIn();
  if (ev.key === 'Escape') ev.currentTarget.blur();
});
$('colourIn').addEventListener('blur', () => setTimeout(renderColourIn, 0));
$('colourIn').addEventListener('input', () => $('colourIn').parentElement.classList.remove('bad'));

function showPuck() {
  renderColourIn();
  const k = $('puckK');
  // The value at the dot: kelvin on the warm-to-cool strip, the corner colours' mix on the square.
  const text = !puck ? '' : whiteMode() ? (puck.k !== undefined ? `${roundK(puck.k)} K` : '') : puck.label ?? '';
  k.hidden = !text;
  if (!k.hidden) {
    k.textContent = text;
    // Centred over the dot but kept inside the square; near the top it sits under the dot.
    const sq = $('square');
    const w = k.offsetWidth;
    const left = Math.max(6, Math.min(sq.clientWidth - w - 6, puck.u * sq.clientWidth - w / 2));
    k.style.left = `${left}px`;
    k.style.top = `${puck.v * 100}%`;
    k.style.transform = `translateY(${puck.v < 0.3 ? '20px' : '-38px'})`;
  }
  const p = $('puck');
  p.hidden = !puck;
  if (puck) {
    p.style.left = `${puck.u * 100}%`;
    p.style.top = `${puck.v * 100}%`;
    p.style.background = `${DIM}, ${puck.colour}`;
  }
}
$('square').addEventListener('click', (ev) => {
  const r = ev.currentTarget.getBoundingClientRect();
  const u = Math.max(0, Math.min(1, (ev.clientX - r.left) / r.width));
  const v = Math.max(0, Math.min(1, (ev.clientY - r.top) / r.height));
  // Changing the corners: a tap picks the nearest corner and opens the colours for it.
  if (sqEdit.on) {
    openPalette((v < 0.5 ? 0 : 2) + (u < 0.5 ? 0 : 1));
    return;
  }
  let colour;
  if (whiteMode()) {
    // Warm (left) to cool (right), evenly in kelvin over the group's range.
    const range = kelvinRangeOf(stripGroup());
    const k = range.min + u * (range.max - range.min);
    colour = whiteOfKelvin(k);
    puck = { u, v: 0.45, colour, k };
  } else {
    const c = corners();
    if (c.length !== 4) return;
    colour = mix(c, u, v);
    puck = { u, v, colour, label: mixLabel(c, u, v) };
  }
  sendColour(colour);
  renderSquare();
});

/** Sends a colour from the square, the strip or the exact value: to the picked single lights (held, live), else to the picked groups. */
function sendColour(colour) {
  if (lightsMode()) {
    send({ type: 'manual', targets: pickTargets(), colour });
    return;
  }
  for (const g of colourTargets()) sendStage({ type: 'groupColour', group: g, colour, ...lastsNow() });
}

// ---- Changing the square's corners (✎) ----

/** Edit mode: a draft of the four corners, whose square it is ('song' or 'show'), and the corner being picked. */
const sqEdit = { on: false, draft: [], scope: 'song', picking: null };
const CORNER_NAMES = ['top left', 'top right', 'bottom left', 'bottom right'];

/** The show's named colours to pick from: every colour group's plain colours, once per name. */
function showColours() {
  const seen = new Map();
  for (const g of lightGroups()) {
    if (g.whiteOnly) continue;
    for (const p of g.presets) {
      if (p.effect || !p.colour || !p.canRecolour || seen.has(p.name)) continue;
      seen.set(p.name, { name: p.name, hex: p.colour });
    }
  }
  return [...seen.values()];
}

function startSquareEdit() {
  const c = corners();
  if (c.length !== 4) return toast('There are no colours to make a square from.');
  const song = squareSong();
  sqEdit.on = true;
  sqEdit.draft = c.map((x) => ({ ...x }));
  // A song with its own square edits that; otherwise the show's, unless there is a song to give one.
  sqEdit.scope = song?.square ? 'song' : layout.square || !song ? 'show' : 'song';
  sqEdit.picking = null;
  render();
}
function endSquareEdit() {
  sqEdit.on = false;
  sqEdit.picking = null;
  $('sqPalette').hidden = true;
  render();
}
$('sqEdit').addEventListener('click', () => (sqEdit.on ? endSquareEdit() : startSquareEdit()));
$('sqCancel').addEventListener('click', endSquareEdit);
$('sqScope').addEventListener('click', (ev) => {
  const b = ev.target.closest('button[data-scope]');
  if (!b || b.disabled) return;
  sqEdit.scope = b.dataset.scope;
  render();
});
$('sqSave').addEventListener('click', () => {
  const song = squareSong();
  const item = sqEdit.scope === 'song' ? song?.id ?? null : null;
  if (sqEdit.scope === 'song' && !item) return toast('There is no song on stage to give the square to.');
  send({ type: 'colourSquare', item, corners: sqEdit.draft.map((c) => ({ name: c.name, colour: { hex: c.hex } })) });
  toast(item ? `Saved: ${song.name}'s square` : "Saved: the show's square, for songs without their own");
  endSquareEdit();
});
$('sqClear').addEventListener('click', () => {
  const song = squareSong();
  if (!song?.square) return;
  send({ type: 'colourSquare', item: song.id, corners: null });
  toast(`${song.name} uses the show's square again`);
  endSquareEdit();
});

function renderSquareEdit() {
  $('sqEdit').setAttribute('aria-pressed', String(sqEdit.on));
  $('sqEditBar').hidden = !sqEdit.on;
  if (!sqEdit.on) return;
  const song = squareSong();
  $('sqSong').disabled = !song;
  $('sqSong').textContent = song ? song.name : 'This song';
  $('sqSong').title = song ? `Only ${song.name} gets this square` : '';
  for (const b of $('sqScope').querySelectorAll('button')) b.classList.toggle('on', b.dataset.scope === sqEdit.scope);
  $('sqClear').hidden = !(sqEdit.scope === 'song' && song?.square);
  ['cTL', 'cTR', 'cBL', 'cBR'].forEach((id, i) => $(id).classList.toggle('picking', sqEdit.picking === i));
}

function openPalette(corner) {
  sqEdit.picking = corner;
  $('sqPalTitle').textContent = `Colour for the ${CORNER_NAMES[corner]} corner`;
  const now = sqEdit.draft[corner];
  $('sqColours').innerHTML = showColours().map((c) =>
    `<button type="button" data-name="${esc(c.name)}" data-hex="${esc(c.hex)}" class="${now && now.name === c.name ? 'on' : ''}"><i style="background:${esc(c.hex)}"></i>${esc(c.name)}</button>`).join('');
  $('sqPalette').hidden = false;
  renderSquare();
}
$('sqColours').addEventListener('click', (ev) => {
  const b = ev.target.closest('button[data-hex]');
  if (!b || sqEdit.picking === null) return;
  sqEdit.draft[sqEdit.picking] = { name: b.dataset.name, hex: b.dataset.hex };
  sqEdit.picking = null;
  $('sqPalette').hidden = true;
  renderSquare();
});
$('sqPalClose').addEventListener('click', () => {
  sqEdit.picking = null;
  $('sqPalette').hidden = true;
  renderSquare();
});

// ---- Bottom: the song, its steps, Next (in Prepare: Back to live and Go) and Blackout ----

function renderBottom() {
  const s = shown();
  const { order, k, item, sections, sec } = songOf(s);
  // In Prepare the step on the real stage is marked too.
  const live = prep.on ? songOf(state) : null;
  const tag = (here, onStage) => (prep.on && here ? '<small>preparing</small>' : onStage ? '<small>on stage</small>' : '');
  let html;
  if (item && sections.length) {
    $('songOf').textContent = `Song · ${k + 1} of ${order.length}`;
    html = sections.map((x, i) => {
      const onStage = !!live && live.item?.id === item.id && live.sec === i && i !== sec;
      const cls = i === sec ? ' here' + (prep.on ? ' stack' : '') : onStage ? ' live-here' : i < sec ? ' done' : '';
      return `<button type="button" class="btn${cls}" data-section="${esc(x.kind)}"><span>${esc(x.name)}</span>${tag(i === sec, onStage)}</button>`;
    }).join('');
  } else {
    // No sections (no planned service loaded): the running order itself is the steps.
    $('songOf').textContent = order.length ? `Item · ${k + 1} of ${order.length}` : 'Running order';
    html = order.map((x, n) => {
      const onStage = !!live && live.k === n && n !== k;
      const cls = n === k ? ' here' + (prep.on ? ' stack' : '') : onStage ? ' live-here' : n < k ? ' done' : '';
      return `<button type="button" class="btn${cls}" data-item="${esc(x.id)}"><span>${esc(x.name)}</span>${tag(n === k, onStage)}</button>`;
    }).join('');
  }
  $('songName').textContent = item?.name ?? '—';
  const steps = $('steps');
  const before = steps.dataset.html;
  setHtml(steps, html);
  if (steps.dataset.html !== before) steps.querySelector('.here')?.scrollIntoView({ inline: 'center', block: 'nearest' });

  // Live: Next. Prepare: Back to live and Go, which says what it will change on the stage.
  $('next').hidden = prep.on;
  $('backLive').hidden = !prep.on;
  $('goBtn').hidden = !prep.on;
  if (prep.on) {
    $('goName').textContent = prep.state ? stepName(prep.state) : '…';
    $('goWhat').textContent = prep.state ? whatGoChanges() : 'Getting the draft ready';
    $('goBtn').disabled = !prep.state || prep.goRef !== null;
  } else {
    const next = nextStep();
    $('nextName').textContent = next ? next.name : 'End of list';
    $('nextWhat').textContent = next ? whatChanges(next.look) : '';
    $('next').disabled = !next;
  }
  $('blackout').classList.toggle('on', state.look === 'blackout');
}
$('steps').addEventListener('click', (ev) => {
  const b = ev.target.closest('button');
  if (!b) return;
  const { item } = songOf(shown());
  // Not wrapped for the draft: while this tablet has one, the server puts the section into it.
  if (b.dataset.section && item) send({ type: 'section', song: item.id, kind: b.dataset.section });
  else if (b.dataset.item) {
    const i = (layout.runningOrder ?? []).find((x) => x.id === b.dataset.item);
    if (i) sendStage(isBasic(i) ? { type: 'safe' } : { type: 'look', id: i.id });
  }
});
$('next').addEventListener('click', () => {
  const next = nextStep();
  if (next) send(next.cmd);
});

/** A button that does its thing after a 1 s hold (Blackout, Save), so a stray tap never does it. */
function holdButton(button, done) {
  let timer = 0;
  button.addEventListener('pointerdown', (ev) => {
    ev.preventDefault();
    button.classList.add('holding');
    const session = prep.session;
    timer = setTimeout(() => {
      button.classList.remove('holding');
      done(session);
    }, 1000);
  });
  for (const type of ['pointerup', 'pointercancel', 'pointerleave']) {
    button.addEventListener(type, () => {
      clearTimeout(timer);
      button.classList.remove('holding');
    });
  }
}
holdButton($('blackout'), () => send({ type: 'blackout' }));

// ---- Prepare ----

/**
 * Turns Prepare on (a fresh draft of the stage now) or off (the draft is thrown away).
 * `tell` false: the server has already ended it (after Go, a refused start, a lost connection).
 */
function setPrepare(on, tell = true) {
  if (on === prep.on) return;
  if (on) {
    if (!layout) return;
    const r = send({ type: 'blindStart' });
    if (r === null) return;
    prep.startRef = r;
    prep.starting = true;
  } else {
    // Off before the server made the draft is fine too: a start still on its way then makes none.
    if (tell && connected) send({ type: 'blindEnd' });
    prep.startRef = null;
    prep.starting = false;
  }
  prep.on = on;
  prep.locked = false;
  prep.session++;
  prep.state = null;
  prep.visual = null;
  prep.goRef = null;
  puck = null;
  document.body.classList.toggle('prepare', on);
  drawStage();
  render();
}

// The Prepare button: a short hold peeks (off again on letting go); about 1 s keeps it on; a tap turns it off.
const prepBtn = $('prepBtn');
let lockTimer = 0;
let turnOff = false;
prepBtn.addEventListener('pointerdown', (ev) => {
  ev.preventDefault();
  try {
    prepBtn.setPointerCapture(ev.pointerId); // letting go off the button still counts
  } catch {
    // no capture here: fine
  }
  if (prep.on) {
    turnOff = true;
    return;
  }
  turnOff = false;
  setPrepare(true);
  if (!prep.on) return;
  prepBtn.classList.add('holding');
  const session = prep.session;
  lockTimer = setTimeout(() => {
    prepBtn.classList.remove('holding');
    if (prep.on && prep.session === session) {
      prep.locked = true;
      render();
    }
  }, 1000);
});
const prepUp = () => {
  clearTimeout(lockTimer);
  prepBtn.classList.remove('holding');
  if (!prep.on) return;
  // A tap while it is kept on, or letting go of a peek, turns it off.
  if (turnOff || !prep.locked) setPrepare(false);
  turnOff = false;
};
prepBtn.addEventListener('pointerup', prepUp);
prepBtn.addEventListener('pointercancel', prepUp);
$('liveBtn').addEventListener('click', () => setPrepare(false));
$('backLive').addEventListener('click', () => setPrepare(false));

// Go: the whole draft fades onto the lights in one change (with the Fade setting); Live again when the server says yes.
$('goBtn').addEventListener('click', () => {
  if (!prep.on || !prep.state || prep.goRef !== null) return;
  prep.goRef = send({ type: 'blindGo' });
  render();
});

// Save: keeps the stage (in Prepare, the draft) in the step on it. With a part of a song on that was changed, Save keeps
// the change for that part and Whole song for every part of the song; otherwise the step takes the stage as it is.
holdButton($('saveBtn'), (session) => {
  const s = shown();
  if (prep.session !== session || !s || s.look === 'blackout') return;
  const { item } = songOf(s);
  if (!item) return;
  const name = stepName(s);
  const cmd = partOn(s, item)?.changed ? { type: 'saveSection', scope: 'section' } : { type: 'saveItem', id: item.id };
  waitFor(send(cmd), (msg) => { if (!msg.error) toast(`Saved to ${name}`); });
});
holdButton($('saveSong'), (session) => {
  const s = shown();
  if (prep.session !== session || !s) return;
  const { item } = songOf(s);
  if (!item || !partOn(s, item)?.changed) return;
  waitFor(send({ type: 'saveSection', scope: 'song' }), (msg) => { if (!msg.error) toast(`Saved to every part of ${item.name}`); });
});
$('backAll').addEventListener('click', () => sendStage({ type: 'backToLook' }));

// ---- Faders: Master and one per group; a group's arrow opens a fader per light ----
// A drag moves the level from where the finger lands, so touching a fader never makes the lights jump. Master always
// goes to the real stage; a group's level goes where the page works (the draft in Prepare). A single light is held by
// manual control until let go, live only, and only when Settings lets operators use single lights.

/** Open or not, and the group whose single lights show (null: all the groups). */
const faders = { open: false, group: null };
/** Levels being dragged, by fader key, so the state coming back mid-drag doesn't pull the fader. */
const dragging = new Map();

/**
 * Single lights picked on the stage picture (or by name in a group's faders). While some are picked (live only, and
 * only when Settings lets operators hold single lights) the colour square, the warm-to-cool strip, the exact value and
 * the pads' colours work on just them, held until let go. `segs`: single segments of one bar (a picked bar tapped
 * again), else none.
 */
const picked = new Set();
const segs = { fixture: null, picked: new Set() };
const pickCount = () => picked.size + segs.picked.size;
const lightsMode = () => pickCount() > 0 && !prep.on && singleLightsOk();
/** The picked lights and segments as manual targets. */
const pickTargets = () => [
  ...[...picked].map((fixture) => ({ fixture })),
  ...[...segs.picked].map((segment) => ({ fixture: segs.fixture, segment })),
];
function clearPicks() {
  picked.clear();
  segs.fixture = null;
  segs.picked.clear();
}
/** The light group a fixture belongs to (the first that has it). */
const groupOfFixture = (id) => lightGroups().find((g) => (layout.members?.[g.id] ?? []).includes(id));
const firstPicked = () => [...picked][0] ?? segs.fixture;

function openFaders(open, group = null) {
  if (open && lk.open) openLookSheet(false);
  faders.open = open;
  faders.group = open ? group : null;
  if (layout && state) renderSquare();
  $('faders').hidden = !open;
  $('fadersBtn').setAttribute('aria-expanded', String(open));
  $('fadersBtn').classList.toggle('on', open);
  renderFaders();
}
$('fadersBtn').addEventListener('click', () => openFaders(!faders.open));
$('masterBtn').addEventListener('click', () => openFaders(!faders.open));
$('fClose').addEventListener('click', () => openFaders(false));
$('fBack').addEventListener('click', () => openFaders(true));
// A tap anywhere else closes them.
document.addEventListener('pointerdown', (ev) => {
  if (!faders.open || !(ev.target instanceof Element)) return;
  if (ev.target.closest('#faders, #fadersBtn, #masterBtn')) return;
  // Colouring the picked lights from the colour panel keeps them open.
  if (faders.group && ev.target.closest('.colour-panel')) return;
  openFaders(false);
}, true);

const pct = (v) => `${Math.round(v * 100)} %`;
const fixtureById = (id) => (layout?.fixtures ?? []).find((f) => f.id === id);
/** A light's hold as a whole fixture (HeldLight with no segment), or null. */
const heldOf = (fixture) => (state?.held ?? []).find((h) => h.fixture === fixture && h.segment === null) ?? null;
const singleLightsOk = () => !!layout?.manualForOperators;

/** The faders to show: { key, kind, id, name, title?, value, dot?, held?, open? }. */
function faderList() {
  const s = shown();
  if (faders.group) {
    const g = groupById(faders.group);
    const level = s.groups?.[faders.group]?.level ?? 0;
    return (layout.members?.[faders.group] ?? []).map((id) => {
      const h = heldOf(id);
      return { key: `light:${id}`, kind: 'light', id, name: fixtureById(id)?.name ?? id, value: h ? h.level : level, held: !!h, dot: h ? h.colour : groupColour(g.id, s) };
    });
  }
  const list = [{ key: 'master', kind: 'master', id: 'master', name: 'Master', value: state.master }];
  for (const g of lightGroups()) {
    const members = layout.members?.[g.id] ?? [];
    list.push({ key: `group:${g.id}`, kind: 'group', id: g.id, name: shortName(g.name), title: g.name, value: s.groups?.[g.id]?.level ?? 0, dot: groupColour(g.id, s), open: members.length > 1 });
  }
  return list;
}

function renderFaders() {
  if (!faders.open || !layout || !state) return;
  const g = faders.group ? groupById(faders.group) : null;
  if (faders.group && !g) return openFaders(true);
  $('fBack').hidden = !g;
  $('fTitle').textContent = g ? g.name : 'Faders';
  const heldHere = g ? (layout.members?.[g.id] ?? []).filter((id) => heldOf(id)) : [];
  $('fRelease').hidden = !heldHere.length || prep.on;
  $('fRelease').textContent = `Let go of all · ${heldHere.length}`;
  $('fSub').textContent = g
    ? (prep.on ? 'Single lights work live only'
      : pickCount() ? `${plural(pickCount(), 'light')} picked · a colour or level stays until you let go`
      : 'Tap a name (or a light on the stage) to pick it')
    : prep.on ? 'Groups change the draft; Master is live' : '';
  // While a finger is on a fader only its fill and number move, so the element under the finger stays.
  if (dragging.size) {
    for (const el of $('faderRow').querySelectorAll('.fader')) {
      const v = dragging.get(el.dataset.key);
      if (v === undefined) continue;
      el.querySelector('.f-fill').style.height = `${(v * 100).toFixed(1)}%`;
      el.querySelector('.f-val').textContent = pct(v);
    }
    return;
  }
  const lightsOff = !!g && prep.on;
  const html = faderList().map((f) => {
    const v = f.value;
    const cls = `fader${f.kind === 'master' ? ' master' : ''}${f.held ? ' held' : ''}${f.kind === 'light' && lightsOff ? ' off' : ''}`;
    const dot = f.dot ? `<span class="dot" style="background:${esc(f.dot)}"></span>` : '';
    const name = f.title ?? f.name;
    const open = f.kind === 'group'
      ? `<button type="button" class="btn f-open" data-open="${esc(f.id)}"${f.open && singleLightsOk() ? '' : ' disabled'} title="${singleLightsOk() ? 'Single lights' : 'Single lights are switched off in Settings'}" aria-label="Single lights of ${esc(name)}">Lights ›</button>`
      : '';
    // A single light's name picks it for the colour square (live only).
    const label = f.kind === 'light' && !lightsOff
      ? `<button type="button" class="f-name f-pick${picked.has(f.id) ? ' on' : ''}" data-pick="${esc(f.id)}" aria-pressed="${picked.has(f.id)}" title="Pick ${esc(name)} for the colour square">${dot}${esc(f.name)}</button>`
      : `<span class="f-name" title="${esc(name)}">${dot}${esc(f.name)}</span>`;
    return `<div class="${cls}" data-key="${esc(f.key)}">${label}` +
      `<div class="f-track" role="slider" aria-label="${esc(name)}" aria-valuemin="0" aria-valuemax="100" aria-valuenow="${Math.round(v * 100)}" data-kind="${f.kind}" data-id="${esc(f.id)}"><div class="f-fill" style="height:${(v * 100).toFixed(1)}%"></div></div>` +
      `<span class="f-val">${f.held ? 'held · ' : ''}${pct(v)}</span>${open}</div>`;
  }).join('');
  setHtml($('faderRow'), html);
}

$('faderRow').addEventListener('click', (ev) => {
  const b = ev.target.closest('button[data-open]');
  if (b && !b.disabled) openFaders(true, b.dataset.open);
  const p = ev.target.closest('button[data-pick]');
  if (p && !prep.on) {
    togglePick(p.dataset.pick);
  }
});
$('fRelease').addEventListener('click', () => {
  const ids = (layout.members?.[faders.group] ?? []).filter((id) => heldOf(id));
  if (ids.length) send({ type: 'release', targets: ids.map((fixture) => ({ fixture })), releaseSegments: true });
});

/** Sends a fader's level: Master live, a group to the stage the page works on, a light as a live manual hold. */
function sendLevel(kind, id, value, session) {
  if (kind === 'master') send({ type: 'master', value });
  else if (kind === 'group') {
    if (prep.session === session) sendStage({ type: 'groupLevel', group: id, value });
  } else if (!prep.on) send({ type: 'manual', target: { fixture: id }, intensity: value });
}

$('faderRow').addEventListener('pointerdown', (ev) => {
  const track = ev.target.closest('.f-track');
  if (!track) return;
  const { kind, id } = track.dataset;
  if (kind === 'light' && prep.on) return;
  ev.preventDefault();
  const key = track.closest('.fader').dataset.key;
  const f = faderList().find((x) => x.key === key);
  if (!f) return;
  try { track.setPointerCapture(ev.pointerId); } catch { /* pointer already gone */ }
  track.classList.add('dragging');
  const session = prep.session;
  const startY = ev.clientY;
  const startV = f.value;
  const height = track.getBoundingClientRect().height || 1;
  let last = 0, pending = null, timer = 0;
  dragging.set(key, startV);
  const flush = () => {
    timer = 0;
    if (pending === null) return;
    sendLevel(kind, id, pending, session);
    last = performance.now();
    pending = null;
  };
  const move = (e) => {
    const v = Math.max(0, Math.min(1, startV + (startY - e.clientY) / height));
    dragging.set(key, v);
    renderFaders();
    pending = Math.round(v * 1000) / 1000;
    // At most 20 sends a second; the engine smooths in between.
    const wait = 50 - (performance.now() - last);
    if (wait <= 0) flush();
    else if (!timer) timer = setTimeout(flush, wait);
  };
  const up = () => {
    track.removeEventListener('pointermove', move);
    track.removeEventListener('pointerup', up);
    track.removeEventListener('pointercancel', up);
    clearTimeout(timer);
    flush();
    track.classList.remove('dragging');
    // Keep showing the dragged value until the state has had a moment to catch up.
    setTimeout(() => {
      dragging.delete(key);
      $('faderRow').dataset.html = '';
      renderFaders();
    }, 300);
  };
  track.addEventListener('pointermove', move);
  track.addEventListener('pointerup', up);
  track.addEventListener('pointercancel', up);
});

// ---- The song list: the service's order to jump anywhere, opened from the song button ----
// Tapping a song shows its parts (from the planned service) and a Start button, so a stray tap never changes the stage.
// Starting goes where the page works: the stage, or this tablet's draft in Prepare.

/**
 * Open or not, the running-order item picked in the list, and what the sheet shows: 'list' (the songs, to jump to),
 * 'edit' (Edit list) or 'load' (Load service).
 */
const songs = { open: false, pick: null, mode: 'list' };

function openSongs(open) {
  if (!open && document.activeElement === $('eName')) $('eName').blur();
  songs.open = open;
  $('songs').hidden = !open;
  $('songBtn').setAttribute('aria-expanded', String(open));
  if (open) {
    openFaders(false);
    if (lk.open) openLookSheet(false);
    songs.pick = songOf(shown()).item?.id ?? (layout?.runningOrder ?? [])[0]?.id ?? null;
  } else {
    setSongsMode('list', false);
  }
  renderSongs();
  if (open) $('songList').querySelector('.picked')?.scrollIntoView({ block: 'center' });
}

/** Shows the song list, Edit list or Load service. Editing or loading the list turns Prepare off here first. */
function setSongsMode(mode, draw = true) {
  if (mode !== 'list' && prep.on) {
    setPrepare(false);
    toast('Prepare is off while the list changes.');
  }
  if (songs.mode === 'edit' && document.activeElement === $('eName')) $('eName').blur();
  songs.mode = mode;
  edit.deleting = null;
  if (mode === 'load') askServices();
  if (draw) renderSongs();
}
$('sEdit').addEventListener('click', () => setSongsMode(songs.mode === 'edit' ? 'list' : 'edit'));
$('sLoad').addEventListener('click', () => setSongsMode('load'));
$('sBack').addEventListener('click', () => setSongsMode('list'));
$('songBtn').addEventListener('click', () => openSongs(!songs.open));
$('sClose').addEventListener('click', () => openSongs(false));
document.addEventListener('pointerdown', (ev) => {
  if (!songs.open || !(ev.target instanceof Element)) return;
  if (ev.target.closest('#songs, #songBtn')) return;
  openSongs(false);
}, true);

/** The rows to list: the service's rows when a service is loaded, else the running order. */
function songRows() {
  const order = layout?.runningOrder ?? [];
  const rows = layout?.rows?.length ? layout.rows : order.map((l) => ({ kind: 'look', look: l.id, header: false }));
  return rows;
}

function renderSongs() {
  if (!songs.open || !layout || !state) return;
  const mode = songs.mode;
  $('sBody').hidden = mode !== 'list';
  $('eBody').hidden = mode !== 'edit';
  $('lBody').hidden = mode !== 'load';
  $('sBack').hidden = mode !== 'load';
  $('sTitle').textContent = { list: 'Songs', edit: 'Edit list', load: 'Load service' }[mode];
  $('sLoad').hidden = mode !== 'list' || !layout.planning?.enabled;
  $('sEdit').hidden = mode === 'load';
  $('sEdit').textContent = mode === 'edit' ? 'Done' : 'Edit list';
  $('sEdit').setAttribute('aria-pressed', String(mode === 'edit'));
  $('sEdit').classList.toggle('on', mode === 'edit');
  const svc = layout.service;
  $('sSub').textContent = mode === 'load' ? loadSvc.type
    : svc ? [svc.title, svc.start, svc.place].filter(Boolean).join(' · ') : 'The running order';
  if (mode === 'edit') return renderEdit();
  if (mode === 'load') return renderLoad();
  renderSongList();
}

function renderSongList() {
  const order = layout.runningOrder ?? [];
  const liveK = songOf(state).k;
  const prepK = prep.on && prep.state ? songOf(prep.state).k : -1;
  const next = nextStep();
  const nextId = next?.cmd.type === 'look' ? next.cmd.id : next?.cmd.type === 'safe' ? layout.basicLights : null;
  const html = songRows().map((r) => {
    if (r.kind === 'header') return `<div class="s-head caps">${esc(r.name)}</div>`;
    if (r.kind === 'verses') return `<div class="s-row s-other"><span>${esc(r.names.join(', '))}</span><small>no lights of its own</small></div>`;
    if (r.kind === 'item') return `<div class="s-row s-other"><span>${esc(r.name)}</span><small>${r.look ? 'again' : 'no lights of its own'}</small></div>`;
    const k = order.findIndex((l) => l.id === r.look);
    const item = order[k];
    if (!item) return '';
    if (r.header) return `<button type="button" class="s-head caps s-headbtn${songs.pick === item.id ? ' picked' : ''}" data-pick="${esc(item.id)}">${esc(item.name)}</button>`;
    const tag = k === prepK && prep.on ? '<small class="prep">preparing</small>'
      : k === liveK ? '<small class="here">on stage</small>'
      : item.id === nextId && !prep.on ? '<small>next</small>'
      : k < liveK ? '<small>done</small>' : '';
    const cls = `s-row s-song${songs.pick === item.id ? ' picked' : ''}${k < liveK && k !== prepK ? ' done' : ''}`;
    return `<button type="button" class="${cls}" data-pick="${esc(item.id)}"><span class="s-sw" style="${esc(lookFill(item))}"></span><span>${esc(item.name)}</span>${tag}</button>`;
  }).join('');
  setHtml($('songList'), html);

  // The picked song: what the planned service says about it, its parts, and Start.
  const item = order.find((l) => l.id === songs.pick) ?? null;
  const song = item ? layout.songs?.[item.id] : null;
  $('sName').textContent = item?.name ?? '—';
  const facts = song ? [song.key && `Key ${song.key}`, song.tempo && `${song.tempo} bpm`, song.timeSignature, song.artist].filter(Boolean) : [];
  $('sFacts').textContent = facts.join(' · ');
  const s = shown();
  const onThis = item && songOf(s).item?.id === item.id ? songOf(s).sec : -2;
  const parts = song?.sections ?? [];
  setHtml($('sParts'), parts.length
    ? parts.map((x, i) => `<button type="button" class="btn${i === onThis ? ' here' : ''}" data-part="${esc(x.kind)}">${esc(x.name)}${x.look ? '' : '<small>song\'s look</small>'}</button>`).join('')
    : '<span class="sub">No parts: the song has one look.</span>');
  $('sStart').hidden = !item;
  $('sStart').textContent = item ? `${prep.on ? 'Prepare' : 'Start'} ${item.name}` : '';
}

$('songList').addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-pick]');
  if (!b) return;
  songs.pick = b.dataset.pick;
  renderSongs();
});
$('sParts').addEventListener('click', (ev) => {
  const b = ev.target.closest('button[data-part]');
  if (!b || !songs.pick) return;
  // Not wrapped for the draft: while this tablet has one, the server puts the section into it.
  send({ type: 'section', song: songs.pick, kind: b.dataset.part });
  openSongs(false);
});
$('sStart').addEventListener('click', () => {
  const item = (layout?.runningOrder ?? []).find((l) => l.id === songs.pick);
  if (!item) return;
  sendStage(isBasic(item) ? { type: 'safe' } : { type: 'look', id: item.id });
  openSongs(false);
});

// ---- Edit list: the running order's names, order, new songs, another look, a timeline, Keep and Delete ----
// The list on the left picks a song; its settings are on the right. Basic lights is always first and stays as it is.
// These change the show, not the lights; they go to the server as the old page's Edit list sends them (no PIN).

/** The row whose Delete was tapped once (a second tap deletes), and the ids before ＋ Add song (to pick the new one). */
const edit = { deleting: null, addFrom: null, renaming: null };

function renderEdit() {
  const order = layout.runningOrder ?? [];
  // A song that arrived from ＋ Add song is picked, with its name ready to type.
  let fresh = null;
  if (edit.addFrom) {
    fresh = order.find((l) => !edit.addFrom.has(l.id)) ?? null;
    if (fresh) {
      edit.addFrom = null;
      songs.pick = fresh.id;
    }
  }
  if (!order.some((l) => l.id === songs.pick)) songs.pick = order[1]?.id ?? order[0]?.id ?? null;
  const kept = new Set(layout.kept ?? []);
  const timelines = layout.timelines ?? [];
  setHtml($('eList'), order.map((l, k) => {
    const tl = timelines.find((t) => t.id === l.timeline);
    const tags = [isBasic(l) ? 'always first' : '', kept.has(l.id) ? 'kept' : '', tl ? `${tl.loop ? '⟳' : '▸'} ${tl.name}` : ''].filter(Boolean);
    return `<button type="button" class="s-row s-song${songs.pick === l.id ? ' picked' : ''}" data-epick="${esc(l.id)}">` +
      `<span class="s-sw" style="${esc(lookFill(l))}"></span><span>${k ? `${k}. ` : ''}${esc(l.name)}</span>${tags.length ? `<small>${esc(tags.join(' · '))}</small>` : ''}</button>`;
  }).join(''));
  if (fresh) $('eList').querySelector('.picked')?.scrollIntoView({ block: 'nearest' });

  const k = order.findIndex((l) => l.id === songs.pick);
  const item = order[k] ?? null;
  const basic = !!item && isBasic(item);
  $('eAddWhere').textContent = item ? `after ${item.name}, with the stage's look` : '';
  $('eFixed').hidden = !basic;
  $('eFields').hidden = !item || basic;
  if (basic) $('eFixed').textContent = `${item.name} is always first in the list and keeps its name.`;
  if (!item || basic) return;
  if (document.activeElement !== $('eName')) $('eName').value = item.name;
  $('eUp').disabled = k <= 1;
  $('eDown').disabled = k >= order.length - 1;
  // A song of the loaded service can't be kept: the next load replaces it.
  const planned = (layout.fromPlan ?? []).includes(item.id);
  $('eKeep').hidden = planned;
  $('eKeep').classList.toggle('on', kept.has(item.id));
  $('eKeep').setAttribute('aria-pressed', String(kept.has(item.id)));
  $('eKeep').textContent = kept.has(item.id) ? 'Kept' : 'Keep';
  // Another look: the quick looks, the list's other songs, then songs from earlier services; each once.
  const seen = new Set([item.id, layout.basicLights]);
  const group = (label, looks) => {
    const opts = looks.filter((l) => !seen.has(l.id) && seen.add(l.id)).map((l) => `<option value="${esc(l.id)}">${esc(l.name)}</option>`);
    return opts.length ? `<optgroup label="${esc(label)}">${opts.join('')}</optgroup>` : '';
  };
  const earlier = [...(layout.planning?.remembered ?? [])].sort((a, b) => a.name.localeCompare(b.name, 'lv'));
  setHtml($('eLook'), '<option value="">Copy the colours of …</option>' + group('Looks on the pads', layout.quickLooks ?? []) +
    group('Songs in the list', order) + group('From earlier services', earlier));
  $('eLook').value = '';
  // A timeline that starts with the song: only once the show has timelines.
  $('eTimeline').hidden = !timelines.length;
  $('eTlLabel').hidden = !timelines.length;
  setHtml($('eTimeline'), '<option value="">No timeline</option>' +
    timelines.map((t) => `<option value="${esc(t.id)}">${t.loop ? '⟳ ' : ''}${esc(t.name)}${t.loop ? ' · loops' : ''}</option>`).join(''));
  $('eTimeline').value = item.timeline ?? '';
  const sure = edit.deleting === item.id;
  $('eDelete').textContent = sure ? `Tap again to delete ${item.name}` : 'Delete';
  $('eDelete').classList.toggle('sure', sure);
  if (fresh) {
    $('eName').focus();
    $('eName').select();
  }
}

/** The song picked in Edit list (never Basic lights), or null. */
function editItem() {
  const item = (layout?.runningOrder ?? []).find((l) => l.id === songs.pick);
  return item && !isBasic(item) ? item : null;
}

$('eList').addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-epick]');
  if (!b) return;
  songs.pick = b.dataset.epick;
  edit.deleting = null;
  renderSongs();
});
/** A changed name goes when the field is left (Enter, or a tap elsewhere). */
function commitName() {
  const item = editItem();
  const value = $('eName').value.trim();
  if (!item || !value || value === item.name || edit.renaming === `${item.id}\n${value}`) {
    if (item && !value) $('eName').value = item.name;
    return;
  }
  // Enter and the blur after it send it once.
  edit.renaming = `${item.id}\n${value}`;
  waitFor(send({ type: 'renameItem', id: item.id, name: value }), () => { edit.renaming = null; });
}
$('eName').addEventListener('keydown', (ev) => {
  if (ev.key !== 'Enter' || ev.isComposing) return;
  commitName();
  $('eName').blur();
});
$('eName').addEventListener('blur', commitName);
for (const [id, step] of [['eUp', -1], ['eDown', 1]]) {
  $(id).addEventListener('click', () => {
    const item = editItem();
    if (!item) return;
    const k = layout.runningOrder.findIndex((l) => l.id === item.id);
    const to = k + step;
    if (to < 1 || to >= layout.runningOrder.length) return;
    send({ type: 'moveItem', id: item.id, to });
  });
}
$('eKeep').addEventListener('click', () => {
  const item = editItem();
  if (item) send({ type: 'keepItem', id: item.id, kept: !(layout.kept ?? []).includes(item.id) });
});
$('eLook').addEventListener('change', () => {
  const item = editItem();
  const from = $('eLook').value;
  $('eLook').value = '';
  if (!item || !from) return;
  const name = $('eLook').querySelector(`option[value="${CSS.escape(from)}"]`)?.textContent ?? 'that look';
  waitFor(send({ type: 'itemCopyLook', item: item.id, from }), (msg) => { if (!msg.error) toast(`${item.name} has the colours of ${name} now`); });
});
$('eTimeline').addEventListener('change', () => {
  const item = editItem();
  if (item) send({ type: 'itemTimeline', item: item.id, timeline: $('eTimeline').value || null });
});
$('eDelete').addEventListener('click', () => {
  const item = editItem();
  if (!item) return;
  if (edit.deleting !== item.id) {
    edit.deleting = item.id;
    return renderSongs();
  }
  edit.deleting = null;
  // The one after it is picked next (or the one before, at the end).
  const order = layout.runningOrder;
  const k = order.findIndex((l) => l.id === item.id);
  waitFor(send({ type: 'deleteItem', id: item.id }), (msg) => {
    if (msg.error) return;
    songs.pick = (order[k + 1] ?? order[k - 1])?.id ?? null;
    toast(`${item.name} is deleted`);
    renderSongs();
  });
});
$('eAdd').addEventListener('click', () => {
  const order = layout?.runningOrder ?? [];
  const after = songs.pick ?? order[order.length - 1]?.id;
  if (!after) return;
  const before = new Set(order.map((l) => l.id));
  waitFor(send({ type: 'addSong', after }), (msg) => {
    if (msg.error) return;
    edit.addFrom = before;
    renderSongs();
  });
});

// ---- Load service: the church's planned service into the list ----
// Only while Planning is on in Settings. It lists the coming services of the kind chosen in Settings, nearest first,
// then the last one. Load puts the service's items after Basic lights; the lights are never touched.

/** The services as the server listed them, the one picked, the Load waiting for its answer, and a counter for late lists. */
const loadSvc = { type: '', services: [], pick: null, problem: null, waiting: false, ref: null, ask: 0, clearing: false, std: false };

const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const LONG_DAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** A planned start as the planner writes it (2026-10-18T08:00:00, the church's time): "Sun 18 Oct", "08:00" and the day; or null. */
function planDate(start) {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(start ?? '');
  if (!m) return null;
  const day = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  const at = new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]), Number(m[4]), Number(m[5]));
  return { date: `${DAYS[day.getDay()]} ${day.getDate()} ${MONTHS[day.getMonth()]}`, time: `${m[4]}:${m[5]}`, day, at };
}
const daysFromToday = (day) => {
  const t = new Date();
  return Math.round((day - new Date(t.getFullYear(), t.getMonth(), t.getDate())) / 86_400_000);
};
/** "today", "this Sunday", "last week" … for the nearest coming service and the past ones. */
function whenNote(d) {
  const n = daysFromToday(d.day);
  if (n === 0) return 'today';
  if (n === 1) return 'tomorrow';
  if (n === -1) return 'yesterday';
  if (n > 1 && n < 7) return `this ${LONG_DAYS[d.day.getDay()]}`;
  if (n < -1 && n > -7) return `last ${LONG_DAYS[d.day.getDay()]}`;
  if (n <= -7 && n > -14) return 'last week';
  return '';
}
/** "5 songs have a look · 2 new get "All white"". */
function looksLine(s) {
  const n = (s.withLook ?? 0) + (s.newSongs ?? 0);
  if (!n) return 'no songs';
  if (!s.newSongs) return 'every song has a look';
  const parts = [];
  if (s.withLook) parts.push(`${plural(s.withLook, 'song')} ${s.withLook === 1 ? 'has' : 'have'} a look`);
  const look = layout.planning?.newSongLook;
  parts.push(`${s.newSongs} new${look ? ` ${s.newSongs === 1 ? 'gets' : 'get'} "${look}"` : ''}`);
  return parts.join(' · ');
}

/** Asks the server for the services (it asks the planning service); a problem shows in the sheet. */
async function askServices() {
  const ask = ++loadSvc.ask;
  Object.assign(loadSvc, { services: [], pick: null, problem: null, waiting: true, clearing: false, std: false });
  renderSongs();
  let answer;
  try {
    const res = await fetch('/api/planning/services');
    const data = await res.json().catch(() => ({}));
    answer = res.ok ? data : { error: data.error || 'That did not work.' };
  } catch {
    answer = { error: 'Not connected. Lights keep running; try again in a moment.' };
  }
  if (ask !== loadSvc.ask) return;
  loadSvc.waiting = false;
  if (answer.error) loadSvc.problem = answer.error;
  else {
    loadSvc.type = answer.type ?? '';
    loadSvc.services = answer.services ?? [];
    // Today's service if there is one, else the nearest coming one, else the last one.
    const can = loadSvc.services.filter((s) => s.items > 0 && planDate(s.start));
    const now = Date.now();
    loadSvc.pick = (can.find((s) => daysFromToday(planDate(s.start).day) === 0) ?? can.find((s) => planDate(s.start).at >= now) ?? can[0])?.id ?? null;
  }
  renderSongs();
}

function renderLoad() {
  const now = Date.now();
  const firstComing = loadSvc.services.find((s) => (planDate(s.start)?.at ?? 0) >= now);
  const busy = loadSvc.ref !== null;
  setHtml($('lList'), loadSvc.services.map((s) => {
    const d = planDate(s.start);
    const note = d && (s === firstComing || d.at < now) ? whenNote(d) : '';
    const what = s.items ? [plural(s.items, 'item'), s.songs ? plural(s.songs, 'song') : ''].filter(Boolean).join(' · ') : 'not planned yet';
    return `<button type="button" class="s-row s-song l-svc${s.id === loadSvc.pick ? ' picked' : ''}" data-svc="${esc(s.id)}"${!s.items || busy ? ' disabled' : ''}>` +
      `<span class="l-date"><b>${esc(d ? d.date : s.start)}</b><small>${esc(d ? d.time : '')}</small></span><span>${esc(what)}</span>${note ? `<small>${esc(note)}</small>` : ''}</button>`;
  }).join(''));
  const s = loadSvc.services.find((x) => x.id === loadSvc.pick) ?? null;
  const d = s ? planDate(s.start) : null;
  $('lName').textContent = s ? [d?.date, d?.time].filter(Boolean).join(' · ') || s.start : loadSvc.waiting ? '…' : '—';
  $('lFacts').textContent = s ? (s.items ? looksLine(s) : 'Not planned yet') : '';
  const problem = loadSvc.problem ?? (loadSvc.waiting ? 'Asking the planning service …' : loadSvc.services.length ? null : 'No services are planned yet.');
  $('lProblem').hidden = !problem;
  $('lProblem').textContent = problem ?? '';
  $('lProblem').classList.toggle('bad', !!loadSvc.problem);
  $('lClear').hidden = !layout.service;
  $('lClearOpen').hidden = loadSvc.clearing;
  $('lClearAsk').hidden = !loadSvc.clearing;
  $('lStdOpen').hidden = loadSvc.std;
  $('lStdAsk').hidden = !loadSvc.std;
  $('lLoad').disabled = !s || !s.items || busy;
  $('lLoad').textContent = busy ? 'Loading …' : s && d ? `Load ${d.date}` : 'Load';
}

$('lList').addEventListener('click', (ev) => {
  const b = ev.target.closest('button[data-svc]');
  if (!b || b.disabled) return;
  loadSvc.pick = b.dataset.svc;
  renderSongs();
});
$('lLoad').addEventListener('click', () => {
  const s = loadSvc.services.find((x) => x.id === loadSvc.pick);
  if (!s || loadSvc.ref !== null) return;
  loadSvc.problem = null;
  const d = planDate(s.start);
  loadSvc.ref = waitFor(send({ type: 'loadService', id: s.id }), (msg) => {
    loadSvc.ref = null;
    if (msg.error) {
      loadSvc.problem = msg.error;
      renderSongs();
      return true;
    }
    toast(d ? `${d.date} is loaded` : 'The service is loaded');
    setSongsMode('list');
  });
  renderSongs();
});
const ask = (key, on) => () => {
  loadSvc[key] = on;
  renderSongs();
};
$('lClearOpen').addEventListener('click', ask('clearing', true));
$('lClearNo').addEventListener('click', ask('clearing', false));
$('lStdOpen').addEventListener('click', ask('std', true));
$('lStdNo').addEventListener('click', ask('std', false));
$('lClearYes').addEventListener('click', () => {
  loadSvc.clearing = false;
  waitFor(send({ type: 'clearService' }), (msg) => {
    if (msg.error) return;
    toast('The service is off the list');
    setSongsMode('list');
  });
  renderSongs();
});
$('lStdYes').addEventListener('click', () => {
  loadSvc.std = false;
  waitFor(send({ type: 'standardSongs' }), (msg) => {
    if (msg.error) return;
    toast('Song 1 to Song 5 are in the list');
    setSongsMode('list');
  });
  renderSongs();
});

// ---- The problem pill: only when something is wrong with the lights; a tap says what, who to call and what still works ----

/** A sentence ends with a full stop. */
const sentence = (text) => (/[.!?]$/.test(text) ? text : `${text}.`);

/**
 * What the pill and its box say for the live state ({ pill, short, title, text }), or null when nothing is wrong. The same
 * words as the old operator page's (problemWords in web/operator/app.js): change them together.
 */
function problemWords(s) {
  const notYou = "It isn't something you did.";
  if (s.output === 'off') {
    return {
      pill: 'Not sending to the lights',
      short: 'Not sending',
      title: "The lights aren't getting any commands",
      text: `Light Runner is working, but its output to the lights is switched off, so the stage won't follow your taps. Usually another desk, such as Lightkey, has the lights for now. ${notYou}`,
    };
  }
  if (s.output !== 'lost') return null;
  if (s.outputProblemKind === 'other-desk') {
    return {
      pill: 'Another desk is sending',
      short: 'Another desk',
      title: 'Another desk is also sending to the lights',
      text: `${sentence(s.outputProblem ?? 'Another desk is also sending')} The lights may follow it instead of your taps. ${notYou}`,
    };
  }
  return {
    pill: 'Lights not answering',
    short: 'Not answering',
    title: "The lights aren't answering",
    text: `${sentence(s.outputProblem ?? 'The lighting network box is not answering')} Light Runner keeps sending, but the stage may not follow your taps. ${notYou}`,
  };
}

function renderProblem() {
  const words = problemWords(state);
  const pill = $('problemPill');
  pill.hidden = !words;
  if (!words) {
    if (menuOpen?.menu === $('problemBox')) closeMenu();
    return;
  }
  // The short words where the bar is narrow (CSS), or while a timeline note shares it.
  $('problemLong').textContent = words.pill;
  $('problemShort').textContent = words.short;
  pill.classList.toggle('tight', !!state.timeline);
  pill.title = words.pill;
  $('pbTitle').textContent = words.title;
  $('pbText').textContent = words.text;
  const who = [layout?.contact?.name, layout?.contact?.phone].filter(Boolean).join(' · ');
  $('pbContact').hidden = !who;
  $('pbContactText').textContent = who;
}
$('problemPill').addEventListener('click', () => {
  if (menuOpen?.menu === $('problemBox')) return closeMenu();
  openMenu('problemBox', $('problemPill'));
  $('problemPill').setAttribute('aria-expanded', 'true');
});
$('pbOk').addEventListener('click', () => closeMenu());

// ---- A timeline running on the stage: its name, where it is, and Stop (anyone may stop it; the lights stay as they are) ----

const clock = (sec) => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;

function renderTimeline() {
  const tl = state.timeline ?? null;
  $('tlNote').hidden = !tl;
  if (!tl) return;
  $('tlName').textContent = tl.name;
  $('tlPos').textContent = `${clock(tl.pos)} / ${clock(tl.duration)}${tl.playing ? '' : ' · paused'}`;
}
$('tlStop').addEventListener('click', () => {
  const tl = state?.timeline;
  if (!tl) return;
  if (!connected) return toast('Not connected. Lights keep running; try again in a moment.');
  socket.send(JSON.stringify({ type: 'timelineStop', id: tl.id, ref: ++ref }));
});

// ---- Looks: the stage (the draft in Prepare) as a new look on the pads, or a look changed ----
// A new one starts with the groups that were changed (every group when none was); a tap leaves one out or puts it back.
// Holding a look's pad opens it here to change: its name, its groups, its colours taken from the stage again, its place
// on the pads, or remove it (a second tap to be sure).

/** Open or not, the groups it sets, the look being changed (null: a new one), Take from the stage, Remove asked once. */
const lk = { open: false, groups: new Set(), edit: null, stage: false, armed: 0 };
const editedLook = () => (lk.edit ? (layout?.quickLooks ?? []).find((q) => q.id === lk.edit) ?? null : null);

/** `look`: a quick look's id to change; none for a new look from the stage. */
function openLookSheet(open, look = null) {
  lk.open = open;
  $('lookSheet').hidden = !open;
  disarmRemove();
  if (open) {
    openSongs(false);
    openFaders(false);
    const q = look ? (layout?.quickLooks ?? []).find((x) => x.id === look) ?? null : null;
    lk.edit = q?.id ?? null;
    lk.stage = false;
    if (q) lk.groups = new Set(q.groups);
    else {
      const s = shown();
      const changed = lightGroups().filter((g) => s?.groups?.[g.id]?.changed).map((g) => g.id);
      lk.groups = new Set(changed.length ? changed : lightGroups().map((g) => g.id));
    }
    $('lkName').value = q ? q.name : '';
  } else {
    lk.edit = null;
    if (document.activeElement === $('lkName')) $('lkName').blur();
  }
  renderLookSheet();
}

/** A name for a new look that no quick look has yet: "Look 3". */
function newLookName() {
  const taken = new Set((layout?.quickLooks ?? []).map((q) => q.name.toLowerCase()));
  let n = (layout?.quickLooks ?? []).length + 1;
  while (taken.has(`look ${n}`)) n++;
  return `Look ${n}`;
}

/** Groups picked in the sheet that the look being changed doesn't set yet: they need the stage's colours. */
const addedGroups = (q) => [...lk.groups].filter((g) => !q.groups.includes(g));

function renderLookSheet() {
  if (!lk.open || !layout || !state) return;
  const s = shown();
  const q = editedLook();
  if (lk.edit && !q) return openLookSheet(false);
  const from = prep.on ? 'the draft' : 'the stage';
  const fromStage = !q || lk.stage || addedGroups(q).length > 0;
  $('lkTitle').textContent = q ? `Change ${q.name}` : 'Save as a look';
  $('lookSheet').setAttribute('aria-label', q ? `Change ${q.name}` : 'Save as a look');
  $('lkSub').textContent = q ? (fromStage ? `colours from ${from}, as it is now` : 'keeps its colours') : `from ${from}, as it is now · hold a look's pad to change or remove it`;
  $('lkName').placeholder = q ? q.name : newLookName();
  setHtml($('lkGroups'), lightGroups().map((g) => {
    const st = s?.groups?.[g.id];
    const on = lk.groups.has(g.id);
    const mine = q && q.groups.includes(g.id);
    // What it gives the group: the stage's when taking from it (or for a group new to it), else the look's own.
    const what = !on ? 'left out'
      : mine && !lk.stage ? presetOf(g.id, q.entries?.[groupIndex(g.id)]?.preset)?.name ?? 'its own colour'
      : st ? changeName(st, presetOf(g.id, st.preset)) : '';
    return `<button type="button" class="btn lk-group${on ? ' on' : ''}" data-group="${esc(g.id)}" aria-pressed="${on}">` +
      `<span class="dot" style="background:${esc(groupColour(g.id, s))}"></span><span>${esc(g.name)}</span><small>${esc(what)}</small></button>`;
  }).join(''));
  $('lkEdit').hidden = !q;
  if (q) {
    const added = addedGroups(q).length > 0;
    $('lkStage').setAttribute('aria-pressed', String(lk.stage || added));
    $('lkStage').disabled = added;
    $('lkStage').title = added ? 'A group new to this look takes its colour from the stage' : '';
    const same = (layout.quickLooks ?? []).filter((x) => x.tab === q.tab);
    const at = same.findIndex((x) => x.id === q.id);
    $('lkEarlier').disabled = at <= 0;
    $('lkLater').disabled = at < 0 || at >= same.length - 1;
  }
  $('lkSave').textContent = q ? 'Save changes' : 'Save as a look';
  $('lkSave').disabled = lk.groups.size === 0;
}
$('lkGroups').addEventListener('click', (ev) => {
  const b = ev.target.closest('button[data-group]');
  if (!b) return;
  const g = b.dataset.group;
  if (lk.groups.has(g)) lk.groups.delete(g);
  else lk.groups.add(g);
  disarmRemove();
  renderLookSheet();
});
$('lkClose').addEventListener('click', () => openLookSheet(false));
$('lkName').addEventListener('keydown', (ev) => {
  if (ev.key === 'Enter' && !ev.isComposing) $('lkName').blur();
});
$('lkStage').addEventListener('click', () => {
  lk.stage = !lk.stage;
  renderLookSheet();
});
for (const [btn, step] of [['lkEarlier', -1], ['lkLater', 1]]) {
  $(btn).addEventListener('click', () => {
    const q = editedLook();
    if (!q) return;
    const at = (layout.quickLooks ?? []).filter((x) => x.tab === q.tab).findIndex((x) => x.id === q.id);
    send({ type: 'moveQuickLook', look: q.id, to: at + step });
  });
}

/** The Remove button says "Remove" again. */
function disarmRemove() {
  clearTimeout(lk.armed);
  lk.armed = 0;
  $('lkRemove').classList.remove('armed');
  $('lkRemove').textContent = 'Remove';
}
// Remove asks twice: the first tap turns it to "Remove?", the second removes; a few seconds take the first one back.
$('lkRemove').addEventListener('click', () => {
  const q = editedLook();
  if (!q) return;
  if (!lk.armed) {
    lk.armed = setTimeout(disarmRemove, 4000);
    $('lkRemove').classList.add('armed');
    $('lkRemove').textContent = 'Remove?';
    return;
  }
  disarmRemove();
  waitFor(send({ type: 'deleteQuickLook', look: q.id }), (msg) => {
    if (msg.error) return;
    toast(`Removed: ${q.name}`);
    openLookSheet(false);
  });
});

$('lkSave').addEventListener('click', () => {
  const groups = lightGroups().map((g) => g.id).filter((g) => lk.groups.has(g));
  if (!groups.length) return toast('Pick at least one group.');
  const q = editedLook();
  if (q) {
    // Only what changed goes to the server.
    const name = $('lkName').value.trim() || q.name;
    const cmd = { type: 'editQuickLook', look: q.id };
    if (name !== q.name) cmd.name = name;
    if (groups.length !== q.groups.length || groups.some((g) => !q.groups.includes(g))) cmd.groups = groups;
    if (lk.stage || addedGroups(q).length > 0) cmd.fromStage = true;
    if (Object.keys(cmd).length === 2) return openLookSheet(false);
    return waitFor(send(cmd), (msg) => {
      if (msg.error) return;
      toast(`Saved: ${name}`);
      openLookSheet(false);
    });
  }
  const name = $('lkName').value.trim() || newLookName();
  const s = shown();
  // On the old page's Quick looks it goes on the Effects tab when it runs an effect, else Colours.
  const tab = groups.some((g) => effectOf(g, s)) ? 'effects' : 'colours';
  waitFor(send({ type: 'saveQuickLook', name, tab, groups }), (msg) => {
    if (msg.error) return;
    toast(`Saved: ${name}, on the pads`);
    openLookSheet(false);
  });
});
document.addEventListener('pointerdown', (ev) => {
  if (!lk.open || !(ev.target instanceof Element)) return;
  if (ev.target.closest('#lookSheet, #pads')) return;
  openLookSheet(false);
}, true);

// Holding a look's pad (half a second, without moving) opens it to change; the tap that ends the hold does nothing.
let lookHoldTimer = 0;
let swallowClick = false;
$('pads').addEventListener('pointerdown', (ev) => {
  swallowClick = false;
  const b = ev.target.closest('[data-look]');
  if (!b) return;
  const x = ev.clientX, y = ev.clientY;
  const done = () => {
    clearTimeout(lookHoldTimer);
    window.removeEventListener('pointermove', move);
    window.removeEventListener('pointerup', done);
    window.removeEventListener('pointercancel', done);
  };
  const move = (e) => { if (Math.hypot(e.clientX - x, e.clientY - y) > 10) done(); };
  clearTimeout(lookHoldTimer);
  lookHoldTimer = setTimeout(() => {
    done();
    swallowClick = true;
    openLookSheet(true, b.dataset.look);
  }, 500);
  window.addEventListener('pointermove', move);
  window.addEventListener('pointerup', done);
  window.addEventListener('pointercancel', done);
});
$('pads').addEventListener('click', (ev) => {
  if (!swallowClick) return;
  swallowClick = false;
  ev.stopImmediatePropagation();
}, true);
document.addEventListener('contextmenu', (ev) => {
  if (ev.target instanceof Element && ev.target.closest('#pads [data-look]')) ev.preventDefault();
});

// ---- Top bar: Fade steps through the choices; Tap sets the tempo from the last few taps ----

// The Fade and Tempo menus open under their button; a tap anywhere else closes them. Fade and Tempo always change the
// real stage (Prepare too), as on today's operator page.
const FADES = [[null, 'Auto', "each look's own"], [0, 'Instant'], [1, '1 s'], [2, '2 s'], [3, '3 s'], [5, '5 s'], [10, '10 s']];
let menuOpen = null;
function openMenu(id, button) {
  closeMenu();
  const menu = $(id);
  menu.hidden = false;
  const r = button.getBoundingClientRect();
  const w = menu.offsetWidth;
  menu.style.left = `${Math.max(8, Math.min(window.innerWidth - w - 8, r.left + r.width / 2 - w / 2))}px`;
  // Under the button, or over it when the button is in the bottom bar (Fade, Tempo and Master can be moved there).
  const below = r.bottom + 8 + menu.offsetHeight <= window.innerHeight - 8;
  menu.style.top = `${below ? r.bottom + 8 : Math.max(8, r.top - 8 - menu.offsetHeight)}px`;
  button.classList.add('open');
  menuOpen = { menu, button };
}
function closeMenu() {
  if (!menuOpen) return;
  menuOpen.menu.hidden = true;
  menuOpen.button.classList.remove('open');
  menuOpen.button.setAttribute('aria-expanded', 'false');
  menuOpen = null;
}
document.addEventListener('pointerdown', (ev) => {
  if (!menuOpen || !(ev.target instanceof Element)) return;
  if (menuOpen.menu.contains(ev.target) || menuOpen.button.contains(ev.target)) return;
  closeMenu();
}, true);

function renderFadeMenu() {
  const now = state?.fadeTime ?? null;
  setHtml($('fadeChoices'), FADES.map(([v, label, note]) =>
    `<button type="button" role="menuitemradio" aria-checked="${v === now}" class="${v === now ? 'on' : ''}" data-fade="${v === null ? 'auto' : v}">${label}${note ? `<small>${note}</small>` : ''}</button>`).join(''));
}
$('fadeBtn').addEventListener('click', () => {
  if (menuOpen?.menu === $('fadeMenu')) return closeMenu();
  renderFadeMenu();
  openMenu('fadeMenu', $('fadeBtn'));
});
$('fadeChoices').addEventListener('click', (ev) => {
  const b = ev.target.closest('button[data-fade]');
  if (!b) return;
  send({ type: 'fadeTime', value: b.dataset.fade === 'auto' ? null : Number(b.dataset.fade) });
  closeMenu();
});

const clampBpm = (v) => Math.max(40, Math.min(240, Math.round(v)));
$('tempoBtn').addEventListener('click', () => {
  if (menuOpen?.menu === $('tempoMenu')) return closeMenu();
  $('tempoField').value = String(Math.round(state?.tempo ?? 120));
  openMenu('tempoMenu', $('tempoBtn'));
});
$('tempoMenu').addEventListener('click', (ev) => {
  const b = ev.target.closest('button[data-step]');
  if (!b || !state) return;
  const now = state.tempo;
  const step = b.dataset.step;
  const bpm = clampBpm(step === 'half' ? now / 2 : step === 'double' ? now * 2 : now + Number(step));
  if ((step === 'half' && now / 2 < 40) || (step === 'double' && now * 2 > 240)) toast('The tempo goes from 40 to 240 bpm.');
  send({ type: 'tempo', bpm });
  $('tempoField').value = String(bpm);
});
$('tempoField').addEventListener('keydown', (ev) => {
  if (ev.key !== 'Enter') return;
  const v = Number($('tempoField').value);
  if (!Number.isFinite(v) || v <= 0) return toast('Type the tempo in beats per minute, 40 to 240.');
  send({ type: 'tempo', bpm: clampBpm(v) });
  closeMenu();
});
let taps = [];
$('tapBtn').addEventListener('click', () => {
  const now = performance.now();
  taps = taps.filter((t) => now - t < 2000).concat(now).slice(-6);
  if (taps.length < 3) return;
  const bpm = Math.round(60000 / ((taps[taps.length - 1] - taps[0]) / (taps.length - 1)));
  send({ type: 'tempo', bpm: Math.max(40, Math.min(240, bpm)) });
});

// ---- Arrange: this device's panels on a 12 × 8 grid (landscape only), kept on the server for the device ----
// Two layouts, Full and Simple; each is the built-in one until it is changed. The stage always shows (it carries your
// changes and Save, and the song list and faders open over it); Who, Pads and Colour can be hidden, and Who can sit in
// the top bar. A panel dropped on another goes along its nearest edge (or swaps with it); panels in the way shrink back
// or are pushed aside. Resizing moves the edge for every panel along it. Room left empty stays empty until a panel
// next to it is double-tapped.

const COLS = 12, ROWS = 8;
const PANELS = {
  stage: { name: 'Stage', sub: 'the stage, your changes and Save', min: [6, 4], hide: false },
  who: { name: 'Who', sub: 'the groups, and Faders', min: [3, 1], hide: true },
  pads: { name: 'Pads', sub: 'looks, colours and effects', min: [3, 3], hide: true },
  colour: { name: 'Colour', sub: 'the colour square', min: [3, 2], hide: true },
};
const BUILT_IN = {
  full: { stage: { x: 0, y: 0, w: 8, h: 7 }, who: { x: 0, y: 7, w: 8, h: 1 }, pads: { x: 8, y: 0, w: 4, h: 5 }, colour: { x: 8, y: 5, w: 4, h: 3 } },
  simple: { stage: { x: 0, y: 0, w: 8, h: 7 }, who: { x: 0, y: 7, w: 8, h: 1 }, pads: { x: 8, y: 0, w: 4, h: 8 }, colour: null },
};
/** Fade, Tempo (with Tap) and Master: each in the top bar (built in), the bottom bar, or hidden. */
const CONTROLS = { fade: 'Fade', tempo: 'Tempo', master: 'Master' };
const controlsOf = (a) => ({ fade: 'top', tempo: 'top', master: 'top', ...(a?.controls ?? {}) });
const ctlEl = (k) => document.querySelector(`[data-ctl="${k}"]`);
const wide = matchMedia('(orientation: landscape) and (min-width: 900px)');
const arr = { layout: { use: 'full', full: null, simple: null }, on: false, preview: null };
const panelEl = (k) => document.querySelector(`[data-panel="${k}"]`);
/** The arrangement on screen: this device's, else the built-in one. */
const arrangement = () => arr.layout[arr.layout.use] ?? BUILT_IN[arr.layout.use];
/** The arrangement to change: this device's own copy (made from the built-in one on the first change). */
function ownArrangement() {
  const use = arr.layout.use;
  if (!arr.layout[use]) arr.layout[use] = JSON.parse(JSON.stringify(BUILT_IN[use]));
  return arr.layout[use];
}

const onGrid = (q) => !!q && q !== 'top';
const apart = (p, q) => p.x >= q.x + q.w || q.x >= p.x + p.w || p.y >= q.y + q.h || q.y >= p.y + p.h;
const bigEnough = (k, p) => p.w >= PANELS[k].min[0] && p.h >= PANELS[k].min[1];
const copyOf = (a) => JSON.parse(JSON.stringify(a));
const onPage = (p) => p.x >= 0 && p.y >= 0 && p.x + p.w <= COLS && p.y + p.h <= ROWS;

/** Whether panel `k` can go at `p` in arrangement `a`: on the page, at least its smallest size, covering nothing. */
function fits(a, k, p) {
  if (!onPage(p) || !bigEnough(k, p)) return false;
  return Object.keys(PANELS).every((j) => j === k || !onGrid(a[j]) || apart(p, a[j]));
}

/** Panel `j` at `q` shrunk back from `p` (the side that keeps the most of it), or null when it would be too small. */
function cutBack(j, q, p) {
  const tries = [
    { ...q, h: p.y - q.y },
    { ...q, y: p.y + p.h, h: q.y + q.h - (p.y + p.h) },
    { ...q, w: p.x - q.x },
    { ...q, x: p.x + p.w, w: q.x + q.w - (p.x + p.w) },
  ].filter((c) => c.w > 0 && c.h > 0 && bigEnough(j, c) && apart(c, p));
  tries.sort((m, n) => n.w * n.h - m.w * m.h);
  return tries[0] ?? null;
}

/**
 * The places panel `j` (now at `q`) could take so it no longer covers `p`, best first: shrunk back from `p`, pushed
 * aside (to whichever side is nearer, narrowed at the page's edge if need be), or into `old`, the place the moved panel
 * came from. One `p` mostly covers tries `old` first.
 */
function waysOut(j, q, p, old) {
  const ox = Math.min(q.x + q.w, p.x + p.w) - Math.max(q.x, p.x);
  const oy = Math.min(q.y + q.h, p.y + p.h) - Math.max(q.y, p.y);
  const mostly = ox * oy * 2 >= q.w * q.h;
  const swap = onGrid(old) ? [{ ...old }] : [];
  const cut = cutBack(j, q, p);
  const right = p.x + p.w, left = p.x - q.w, down = p.y + p.h, up = p.y - q.h;
  const pushes = [
    { ...q, x: right, w: Math.min(q.w, COLS - right) },
    { ...q, x: Math.max(0, left), w: Math.min(q.w, p.x) },
    { ...q, y: down, h: Math.min(q.h, ROWS - down) },
    { ...q, y: Math.max(0, up), h: Math.min(q.h, p.y) },
  ].sort((m, n) => Math.abs(m.x - q.x) + Math.abs(m.y - q.y) - (Math.abs(n.x - q.x) + Math.abs(n.y - q.y)));
  const all = mostly ? [...swap, ...(cut ? [cut] : []), ...pushes] : [...(cut ? [cut] : []), ...pushes, ...swap];
  return all.filter((c) => c.w > 0 && c.h > 0 && onPage(c) && bigEnough(j, c) && apart(c, p));
}

/**
 * Moves every panel that covers `k` out of its way (see waysOut), and then any panel those cover, never moving a panel
 * already settled. Changes `a` and `fixed`; false when there is no way.
 */
function settle(a, k, old, fixed, depth = 0) {
  if (depth > 5) return false;
  for (const j of Object.keys(PANELS)) {
    const q = a[j];
    if (fixed.has(j) || !onGrid(q) || apart(a[k], q)) continue;
    let ok = false;
    for (const c of waysOut(j, q, a[k], old)) {
      if ([...fixed].some((f) => onGrid(a[f]) && !apart(c, a[f]))) continue;
      const saved = copyOf(a), had = new Set(fixed);
      a[j] = c;
      fixed.add(j);
      if (settle(a, j, null, fixed, depth + 1)) { ok = true; break; }
      for (const key of Object.keys(saved)) a[key] = saved[key];
      fixed.clear();
      for (const f of had) fixed.add(f);
    }
    if (!ok) return false;
  }
  return true;
}

/**
 * Moves the grid line at column `x0` to `x1` and the one at row `y0` to `y1`, for every panel along them (as between
 * split panes): edges on the line move with it, so neighbours grow by what one gives up. Null when a panel would get
 * smaller than it may be, or a line would leave the page. Lines step back towards where they were until it fits.
 */
function moveEdges(base, x0, x1, y0, y1) {
  for (let xs = x1, ys = y1; ; ) {
    const a = copyOf(base);
    let ok = xs > 0 && xs <= COLS && ys > 0 && ys <= ROWS;
    for (const n of Object.keys(PANELS)) {
      const q = a[n];
      if (!ok || !onGrid(q)) continue;
      let left = q.x, right = q.x + q.w, top = q.y, bottom = q.y + q.h;
      if (x0 < COLS) { if (right === x0) right = xs; if (left === x0) left = xs; }
      if (y0 < ROWS) { if (bottom === y0) bottom = ys; if (top === y0) top = ys; }
      a[n] = { x: left, y: top, w: right - left, h: bottom - top };
      if (!bigEnough(n, a[n]) || !onPage(a[n])) ok = false;
    }
    if (ok && Object.keys(PANELS).every((n) => !onGrid(a[n]) || fits(a, n, a[n]))) return a;
    if (xs === x0 && ys === y0) return null;
    if (xs !== x0) xs += Math.sign(x0 - xs);
    if (ys !== y0) ys += Math.sign(y0 - ys);
  }
}

/**
 * Where panel `k` goes when the finger is over another panel at grid point (cx, cy): along that panel's nearest edge,
 * as wide (or as tall) as it, keeping k's own height (or width) where the other can spare it; else in its place (a
 * swap). Null when the finger is over k itself or over nothing.
 */
function dropOn(base, k, cx, cy) {
  const j = Object.keys(PANELS).find((n) => n !== k && onGrid(base[n]) &&
    cx >= base[n].x && cx < base[n].x + base[n].w && cy >= base[n].y && cy < base[n].y + base[n].h);
  if (!j) return null;
  const q = base[j], f = base[k];
  const [kw, kh] = PANELS[k].min, [jw, jh] = PANELS[j].min;
  const fx = (cx - q.x) / q.w, fy = (cy - q.y) / q.h;
  const edge = [['top', fy], ['bottom', 1 - fy], ['left', fx], ['right', 1 - fx]].sort((m, n) => m[1] - n[1])[0][0];
  const ownH = onGrid(f) ? f.h : kh, ownW = onGrid(f) ? f.w : kw;
  if (edge === 'top' || edge === 'bottom') {
    const h = Math.max(kh, Math.min(ownH, q.h - jh));
    if (q.h - h < jh || q.w < kw) return { ...q };
    return { x: q.x, w: q.w, h, y: edge === 'top' ? q.y : q.y + q.h - h };
  }
  const w = Math.max(kw, Math.min(ownW, q.w - jw));
  if (q.w - w < jw || q.h < kh) return { ...q };
  return { y: q.y, h: q.h, w, x: edge === 'left' ? q.x : q.x + q.w - w };
}

/** `base` with panel `k` at `place` (a grid place, or 'top' for Who), the others out of its way; null when they can't be. */
function resolve(base, k, place) {
  const a = copyOf(base);
  const old = base[k];
  a[k] = place;
  if (place === 'top') return a;
  if (!onPage(place) || !bigEnough(k, place)) return null;
  if (!settle(a, k, old, new Set([k]))) return null;
  for (const j of Object.keys(PANELS)) if (onGrid(a[j]) && !fits(a, j, a[j])) return null;
  return a;
}

/** Panel `k` grown into the empty room around it (double-tap): taller first, then wider, as far as it goes. */
function growInto(a, k) {
  for (let grew = true; grew; ) {
    grew = false;
    const p = a[k];
    const c = [{ ...p, h: p.h + 1 }, { ...p, y: p.y - 1, h: p.h + 1 }, { ...p, w: p.w + 1 }, { ...p, x: p.x - 1, w: p.w + 1 }]
      .find((c) => fits(a, k, c));
    if (c) { a[k] = c; grew = true; }
  }
  return a;
}

/** Makes `a` this device's arrangement now, shows it and keeps it. */
function commitArrangement(a) {
  arr.layout[arr.layout.use] = a;
  placePanels();
  savePanels();
}

function placePanels() {
  const on = wide.matches;
  document.body.classList.toggle('placed', on);
  const a = arr.preview ?? arrangement();
  for (const k of Object.keys(PANELS)) {
    const el = panelEl(k), p = a[k];
    el.classList.toggle('off', on && !p);
    el.style.gridColumn = on && onGrid(p) ? `${p.x + 1} / span ${p.w}` : '';
    el.style.gridRow = on && onGrid(p) ? `${p.y + 2} / span ${p.h}` : '';
  }
  // Who in the top bar: its group buttons in the bar's free middle (and back under the stage otherwise).
  const who = panelEl('who');
  const docked = on && a.who === 'top';
  who.classList.toggle('docked', docked);
  document.querySelector('.top').classList.toggle('has-who', docked);
  if (docked && who.parentElement !== document.querySelector('.top')) $('tlNote').after(who);
  if (!docked && who.parentElement !== document.querySelector('.left')) document.querySelector('.left').append(who);
  // Fade, Tempo and Master, in this order, before Live / Prepare in the top bar or before the steps in the bottom bar.
  const spots = controlsOf(on ? a : null);
  const liveSeg = document.querySelector('.top > .seg');
  for (const k of Object.keys(CONTROLS)) {
    const el = ctlEl(k);
    const spot = spots[k];
    el.classList.toggle('off', spot === 'hidden');
    if (spot === 'bottom') $('steps').before(el);
    else liveSeg.before(el);
  }
  if (!on && arr.on) arrange(false);
  renderArrange();
}
wide.addEventListener('change', placePanels);

let panelsSave = 0;
function savePanels() {
  clearTimeout(panelsSave);
  panelsSave = setTimeout(async () => {
    try {
      const res = await fetch('/api/panels', { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify(arr.layout) });
      if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? res.statusText);
    } catch (err) {
      toast(`The layout wasn't kept: ${err.message}`);
    }
  }, 300);
}

async function loadPanels() {
  try {
    const res = await fetch('/api/panels');
    if (res.ok) arr.layout = await res.json();
  } catch {
    // Not reached: the built-in layout, as before.
  }
  placePanels();
}

function arrange(on) {
  arr.on = on && wide.matches;
  document.body.classList.toggle('arranging', arr.on);
  $('arrBar').hidden = !arr.on;
  $('arrTray').hidden = !arr.on;
  if (arr.on) {
    openSongs(false);
    openFaders(false);
    if (lk.open) openLookSheet(false);
    closeMenu();
  }
  for (const k of Object.keys(PANELS)) {
    const el = panelEl(k);
    el.querySelector(':scope > .arr-cover')?.remove();
    if (!arr.on) continue;
    const c = document.createElement('div');
    c.className = 'arr-cover';
    c.dataset.cover = k;
    c.innerHTML = `<span class="title">${esc(PANELS[k].name)}</span><span class="sub">${esc(PANELS[k].sub)}</span>` +
      (PANELS[k].hide ? '<button class="btn arr-hide" type="button" data-hide="1">Hide</button>' : '') +
      `<span class="arr-size" data-size="1" aria-label="Drag to resize ${esc(PANELS[k].name)}"></span>`;
    el.append(c);
  }
  for (const k of Object.keys(CONTROLS)) {
    const el = ctlEl(k);
    el.querySelector(':scope > .arr-cover')?.remove();
    if (!arr.on) continue;
    const c = document.createElement('div');
    c.className = 'arr-cover ctl-cover';
    c.dataset.ctl = k;
    c.innerHTML = `<span class="title">${esc(CONTROLS[k])}</span>`;
    el.append(c);
  }
  renderArrange();
}

function renderArrange() {
  if (!arr.on) return;
  for (const b of $('arrUse').querySelectorAll('button')) {
    const on = b.dataset.use === arr.layout.use;
    b.classList.toggle('on', on);
    b.setAttribute('aria-checked', String(on));
  }
  $('arrReset').disabled = !arr.layout[arr.layout.use];
  const a = arrangement();
  const hidden = Object.keys(PANELS).filter((k) => !a[k]);
  const spots = controlsOf(a);
  const hiddenCtl = Object.keys(CONTROLS).filter((k) => spots[k] === 'hidden');
  setHtml($('arrHidden'), hidden.length || hiddenCtl.length
    ? hidden.map((k) => `<button class="btn" type="button" data-show="${k}">${esc(PANELS[k].name)}</button>`).join('') +
      hiddenCtl.map((k) => `<button class="btn" type="button" data-showctl="${k}">${esc(CONTROLS[k])}</button>`).join('')
    : '<span class="sub">none</span>');
}

/** Puts a hidden panel back where the built-in layout has it (the others make room), else wherever it can go. */
function showPanel(k) {
  const a = ownArrangement();
  const [w, h] = PANELS[k].min;
  let next = resolve(a, k, { ...BUILT_IN.full[k] });
  for (let y = 0; !next && y + h <= ROWS; y++) for (let x = 0; !next && x + w <= COLS; x++) next = resolve(a, k, { x, y, w, h });
  if (!next) return toast('No room: make a panel smaller first.');
  commitArrangement(next);
}

/** The grid's cell pitch on screen, from the bars around it. */
function gridPitch() {
  const top = document.querySelector('.top').getBoundingClientRect();
  const bottom = document.querySelector('.bottom').getBoundingClientRect();
  const gap = parseFloat(getComputedStyle(document.querySelector('.page')).rowGap) || 10;
  const height = bottom.top - top.bottom - 2 * gap;
  return { col: (top.width + gap) / COLS, row: (height + gap) / ROWS, top: top.bottom + gap, left: top.left };
}

// Dragging a cover moves its panel; dragging its corner resizes it. Both snap to the grid; the others make room as the
// finger moves (from where they were when the drag began), and grow into any room left when it lifts. Who dragged onto
// the top bar sits there; dragged back down, it goes where the finger is.
let drag = null;
let ctlDrag = null;
/** The last tap on a panel's cover, for double-tap. */
let lastTap = null;
/** Where a control dropped at y goes: the bar under the finger, else hidden. */
function spotAt(y) {
  const top = document.querySelector('.top').getBoundingClientRect();
  const bottom = document.querySelector('.bottom').getBoundingClientRect();
  return y <= top.bottom ? 'top' : y >= bottom.top ? 'bottom' : 'hidden';
}
document.addEventListener('pointerdown', (ev) => {
  const cover = arr.on && ev.target.closest('.arr-cover');
  if (!cover || ev.target.closest('[data-hide]')) return;
  ev.preventDefault();
  if (cover.dataset.ctl) {
    ctlDrag = { k: cover.dataset.ctl, cover, x0: ev.clientX, y0: ev.clientY, spot: null };
    cover.setPointerCapture(ev.pointerId);
    cover.classList.add('moving');
    return;
  }
  const k = cover.dataset.cover;
  const now = Date.now();
  if (lastTap && lastTap.k === k && now - lastTap.at < 400 && onGrid(ownArrangement()[k])) {
    lastTap = null;
    const grown = growInto(copyOf(ownArrangement()), k);
    if (JSON.stringify(grown) === JSON.stringify(ownArrangement())) toast('No empty room next to it.');
    else commitArrangement(grown);
    return;
  }
  lastTap = { k, at: now };
  const base = copyOf(ownArrangement());
  drag = { k, cover, size: !!ev.target.closest('[data-size]') && onGrid(base[k]), x0: ev.clientX, y0: ev.clientY, base, pitch: gridPitch() };
  cover.setPointerCapture(ev.pointerId);
  cover.classList.add('moving');
});
document.addEventListener('pointermove', (ev) => {
  if (ctlDrag) {
    ctlEl(ctlDrag.k).style.transform = `translate(${ev.clientX - ctlDrag.x0}px, ${ev.clientY - ctlDrag.y0}px)`;
    ctlDrag.spot = spotAt(ev.clientY);
    document.querySelector('.top').classList.toggle('dock-here', ctlDrag.spot === 'top');
    document.querySelector('.bottom').classList.toggle('dock-here', ctlDrag.spot === 'bottom');
    return;
  }
  if (!drag) return;
  const { k, base, pitch } = drag;
  const f = base[k];
  const top = document.querySelector('.top').getBoundingClientRect();
  let place;
  if (k === 'who' && ev.clientY < top.bottom) {
    place = 'top';
  } else if (!onGrid(f)) {
    // Who coming down from the top bar: its smallest size, at the finger.
    const [w, h] = PANELS[k].min;
    const x = Math.floor((ev.clientX - top.left) / pitch.col) - 1;
    const y = Math.floor((ev.clientY - pitch.top) / pitch.row);
    place = { x: Math.min(COLS - w, Math.max(0, x)), y: Math.min(ROWS - h, Math.max(0, y)), w: Math.max(w, 4), h };
    if (place.x + place.w > COLS) place.x = COLS - place.w;
  } else {
    const dx = Math.round((ev.clientX - drag.x0) / pitch.col);
    const dy = Math.round((ev.clientY - drag.y0) / pitch.row);
    if (drag.size) {
      const next = moveEdges(base, f.x + f.w, f.x + f.w + dx, f.y + f.h, f.y + f.h + dy);
      if (next && JSON.stringify(next) !== JSON.stringify(arr.preview ?? base)) {
        arr.preview = next;
        lastTap = null;
        placePanels();
      }
      return;
    }
    place = dropOn(base, k, (ev.clientX - pitch.left) / pitch.col, (ev.clientY - pitch.top) / pitch.row) ??
        { x: Math.min(COLS - f.w, Math.max(0, f.x + dx)), y: Math.min(ROWS - f.h, Math.max(0, f.y + dy)), w: f.w, h: f.h };
  }
  const next = resolve(base, k, place);
  document.querySelector('.top').classList.toggle('dock-here', place === 'top');
  if (!next || JSON.stringify(next) === JSON.stringify(arr.preview ?? base)) return;
  arr.preview = next;
  lastTap = null;
  placePanels();
});
const endDrag = () => {
  if (ctlDrag) {
    const { k, cover, spot } = ctlDrag;
    ctlDrag = null;
    cover.classList.remove('moving');
    ctlEl(k).style.transform = '';
    document.querySelector('.top').classList.remove('dock-here');
    document.querySelector('.bottom').classList.remove('dock-here');
    if (spot && spot !== controlsOf(arrangement())[k]) moveControl(k, spot);
    return;
  }
  if (!drag) return;
  drag.cover.classList.remove('moving');
  document.querySelector('.top').classList.remove('dock-here');
  const next = arr.preview;
  arr.preview = null;
  drag = null;
  if (next) commitArrangement(next);
};
document.addEventListener('pointerup', endDrag);
document.addEventListener('pointercancel', endDrag);

document.addEventListener('click', (ev) => {
  if (!arr.on) return;
  const hide = ev.target.closest('.arr-cover [data-hide]');
  if (hide) {
    const a = copyOf(ownArrangement());
    a[hide.closest('.arr-cover').dataset.cover] = null;
    commitArrangement(a);
  }
});
$('arrHidden').addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-show]');
  if (b) showPanel(b.dataset.show);
  const c = ev.target.closest('[data-showctl]');
  if (c) moveControl(c.dataset.showctl, 'top');
});

/** Puts Fade, Tempo or Master in the top bar, the bottom bar, or hides it. */
function moveControl(k, spot) {
  const a = copyOf(ownArrangement());
  a.controls = { ...controlsOf(a), [k]: spot };
  commitArrangement(a);
}
$('arrUse').addEventListener('click', (ev) => {
  const b = ev.target.closest('[data-use]');
  if (!b || b.dataset.use === arr.layout.use) return;
  arr.layout.use = b.dataset.use;
  placePanels();
  savePanels();
});
$('arrReset').addEventListener('click', () => {
  arr.layout[arr.layout.use] = null;
  placePanels();
  savePanels();
  toast(`${arr.layout.use === 'full' ? 'Full' : 'Simple'} is back as it came.`);
});
$('arrangeBtn').addEventListener('click', () => arrange(true));
$('arrDone').addEventListener('click', () => arrange(false));
loadPanels();

// ---- The stage, as the audience sees it (light beams from each fixture); the draft while preparing ----

const NO_VISUAL = new Uint8Array(0);
const canvas = $('stage');
const ctx = canvas.getContext('2d');
function drawStage() {
  if (!layout) return;
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth, h = canvas.clientHeight;
  if (canvas.width !== Math.round(w * dpr) || canvas.height !== Math.round(h * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const s = shown();
  drawStagePicture(ctx, w, h, layout, prep.on ? prep.visual ?? NO_VISUAL : visual, (g) => s?.groups?.[g]?.level ?? 0, { view: 'front' });
  const off = !prep.on && state?.look === 'blackout';
  ctx.font = "600 10px 'Inter Tight', Inter, system-ui, sans-serif";
  if ('letterSpacing' in ctx) ctx.letterSpacing = '0.9px';
  ctx.fillStyle = prep.on ? '#b9a6ff' : off ? '#ff9a9a' : '#8a8f9c';
  ctx.textAlign = 'right';
  ctx.textBaseline = 'bottom';
  ctx.fillText(prep.on ? 'DRAFT · NOT ON STAGE' : off ? 'OFF' : 'LIVE', w - 10, h - 8);
  if ('letterSpacing' in ctx) ctx.letterSpacing = '0px';
  if (!prep.on) drawPicks(w, h);
}

/** Each light's place in the picture (w by h): its body, grown to at least 44 px each way for a finger. */
function lightSpots(w, h) {
  return (layout?.fixtures ?? []).filter((f) => groupOfFixture(f.id)).map((f) => {
    const p = frontPlacement(f, hangsOf(f), w, h);
    const cx = p.left + p.width / 2, cy = p.top + p.height / 2;
    const hw = Math.max(22, p.width / 2 + 4), hh = Math.max(22, p.height / 2 + 4);
    return { f, p, cx, cy, x0: cx - hw, x1: cx + hw, y0: cy - hh, y1: cy + hh };
  });
}

/** Outlines round the picked lights (and dots on picked segments), an amber dot on every held light. */
function drawPicks(w, h) {
  const held = new Set((state?.held ?? []).map((x) => x.fixture));
  if (!pickCount() && !held.size) return;
  for (const { f, p } of lightSpots(w, h)) {
    const box = { x: p.left - 4, y: p.top - 4, w: p.width + 8, h: p.height + 8 };
    if (picked.has(f.id) || segs.fixture === f.id) {
      ctx.strokeStyle = 'rgba(236, 238, 243, 0.85)';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(box.x, box.y, box.w, box.h, 5);
      ctx.stroke();
    }
    if (segs.fixture === f.id) {
      for (const s of p.segments) {
        ctx.beginPath();
        ctx.arc(s.x, s.y, 4, 0, Math.PI * 2);
        ctx.fillStyle = segs.picked.has(s.segment) ? 'rgba(236, 238, 243, 0.95)' : 'rgba(0, 0, 0, 0.55)';
        ctx.fill();
        ctx.strokeStyle = 'rgba(236, 238, 243, 0.85)';
        ctx.lineWidth = 1;
        ctx.stroke();
      }
    }
    if (held.has(f.id)) {
      ctx.beginPath();
      ctx.arc(box.x + box.w, box.y, 4, 0, Math.PI * 2);
      ctx.fillStyle = '#e8b04a';
      ctx.fill();
    }
  }
}

// A tap on a light picks it (again: unpicks it; a picked bar tapped again picks the segment under the finger instead).
canvas.addEventListener('click', (ev) => {
  if (!layout || !state) return;
  const r = canvas.getBoundingClientRect();
  const x = ev.clientX - r.left, y = ev.clientY - r.top;
  const hits = lightSpots(r.width, r.height).filter((s) => x >= s.x0 && x <= s.x1 && y >= s.y0 && y <= s.y1);
  if (!hits.length) return;
  if (!singleLightsOk()) return toast('Single lights are switched off in Settings.');
  if (prep.on) return toast('Single lights work on the live stage only.');
  hits.sort((m, n) => Math.hypot(m.cx - x, m.cy - y) - Math.hypot(n.cx - x, n.cy - y));
  const { f, p } = hits[0];
  const nearestSeg = () => p.segments.reduce((best, s) => (Math.hypot(s.x - x, s.y - y) < Math.hypot(best.x - x, best.y - y) ? s : best)).segment;
  if (segs.fixture === f.id) {
    const k = nearestSeg();
    if (segs.picked.has(k)) segs.picked.delete(k);
    else segs.picked.add(k);
    if (!segs.picked.size) segs.fixture = null;
  } else if (picked.has(f.id) && p.segments.length > 1) {
    picked.delete(f.id);
    segs.fixture = f.id;
    segs.picked = new Set([nearestSeg()]);
    toast(`${f.name}: tap its parts to pick them one by one.`);
  } else {
    togglePick(f.id);
    return;
  }
  puck = null;
  render();
  drawStage();
});
new ResizeObserver(() => drawStage()).observe(canvas);

connect();
