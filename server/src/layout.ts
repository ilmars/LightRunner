// What the operator page needs to draw its buttons and mini visualiser.

import { SAFE_LIGHT, SECTION_NAMES, canRecolour, findProfile, fixtureShape, groupIsWhiteOnly, groupLightType, groupSegments, keptOf, newSongLookOf, paletteEntryOf, placeOf, presetUsers, presetsUsingPaletteEntry, resolveColour, resolveEffect, sectionsOf, serviceRows } from '../../packages/shared/src/index.ts';
import type { ColourSquare, ChannelRole, FixtureShape, GroupKind, Hangs, LiveEffectLayer, Palette, PaletteColour, Preset, QuickTab, SectionKind, ServiceRow, Show } from '../../packages/shared/src/index.ts';
import { planChannels } from '../../packages/engine/src/index.ts';
import { keyLabel, keyPlace, keyShort } from './keynames.ts';

export interface OperatorLook {
  id: string;
  name: string;
  swatch: string | null;
  section: string | null;
  /** Beats per minute the look sets when it starts; null = the default (120). */
  tempo: number | null;
  /** The timeline the song starts with it (an id in the layout's `timelines`), or null. */
  timeline: string | null;
  /** The song's own colour square, or null (it uses the layout's `square`). */
  square: ColourSquare | null;
  /** Colour this look gives each operator group (same order as `groups`); null = left alone (always for smoke groups). */
  colours: (string | null)[];
  /** Level this look gives each operator group (same order as `groups`); null = no level of its own (always for smoke groups). */
  levels: (number | null)[];
  /** What this look gives each operator group (same order as `groups`); null = not set (always for smoke groups). */
  entries: (OperatorEntry | null)[];
}

/** One group's colour in a look, with what the editor needs to show it. */
export interface OperatorEntry {
  preset: string;
  /** The preset's name ("Custom" for an Any colour pick). */
  name: string;
  /** The same colour as the look's `colours` entry for this group. */
  swatch: string;
  light: LiveLight | null;
  /** When the preset is an effect: its settings, colours as plain colours. */
  effect: LiveEffectLayer | null;
}

export interface OperatorGroup {
  id: string;
  name: string;
  /** A smoke group is a smoke or haze machine: a level and Puff, no colour and no Flash. */
  kind: GroupKind;
  /** True when no fixture in the group can make colour, so the colour picker has nothing to do. */
  whiteOnly: boolean;
  /**
   * The colour temperatures the group's lights can make (their CCT channels' range, widest of them), for the warm-to-cool
   * strip's numbers; null when none of its lights has a CCT channel.
   */
  kelvin: { min: number; max: number } | null;
  /** The group's light type (`groupLightType`: its colour channels, "red,green,blue" for RGB), null with no lights yet. Groups of one type share new colours. */
  lightType: string | null;
  /** Which extra channels some fixture in the group has, for the White, Amber and UV sliders. */
  extras: { white: boolean; amber: boolean; uv: boolean };
  /** The length of the group's line: the segments of all its fixtures. */
  segments: number;
  presets: OperatorPreset[];
  /**
   * The group's hidden presets (an Any colour Save kept, a copy an edit in Prepare left on stage), never listed as colours:
   * only so the page can show one the stage runs by its name and colour.
   */
  hidden: OperatorHidden[];
}

export interface OperatorHidden {
  id: string;
  name: string;
  swatch: string | null;
  light: LiveLight | null;
  effect: LiveEffectLayer | null;
}

export interface OperatorPreset {
  id: string;
  name: string;
  swatch: string | null;
  /** The running-order items and quick looks that use the colour, for the editor. */
  usedBy: string[];
  /** False for Off and multi-layer presets, which the editor can rename but not recolour. */
  canRecolour: boolean;
  /** The brightness of a plain colour (its layer's intensity, 0 to 1); null for an effect or a preset of several layers. */
  level: number | null;
  /** The preset's own fade time in seconds. */
  fade: number;
  /**
   * When the colour points to a palette entry: how many groups have a colour pointing to it, and the running-order
   * items and quick looks that use any of them (what a shared colour change reaches); null otherwise.
   */
  shared: { groups: number; usedBy: string[] } | null;
  /**
   * The preset as an Any colour pick would make it: its top layer's colour,
   * white, amber and UV, scaled by the layer's intensity (null if it has no layers, or is an effect).
   */
  light: LiveLight | null;
  /**
   * A plain colour's own #rrggbb, before its brightness (`light` has it scaled), so the colour editor shows exactly
   * the colour that was typed or picked; null for an effect.
   */
  colour: string | null;
  /** When the preset is an effect: its settings, colours as plain colours (as groupEffect takes them). */
  effect: LiveEffectLayer | null;
}

/** A light as an Any colour pick would make it: #rrggbb and white, amber and UV 0..1, intensity included. */
export interface LiveLight {
  hex: string;
  white: number;
  amber: number;
  uv: number;
}

export interface OperatorLayout {
  show: string;
  looks: OperatorLook[];
  /** The looks of the service, in order. The first is usually Basic lights. */
  runningOrder: OperatorLook[];
  /**
   * The running order as the page draws it: each look once, in order, with the loaded service's headers, verses and
   * other items without a look between them. Look rows name a look of `runningOrder` by id.
   */
  rows: ServiceRow[];
  /** The loaded planning service's name and first start time (as the planner writes it), when one is loaded. */
  service?: { title: string; start: string; place: string };
  /**
   * Whether loading a service from the planning service is switched on (Settings), so the page knows whether to offer Load service.
   * While on: the name of the look new songs get a copy of (when there is one), and the remembered looks that are not in the
   * running order now (a song's look from last month), for the menu that gives a song another look.
   */
  planning?: { enabled: boolean; newSongLook?: string; remembered?: { id: string; name: string }[] };
  /** Looks kept close at hand for the Quick looks tabs: with the tab, and the ids of the (light) groups each one sets. */
  quickLooks: (OperatorLook & { tab: QuickTab; groups: string[] })[];
  /** Id of the safe look (Basic lights), or null when the show has none. */
  basicLights: string | null;
  /** The show's colour square for songs without their own, or null (the page makes one from the groups' colours). */
  square: ColourSquare | null;
  /** The effect library, colours as plain colours: favourites go on the pads, the rest under More. */
  effects: { id: string; name: string; favourite: boolean; songColours: boolean; layer: LiveEffectLayer }[];
  /** The kept rows (a load never replaces them), Basic lights left out: it always stays. */
  kept: string[];
  /** Running-order items Next passes over: the kept rows while Planning is on and a service is loaded. */
  skip: string[];
  /** Running-order items that are looks of the loaded service's items: the next load replaces them, so they can't be kept. */
  fromPlan: string[];
  groups: OperatorGroup[];
  /** The engine's own Basic light (a group Basic lights doesn't list), as an Any colour pick would make it. */
  basicLight: LiveLight;
  /** The colour pages draw for the built-in Basic light. */
  basicSwatch: string;
  /**
   * In the same order as the bytes of each visualiser frame: 3 bytes per segment,
   * `segments` of them for each fixture. `reversed` fixtures run backwards along a group's line.
   */
  fixtures: {
    id: string; name: string; x: number; y: number; w: number | null; h: number | null; segments: number; reversed: boolean;
    /** How it is drawn, worked out (a fixture in a smoke group is a cloud); `angle` and `reach` as the show has them, or null. */
    shape: FixtureShape; angle: number | null; reach: number | null;
    /** Dots and Panel: how the lamps or blocks are placed, how many to a row, and whether every second row runs back. */
    layout: string | null; perRow: number | null; snake: boolean;
    /** How many LEDs its type really has (spread over its segments), or null when the type doesn't say. */
    leds: number | null;
    /** Where it hangs (the stage view from the audience), or null when the show doesn't say: the page guesses from the plan. */
    hangs: Hangs | null;
  }[];
  /** Fixture ids of each group, for tapping a group on the mini visualiser. */
  members: Record<string, string[]>;
  /** The show's timelines, for a song to start one (Edit list): id, name, and whether it loops. */
  timelines: { id: string; name: string; loop: boolean }[];
  manualForOperators: boolean;
  /** Who to call when the lights have a problem (Settings), or null when nobody is set. */
  contact: { name?: string; phone?: string } | null;
  /**
   * Controller keys: whether the server can use MIDI controllers at all, and the key of each song and quick
   * look (by look id): its place on the controller ("pad 1,3") and its whole name ("APC mini mk2 · pad 1,3").
   */
  keys: { midi: boolean; connected: number; songs: Record<string, KeyName>; quickLooks: Record<string, KeyName> };
  /**
   * The loaded service's songs, by song look id: their sections in the order they first appear (each with its own
   * look, which is in `looks`, or null while it plays the song's), and the facts for planning the lights. Empty
   * while Planning is off or no service is loaded.
   */
  songs: Record<string, OperatorSong>;
}

export interface OperatorSong {
  sections: { kind: SectionKind; name: string; look: string | null }[];
  key: string | null;
  tempo: number | null;
  timeSignature: string | null;
  artist: string | null;
  notes: string | null;
  /** Chord names per section, once it is known where the song library keeps them; null until then. */
  chords: Record<SectionKind, string[]> | null;
}

export interface KeyName {
  place: string;
  /** The place shortened for a small chip ("1,3"). */
  short: string;
  name: string;
}

/** The widest colour-temperature range of the CCT channels of these fixtures (2700–6500 K where a channel doesn't say), or null. */
function kelvinRange(show: Show, fixtures: readonly string[]): { min: number; max: number } | null {
  let min = Infinity, max = -Infinity;
  for (const id of fixtures) {
    const fixture = show.fixtures.find((f) => f.id === id);
    const profile = fixture ? findProfile(show, fixture.profile) : undefined;
    for (const ch of profile?.channels ?? []) {
      if (ch.role !== 'cct') continue;
      min = Math.min(min, ch.kelvin?.min ?? 2700);
      max = Math.max(max, ch.kelvin?.max ?? 6500);
    }
  }
  return min < max ? { min, max } : null;
}

/** The layout's `planning`: off is only `{ enabled: false }`. */
function planningOf(show: Show): NonNullable<OperatorLayout['planning']> {
  if (!show.settings.planning?.enabled) return { enabled: false };
  const nameOf = (id: string) => show.looks.find((l) => l.id === id)?.name;
  const forNew = newSongLookOf(show);
  const order = new Set(show.operator.runningOrder);
  const remembered: { id: string; name: string }[] = [];
  for (const id of new Set(Object.values(show.operator.remembered ?? {}))) {
    const name = nameOf(id);
    if (name !== undefined && !order.has(id) && id !== show.operator.safeLook) remembered.push({ id, name });
  }
  return { enabled: true, ...(forNew !== undefined ? { newSongLook: nameOf(forNew)! } : {}), remembered };
}

/** `midi`: the server has MIDI support (the add-on loaded), so keys can be assigned; `connected`: controllers listened to now. */
export function operatorLayout(show: Show, fixtureOrder: string[], midi = false, connected = 0): OperatorLayout {
  const lookIds = show.operator.looks.length ? show.operator.looks : show.looks.map((l) => l.id);
  const groupIds = show.operator.groups.length ? show.operator.groups : show.groups.map((g) => g.id);
  const byId = new Map(show.fixtures.map((f) => [f.id, f]));
  const presetById = new Map(show.presets.map((p) => [p.id, p]));

  const smoke = new Set(show.groups.filter((g) => g.kind === 'smoke').map((g) => g.id));
  const palettes = new Map<string, Palette>(show.palettes.map((p) => [p.id, p]));

  const describe = (id: string): OperatorLook[] => {
    const l = show.looks.find((x) => x.id === id);
    if (!l) return [];
    // A look never sets a smoke group, even one an import listed.
    const picked = groupIds.map((gid) => (smoke.has(gid) ? undefined : l.groups.find((e) => e.group === gid)));
    const colours = picked.map((entry) => {
      const preset = entry ? presetById.get(entry.preset) : undefined;
      if (!preset) return null;
      const lit = preset.layers.some((layer) => layer.intensity > 0);
      return lit ? preset.swatch ?? '#888888' : '#000000';
    });
    const levels = picked.map((entry) => entry?.level ?? null);
    const entries = picked.map((entry, k): OperatorEntry | null => {
      const preset = entry ? presetById.get(entry.preset) : undefined;
      if (!entry || !preset) return null;
      return { preset: preset.id, name: preset.name, swatch: colours[k]!, light: presetLight(preset, palettes), effect: presetEffect(preset, palettes) };
    });
    return [{ id: l.id, name: l.name, swatch: l.swatch ?? null, section: l.section ?? null, tempo: l.tempo ?? null, timeline: l.timeline && show.timelines.some((t) => t.id === l.timeline) ? l.timeline : null, square: l.square ?? null, colours, levels, entries }];
  };

  const hasRole = (fixtureId: string, roles: ChannelRole[]): boolean => {
    const f = byId.get(fixtureId);
    const profile = f ? findProfile(show, f.profile) : undefined;
    return !!profile?.channels.some((c) => roles.includes(c.role));
  };

  // With Planning switched off the show keeps the loaded service, but the running order shows as plain looks.
  const planning = !!show.settings.planning?.enabled;
  const songs = planning ? songsOf(show) : {};
  // Section looks are never rows, but the page draws their dots and starts them.
  const sectionLooks = Object.values(songs).flatMap((s) => s.sections.flatMap((x) => (x.look !== null && !lookIds.includes(x.look) ? [x.look] : [])));

  return {
    show: show.name,
    looks: [...lookIds, ...sectionLooks].flatMap(describe),
    runningOrder: show.operator.runningOrder.flatMap(describe),
    rows: planning ? serviceRows(show) : show.operator.runningOrder.map((look) => ({ kind: 'look' as const, look, header: false })),
    ...(planning && show.operator.service ? { service: { title: show.operator.service.title, start: show.operator.service.start, place: placeOf(show.operator.service.title) } } : {}),
    planning: planningOf(show),
    quickLooks: show.operator.quickLooks.flatMap((q) => describe(q.look).map((l) => ({
      ...l, tab: q.tab, groups: groupIds.filter((gid, k) => !smoke.has(gid) && l.entries[k] !== null),
    }))),
    basicLights: show.operator.safeLook ?? null,
    square: show.operator.square ?? null,
    effects: show.effects.map((e) => ({
      id: e.id, name: e.name, favourite: e.favourite, songColours: e.songColours,
      layer: resolveEffect(e.layer, palettes),
    })),
    kept: keptOf(show),
    skip: planning && show.operator.service ? keptOf(show) : [],
    fromPlan: [...new Set((show.operator.service?.items ?? []).flatMap((i) => (i.look !== undefined && show.operator.runningOrder.includes(i.look) ? [i.look] : [])))],
    basicLight: liveLight(SAFE_LIGHT, SAFE_LIGHT.intensity),
    basicSwatch: SAFE_LIGHT.hex,
    groups: groupIds.flatMap((id) => {
      const g = show.groups.find((x) => x.id === id);
      if (!g) return [];
      const presets = show.presets
        .filter((p) => p.group === id && !p.custom)
        .map((p) => ({
          id: p.id, name: p.name, swatch: p.swatch ?? null,
          usedBy: presetUsers(show, p.id), canRecolour: canRecolour(p), light: presetLight(p, palettes),
          colour: presetColour(p, palettes), level: presetLevel(p), fade: p.fade, shared: sharedReach(show, p),
          effect: presetEffect(p, palettes),
        }));
      const any = (roles: ChannelRole[]) => g.fixtures.some((f) => hasRole(f, roles));
      return [{
        id: g.id, name: g.name, kind: g.kind, whiteOnly: groupIsWhiteOnly(show, g.id), kelvin: kelvinRange(show, g.fixtures), lightType: groupLightType(show, g.id),
        extras: { white: any(['white']), amber: any(['amber']), uv: any(['uv']) },
        segments: groupSegments(show, g.id),
        presets,
        hidden: show.presets
          .filter((p) => p.group === id && p.custom)
          .map((p) => ({ id: p.id, name: p.name, swatch: p.swatch ?? null, light: presetLight(p, palettes), effect: presetEffect(p, palettes) })),
      }];
    }),
    fixtures: fixtureOrder.flatMap((id) => {
      const f = byId.get(id);
      const profile = f ? findProfile(show, f.profile) : undefined;
      if (!f || !profile) return [];
      const segments = planChannels(f, profile, show.settings.gamma).cells;
      return [{
        id, name: f.name, x: f.x, y: f.y, w: f.w ?? null, h: f.h ?? null, segments, reversed: f.reversed ?? false,
        shape: fixtureShape(show, f), angle: f.angle ?? null, reach: f.reach ?? null,
        layout: f.layout ?? null, perRow: f.perRow ?? null, snake: f.snake ?? false,
        leds: profile.leds ?? null, hangs: f.hangs ?? null,
      }];
    }),
    members: Object.fromEntries(show.groups.map((g) => [g.id, g.fixtures])),
    timelines: show.timelines.map((t) => ({ id: t.id, name: t.name, loop: !!t.loop })),
    manualForOperators: show.operator.manualForOperators,
    contact: show.settings.contact ?? null,
    keys: layoutKeys(show, midi, connected),
    songs,
  };
}

/** The loaded service's songs that are rows of the running order (a song planned twice once): sections and facts. */
function songsOf(show: Show): Record<string, OperatorSong> {
  const out: Record<string, OperatorSong> = {};
  const order = new Set(show.operator.runningOrder);
  for (const item of show.operator.service?.items ?? []) {
    if (item.kind !== 'song' || item.look === undefined || !order.has(item.look) || Object.hasOwn(out, item.look)) continue;
    out[item.look] = {
      sections: sectionsOf(show, item.look).map((s) => ({ kind: s.kind, name: SECTION_NAMES[s.kind], look: s.look })),
      key: item.songKey ?? null,
      tempo: item.tempo ?? null,
      timeSignature: item.timeSignature ?? null,
      artist: item.artist ?? null,
      notes: item.notes ?? null,
      chords: null,
    };
  }
  return out;
}

function layoutKeys(show: Show, midi: boolean, connected: number): OperatorLayout['keys'] {
  const songs: Record<string, KeyName> = {};
  const quickLooks: Record<string, KeyName> = {};
  for (const { key, does } of show.operator.controller?.keys ?? []) {
    const name = { place: keyPlace(key), short: keyShort(key), name: keyLabel(key) };
    if (does.kind === 'song') songs[does.id] = name;
    else if (does.kind === 'quickLook') quickLooks[does.id] = name;
  }
  return { midi, connected, songs, quickLooks };
}

/** The plain light a preset shows; null for an effect (it moves, so it has no one light). */
function presetLight(preset: Preset, palettes: ReadonlyMap<string, Palette>): OperatorPreset['light'] {
  const top = preset.layers[preset.layers.length - 1];
  if (!top || top.kind !== 'static') return null;
  return liveLight(resolveColour(top.colour, palettes), top.intensity);
}

/** A preset's top layer's own colour (#rrggbb, before its intensity) when it is a plain colour; null otherwise. */
function presetColour(preset: Preset, palettes: ReadonlyMap<string, Palette>): string | null {
  const top = preset.layers[preset.layers.length - 1];
  return top?.kind === 'static' ? resolveColour(top.colour, palettes).hex.toLowerCase() : null;
}

/** The brightness of a preset's only layer when it is a plain colour; null otherwise. */
function presetLevel(preset: Preset): number | null {
  const only = preset.layers.length === 1 ? preset.layers[0]! : undefined;
  return only?.kind === 'static' ? only.intensity : null;
}

/** What changing the palette entry of a colour reaches: the groups with a colour pointing to it, and the looks that use those colours. */
function sharedReach(show: Show, preset: Preset): OperatorPreset['shared'] {
  const entry = paletteEntryOf(preset);
  if (!entry) return null;
  const users = presetsUsingPaletteEntry(show, entry.palette, entry.index);
  const usedBy: string[] = [];
  for (const u of users) for (const name of presetUsers(show, u.id)) if (!usedBy.includes(name)) usedBy.push(name);
  return { groups: new Set(users.map((u) => u.group)).size, usedBy };
}

/** A preset's effect (its top layer), with its colours (and its base's) looked up; null for a plain colour. */
function presetEffect(preset: Preset, palettes: ReadonlyMap<string, Palette>): LiveEffectLayer | null {
  const top = preset.layers[preset.layers.length - 1];
  if (!top || top.kind !== 'effect') return null;
  return resolveEffect(top, palettes);
}

function liveLight(c: PaletteColour, k: number): LiveLight {
  const n = parseInt(c.hex.slice(1), 16);
  const hex = `#${[16, 8, 0].map((s) => Math.round(((n >> s) & 255) * k).toString(16).padStart(2, '0')).join('')}`;
  const level = (v: number | undefined) => Math.round((v ?? 0) * k * 1000) / 1000;
  return { hex, white: level(c.white), amber: level(c.amber), uv: level(c.uv) };
}
