// The show document and everything inside it. A whole show is one JSON file.
// Looks point to group presets, and presets point to groups and colours,
// never to DMX channels, so re-patching a fixture never breaks a look.

import { z } from 'zod';
import { BUILT_IN_PROFILES } from './profiles.ts';
import { routeProblems } from './routing.ts';
import { PlannedService } from './planning.ts';

export const SCHEMA_VERSION = 1;

const id = z.string().regex(/^[a-z0-9][a-z0-9-]*$/, 'ids are lowercase letters, digits and dashes');
const hex = z.string().regex(/^#[0-9a-fA-F]{6}$/, 'colours are #rrggbb');
const unit = z.number().min(0).max(1);
const seconds = z.number().min(0).max(600);

// ---- Fixture profiles ----

export const ChannelRole = z.enum([
  'dimmer', 'red', 'green', 'blue', 'white', 'amber', 'uv', 'cct', 'strobe', 'other',
]);
export type ChannelRole = z.infer<typeof ChannelRole>;

export const ProfileChannel = z.object({
  role: ChannelRole,
  // The fine byte of a 16-bit pair. It must follow the coarse channel of the same role.
  fine: z.boolean().optional(),
  // Fixed value for channels the engine does not drive (strobe open, mode, ...).
  default: z.number().int().min(0).max(255).optional(),
  // Colour temperature range of a "cct" channel: DMX 0 = min, 255 = max.
  kelvin: z.object({ min: z.number().min(1000), max: z.number().max(20000) }).optional(),
  name: z.string().optional(),
});
export type ProfileChannel = z.infer<typeof ProfileChannel>;

export const Profile = z.object({
  id,
  name: z.string(),
  channels: z.array(ProfileChannel).min(1).max(512),
  gamma: z.number().min(1).max(4).optional(),
  /** How many LEDs the light really has, spread over its segments; the stage view draws them. Missing = one per segment. */
  leds: z.number().int().min(1).max(512).optional(),
  /** Where the definition came from, e.g. { ofl: 'stairville/sonicpulse-led-bar-10', mode: '39-channel' }. */
  source: z.object({ ofl: z.string(), mode: z.string() }).optional(),
});
export type Profile = z.infer<typeof Profile>;

// ---- Patch, groups, palettes ----

/** How a fixture is drawn on the stage plan: a dot, a dot with a cone, a bar, a strip round something, separate lamps (dots), a panel cut into blocks, or a smoke cloud. */
export const FixtureShape = z.enum(['dot', 'beam', 'bar', 'outline', 'dots', 'panel', 'smoke']);
export type FixtureShape = z.infer<typeof FixtureShape>;

/**
 * Where a fixture hangs, for the stage view from the audience: from the (back) truss, from the front truss, on the floor
 * at the back wall, on the riser, on a stand at the front, or upright at the side. 'truss' is the back truss, so shows
 * from before the front truss draw as they did.
 */
export const Hangs = z.enum(['truss', 'front-truss', 'wall', 'riser', 'stand', 'side']);
export type Hangs = z.infer<typeof Hangs>;

export const Fixture = z.object({
  id,
  name: z.string(),
  profile: id,
  universe: z.number().int().min(0).max(32767),
  address: z.number().int().min(1).max(512),
  x: unit.default(0.5),
  y: unit.default(0.5),
  // Size on the stage plan as a fraction of its width and height; bars draw as bars.
  // For a bar: its length and thickness; for an outline: its width and height.
  w: unit.optional(),
  h: unit.optional(),
  /** How it is drawn on the stage plan; missing = worked out (see fixtureShape). */
  shape: FixtureShape.optional(),
  /** Degrees clockwise, 0 = pointing right: how far a bar is turned from across, or where a beam points. */
  angle: z.number().min(-180).max(180).optional(),
  /** How far a beam's cone reaches, as a fraction of the plan's width. */
  reach: unit.optional(),
  /** How the lamps of Dots or the blocks of a panel are placed; missing = a row (Dots) or a grid (Panel). */
  layout: z.enum(['row', 'grid', 'ring', 'flower']).optional(),
  /** Lamps or blocks in a row of a grid; missing = worked out from the count. */
  perRow: z.number().int().min(1).max(512).optional(),
  /** Every second row runs right to left. */
  snake: z.boolean().optional(),
  /** Where it hangs, for the stage view from the audience; missing = guessed from its place on the plan. */
  hangs: Hangs.optional(),
  gamma: z.number().min(1).max(4).optional(),
  /** Hung the other way round: its segments run backwards along a group's line. */
  reversed: z.boolean().optional(),
});
export type Fixture = z.infer<typeof Fixture>;

/**
 * What a group drives. A smoke group is a smoke or haze machine: only its own
 * level and Puff turn it on, never looks, Basic lights or Flash All.
 */
export const GroupKind = z.enum(['light', 'smoke']);
export type GroupKind = z.infer<typeof GroupKind>;

export const Group = z.object({
  id,
  name: z.string(),
  kind: GroupKind.default('light'),
  // Order matters: waves and chases travel along it.
  fixtures: z.array(id),
});
export type Group = z.infer<typeof Group>;

export const PaletteColour = z.object({
  hex,
  white: unit.optional(),
  amber: unit.optional(),
  uv: unit.optional(),
});
export type PaletteColour = z.infer<typeof PaletteColour>;

export const Palette = z.object({
  id,
  name: z.string(),
  colours: z.array(PaletteColour).min(1).max(16),
});
export type Palette = z.infer<typeof Palette>;

// ---- Presets and layers ----

export const ColourSpec = z.union([
  PaletteColour,
  z.object({ palette: id, index: z.number().int().min(0) }),
]);
export type ColourSpec = z.infer<typeof ColourSpec>;

/** The colour a spec stands for, looking palette colours up (white if the palette or colour is missing). */
export function resolveColour(c: ColourSpec, palettes: ReadonlyMap<string, Palette>): PaletteColour {
  if (!('palette' in c)) return c;
  return palettes.get(c.palette)?.colours[c.index] ?? { hex: '#ffffff' };
}

export const StaticLayer = z.object({
  kind: z.literal('static'),
  colour: ColourSpec,
  intensity: unit.default(1),
});
export type StaticLayer = z.infer<typeof StaticLayer>;

/** The patterns an effect layer can run. Stripes holds still: its colours side by side along the line, each `parts` wide. */
export const EffectKind = z.enum(['colourFade', 'wave', 'chase', 'sparkle', 'breathe', 'meteor', 'fill', 'yoyo', 'stripes', 'grow']);
export type EffectKind = z.infer<typeof EffectKind>;

/** How long one cycle takes: in beats of the stage tempo, or free-running in seconds. */
export const EffectSpeed = z.union([z.object({ beats: z.number().min(0.25).max(64) }), z.object({ seconds: z.number().min(0.25).max(600) })]);
export type EffectSpeed = z.infer<typeof EffectSpeed>;

/** A colour under an effect's animation: it shows at `level` where the animation is dark. */
export const EffectBase = z.object({ colour: ColourSpec, level: unit });
export type EffectBase = z.infer<typeof EffectBase>;

/** A moving pattern along the group's line of segments, made from a list of colours, perhaps over a base colour. */
export const EffectLayer = z.object({
  kind: z.literal('effect'),
  effect: EffectKind,
  colours: z.array(ColourSpec).min(1).max(6),
  speed: EffectSpeed,
  direction: z.enum(['ltr', 'rtl', 'centreOut', 'outsideIn']).default('ltr'),
  waves: z.number().int().min(1).max(16).default(1),
  size: unit.default(0.5),
  edge: z.enum(['soft', 'hard']).default('soft'),
  intensity: unit.default(1),
  /** A colour under the animation (none when missing). */
  base: EffectBase.optional(),
  /**
   * Stripes only: how wide each colour's stripe is, in parts of the line (2, 1, 2 for a flag of 2:1:2), one per colour.
   * Missing (or not one per colour): every stripe the same width. Other effects leave it out.
   */
  parts: z.array(z.number().int().min(1).max(20)).min(1).max(6).optional(),
});
export type EffectLayer = z.infer<typeof EffectLayer>;

/**
 * An effect in the show's library (the Effects page): built once, run on any group from the operator page. A favourite
 * is on the operator page's pads; the rest are under More. `songColours`: it runs in the song's colour square's corners
 * (the colours in `layer` are kept for when it doesn't).
 */
export const LibraryEffect = z.object({
  id,
  name: z.string().min(1).max(40),
  favourite: z.boolean().default(false),
  songColours: z.boolean().default(false),
  layer: EffectLayer,
});
export type LibraryEffect = z.infer<typeof LibraryEffect>;

/** The width of each stripe of an effect, one per colour: its `parts`, or 1 each when they don't match its colours. */
export function stripeParts(l: Pick<EffectLayer, 'colours' | 'parts'>): number[] {
  return l.parts && l.parts.length === l.colours.length ? [...l.parts] : l.colours.map(() => 1);
}

export const Layer = z.discriminatedUnion('kind', [StaticLayer, EffectLayer]);
export type Layer = z.infer<typeof Layer>;

export const Preset = z.object({
  id,
  name: z.string(),
  group: id,
  layers: z.array(Layer).min(1).max(8),
  fade: seconds.default(3),
  swatch: hex.optional(),
  /** Made by Save from an "Any colour" pick; never shown as a swatch. */
  custom: z.boolean().optional(),
});
export type Preset = z.infer<typeof Preset>;

/**
 * A key that is the same for two effect layers exactly when they run the same: every setting,
 * the colours in order and the base (a hex in any case; a palette colour by reference).
 */
export function effectKey(l: EffectLayer): string {
  const colour = (c: ColourSpec) => ('palette' in c ? [c.palette, c.index] : [c.hex.toLowerCase(), c.white ?? 0, c.amber ?? 0, c.uv ?? 0]);
  return JSON.stringify([
    l.effect,
    l.colours.map(colour),
    'beats' in l.speed ? ['beats', l.speed.beats] : ['seconds', l.speed.seconds],
    l.direction, l.waves, l.size, l.edge, l.intensity,
    ...(l.base ? [['base', colour(l.base.colour), l.base.level]] : []),
    ...(l.effect === 'stripes' ? [['parts', stripeParts(l)]] : []),
  ]);
}

/** An effect layer with every colour looked up (its base's too), as plain colours. */
export function resolveEffect(l: EffectLayer, palettes: ReadonlyMap<string, Palette>): Omit<EffectLayer, 'colours' | 'base'> & { colours: PaletteColour[]; base?: { colour: PaletteColour; level: number } } {
  const { base, colours, ...rest } = structuredClone(l);
  return {
    ...rest,
    colours: colours.map((c) => ({ ...resolveColour(c, palettes) })),
    ...(base ? { base: { colour: { ...resolveColour(base.colour, palettes) }, level: base.level } } : {}),
  };
}

/** Every colour a layer uses: its colour, or an effect's colours and its base colour. */
export function layerColours(l: Layer): ColourSpec[] {
  if (l.kind === 'static') return [l.colour];
  return l.base ? [...l.colours, l.base.colour] : l.colours;
}

/** True when a preset runs an effect (it moves), not a plain colour. */
export const isEffectPreset = (p: Preset): boolean => p.layers.some((l) => l.kind === 'effect');

export const LookEntry = z.object({
  group: id,
  preset: id,
  fade: seconds.optional(),
  /** Group level the look sets, 0..1. Missing means full. */
  level: unit.optional(),
});
export type LookEntry = z.infer<typeof LookEntry>;

/** One corner of a colour square: a colour and the name the operator page shows for it. */
export const SquareCorner = z.object({ name: z.string().max(40), colour: PaletteColour });
export type SquareCorner = z.infer<typeof SquareCorner>;
/** A colour square: four corners, top left, top right, bottom left, bottom right. A spot in it mixes them. */
export const ColourSquare = z.array(SquareCorner).length(4);
export type ColourSquare = z.infer<typeof ColourSquare>;

export const Look = z.object({
  id,
  name: z.string(),
  swatch: hex.optional(),
  section: z.string().optional(),
  /** Beats per minute the stage runs at when this look starts; 120 when not set. */
  tempo: z.number().min(40).max(240).optional(),
  groups: z.array(LookEntry),
  /**
   * A song's timeline (an id in `timelines`): started live, lights only, when the song starts, and looped when the
   * timeline is set to Loop. One that is no longer in the show is passed over.
   */
  timeline: id.optional(),
  /** A song's own colour square on the operator page; absent: the show's (operator.square). */
  square: ColourSquare.optional(),
});
export type Look = z.infer<typeof Look>;

// ---- Layout and settings ----

export const QuickTab = z.enum(['plain', 'colours', 'effects']);
export type QuickTab = z.infer<typeof QuickTab>;

export const QuickLook = z.object({ look: id, tab: QuickTab });
export type QuickLook = z.infer<typeof QuickLook>;

// ---- Controller keys (MIDI) ----

/**
 * A key on a MIDI controller: the device it is on (its port name as `deviceName` gives it, so the same
 * controller is known again after a re-plug) and what it sends: a note (a pad or a button) or a control
 * change (a fader or a knob), on a channel 1-16, with its number 0-127.
 */
export const ControlKey = z.object({
  device: z.string().min(1).max(120),
  type: z.enum(['note', 'cc']),
  channel: z.number().int().min(1).max(16),
  number: z.number().int().min(0).max(127),
});
export type ControlKey = z.infer<typeof ControlKey>;

/**
 * What a key does. Songs (Basic lights too), quick looks and groups are named by id, so a key follows the
 * song when the running order changes. Master, a group's level and the fade knob need a fader or a knob.
 */
export const KeyTarget = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('song'), id }),
  z.object({ kind: z.literal('quickLook'), id }),
  z.object({ kind: z.literal('next') }),
  z.object({ kind: z.literal('backToLook') }),
  z.object({ kind: z.literal('undo') }),
  z.object({ kind: z.literal('basic') }),
  /** Held 1 s, as on the iPad. */
  z.object({ kind: z.literal('blackout') }),
  /** Flash while held. */
  z.object({ kind: z.literal('flashAll') }),
  z.object({ kind: z.literal('flash'), group: id }),
  z.object({ kind: z.literal('master') }),
  z.object({ kind: z.literal('groupLevel'), group: id }),
  /** A knob or fader that sweeps the fade times (FADE_STEPS). */
  z.object({ kind: z.literal('fadeKnob') }),
  /** One fade time; null is Auto (each look's own). */
  z.object({ kind: z.literal('fadeTime'), value: z.number().min(0).max(600).nullable() }),
  z.object({ kind: z.literal('tap') }),
  z.object({ kind: z.literal('tempoStep'), times: z.union([z.literal(2), z.literal(0.5)]) }),
]);
export type KeyTarget = z.infer<typeof KeyTarget>;

export const KeyBinding = z.object({ key: ControlKey, does: KeyTarget });
export type KeyBinding = z.infer<typeof KeyBinding>;

/** Controller keys (Settings › Controller keys). Absent in older shows: no keys, the standard APC mini layout, every device listened to. */
export const ControllerSettings = z.object({
  keys: z.array(KeyBinding).max(1024).default([]),
  /** The standard APC mini layout for keys not assigned; absent = on. */
  apcLayout: z.boolean().optional(),
  /** Devices (by `deviceName`) Light Runner doesn't listen to; absent = none. */
  ignored: z.array(z.string().min(1).max(120)).max(64).optional(),
});
export type ControllerSettings = z.infer<typeof ControllerSettings>;

export const OperatorLayout = z.object({
  looks: z.array(id).default([]),
  groups: z.array(id).default([]),
  safeLook: id.optional(),
  manualForOperators: z.boolean().default(false),
  /** The service's looks in order, as look ids. The first is always the safe look ("Basic lights"). */
  runningOrder: z.array(id).default([]),
  /**
   * Running-order looks a loaded service never replaces (besides Basic lights, which always stays), as look ids.
   * Absent in older shows: ensureKept then keeps Sermon and Midweek calm, the first running order's own rows.
   */
  kept: z.array(id).optional(),
  /** Looks offered under "Quick looks", each on a tab. */
  quickLooks: z.array(QuickLook).default([]),
  /** The ready-made effects have been added once (see ensureEffects); they are never added again. */
  effectsAdded: z.boolean().optional(),
  /** Keys on MIDI controllers; absent in older shows. */
  controller: ControllerSettings.optional(),
  /** The service last loaded from the planning service, each item with the look it was given. Absent until one is loaded. */
  service: PlannedService.optional(),
  /** Looks kept for items of loaded services (key from `rememberKey` to look id), so a song has its look again next week. */
  remembered: z.record(z.string().max(300), id).optional(),
  /** The colour square for songs without their own; absent: the page makes one from the groups' colours. */
  square: ColourSquare.optional(),
});
export type OperatorLayout = z.infer<typeof OperatorLayout>;

export const OutputSettings = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('artnet'), host: z.string().default('2.255.255.255') }),
  // Empty host = multicast; otherwise unicast to that receiver.
  z.object({ kind: z.literal('sacn'), host: z.string().default(''), priority: z.number().int().min(1).max(200).default(100) }),
  z.object({ kind: z.literal('enttec'), port: z.string() }),
  z.object({ kind: z.literal('none') }),
]);
export type OutputSettings = z.infer<typeof OutputSettings>;

/** One universe sent somewhere other than the default output (see routing.ts). */
export const OutputRoute = z.object({
  universe: z.number().int().min(0).max(32767),
  output: OutputSettings,
});
export type OutputRoute = z.infer<typeof OutputRoute>;

/** Other programs controlling the lights over OSC (UDP). Off until switched on. */
export const OscSettings = z.object({
  enabled: z.boolean().default(false),
  port: z.number().int().min(1024).max(65535).default(8000),
});
export type OscSettings = z.infer<typeof OscSettings>;

/** A contact field: trimmed; blank (as a hand-edited show file may have it) is left out. */
const contactField = (max: number) => z.preprocess(
  (v) => (typeof v === 'string' && v.trim() === '' ? undefined : v),
  z.string().trim().max(max).optional(),
);
/** Who to call when the lights have a problem (Settings > Who to call). An empty field is left out. */
export const Contact = z.object({ name: contactField(60), phone: contactField(40) });
export type Contact = z.infer<typeof Contact>;

/** The contact with its fields checked, or nothing at all when both are empty. Throws on bad input. */
export function contactOf(input: unknown): Contact | undefined {
  const contact = Contact.parse(input);
  return contact.name || contact.phone ? contact : undefined;
}

/** Loading the service from the planning service (Settings > Planning service). Absent in older shows: off. */
export const PlanningSettings = z.object({
  enabled: z.boolean().default(false),
  /** The planning service account the church's services are in. */
  account: z.string().min(1).max(64).optional(),
  /** Which kind of service to load (for example the Sunday service). */
  serviceType: z.string().min(1).max(64).optional(),
  /** The look a new song starts from; the first quick look when not set. */
  newSongLook: id.optional(),
});
export type PlanningSettings = z.infer<typeof PlanningSettings>;

/** One standard song (Settings › Standard songs): its name, its colour, and the white of the groups that light faces. Every problem in plain words. */
export const StandardSong = z.object({
  name: z.string('Each song needs a name.').trim().min(1, 'Each song needs a name.').max(40, 'A song name is at most 40 characters.'),
  /** A colour chosen by name uses each group's own colour with that name, and `hex` where a group has none; an Any colour has only `hex`. */
  colour: z.object({
    name: z.string('A colour name is text.').trim().min(1, 'A colour name is needed.').max(40, 'A colour name is at most 40 characters.').optional(),
    hex: z.string('A song colour is #rrggbb.').regex(/^#[0-9a-fA-F]{6}$/, 'A song colour is #rrggbb.'),
  }, 'Each song needs a colour.'),
  faces: z.enum(['warm', 'cool'], 'Faces are warm or cool white.'),
}, 'Each song needs a name, a colour and faces.');
export type StandardSong = z.infer<typeof StandardSong>;

/** Song 1 to Song 5 for "Use the standard songs". Absent in older shows: the starting values (see runningorder.ts). */
export const StandardSongsSettings = z.object({
  songs: z.array(StandardSong, 'There are five standard songs.').length(5, 'There are five standard songs.'),
  /** The groups that light people's faces: they stay white. Absent = guessed from the group names. */
  faceGroups: z.array(id, 'The face groups are a list of groups.').max(256, 'There are too many face groups.').optional(),
}, 'The standard songs are not in the right form.');
export type StandardSongsSettings = z.infer<typeof StandardSongsSettings>;

export const Settings = z.object({
  /** The default output: every universe goes here unless a route says otherwise. */
  output: OutputSettings.default({ kind: 'artnet', host: '2.255.255.255' }),
  /** Universes with their own output. Absent in older shows. */
  routes: z.array(OutputRoute).max(64).optional(),
  /** Master switch for sending DMX. Off lets another desk (e.g. Lightkey) keep the lights. */
  outputEnabled: z.boolean().default(true),
  frameRate: z.number().int().min(10).max(44).default(40),
  gamma: z.number().min(1).max(4).default(2.2),
  pinHash: z.string().optional(),
  /** Absent in older shows: OSC is off. */
  osc: OscSettings.optional(),
  /** Who to call, shown in the operator page's problem explanation. Absent when nobody is set. */
  contact: Contact.transform((c) => (c.name || c.phone ? c : undefined)).optional(),
  /** Absent in older shows: no planning service. */
  planning: PlanningSettings.optional(),
  /** Absent in older shows: the standard songs start as they always did. */
  standardSongs: StandardSongsSettings.optional(),
}).superRefine((s, ctx) => {
  for (const message of routeProblems(s.output, s.routes)) ctx.addIssue({ code: 'custom', message, path: ['routes'] });
});
export type Settings = z.infer<typeof Settings>;

export const StagePlan = z.object({
  background: z.string().optional(),
  grid: z.number().int().min(0).max(100).default(10),
});
export type StagePlan = z.infer<typeof StagePlan>;

// ---- Timelines ----

/** What a block puts on its layer. The Whole stage layer (`*`) takes only look, dark and full. */
export const BlockWhat = z.discriminatedUnion('kind', [
  /** A colour of the group, at a level. */
  z.object({ kind: z.literal('colour'), preset: id, level: unit }),
  /** A level, keeping the group's colour. */
  z.object({ kind: z.literal('level'), level: unit }),
  /** An effect of the group, at its own speed when given, at a level (full when not given). */
  z.object({ kind: z.literal('effect'), preset: id, speed: EffectSpeed.optional(), level: unit.optional() }),
  /** A song's own colours and levels (on the stage layer). */
  z.object({ kind: z.literal('look'), look: id }),
  /** Level 0, keeping the colour. */
  z.object({ kind: z.literal('dark') }),
  /** Level 1, keeping the colour. */
  z.object({ kind: z.literal('full') }),
  /** The group's level follows the loudness of the recording, between low and high; it may bring a colour of its own. */
  z.object({ kind: z.literal('follow'), low: unit, high: unit, preset: id.optional() }),
]);
export type BlockWhat = z.infer<typeof BlockWhat>;

/** A time on a timeline (seconds): at most 24 hours, like the play position the pages send. */
const timelineTime = z.number().min(0).max(24 * 3600);

export const TimelineBlock = z.object({
  id,
  /** Seconds from the start of the timeline. */
  start: timelineTime,
  /** Seconds. Missing means until the next block on the layer. */
  end: timelineTime.optional(),
  /** Seconds to fade in. */
  rise: seconds.default(0),
  what: BlockWhat,
});
export type TimelineBlock = z.infer<typeof TimelineBlock>;

/** The layer id of Whole stage blocks. It is not an id a group can have, so a group called "Stage" is no clash. */
export const STAGE_LAYER = '*';

/** One row of blocks: a group's, or `*` for the whole stage. */
export const TimelineLayer = z.object({
  group: z.union([id, z.literal(STAGE_LAYER)]),
  blocks: z.array(TimelineBlock),
});
export type TimelineLayer = z.infer<typeof TimelineLayer>;

const base64 = z.string().regex(/^[A-Za-z0-9+/]*={0,2}$/, 'a base64 string');

/** The sound a timeline is laid out against. The file itself is kept in the data folder; this is what the page and the runner need. */
export const Recording = z.object({
  id,
  name: z.string(),
  /** Seconds. */
  duration: timelineTime,
  /** One byte per 1/25 s: how loud it is, 0..255. */
  loudness: base64,
  /** One byte per bar of the waveform, at most 4000 bars. */
  peaks: base64.max(Math.ceil(4000 / 3) * 4),
});
export type Recording = z.infer<typeof Recording>;

export const TimelineMarker = z.object({ t: z.number().min(0), text: z.string() });
export type TimelineMarker = z.infer<typeof TimelineMarker>;

/**
 * A recording with layers of blocks. What the stage shows at any moment follows from the blocks alone
 * (see timeline.ts). A block may point at a colour, effect, look or group that is gone: it is shown as
 * missing and skipped, so timelines have no entries in checkReferences.
 */
export const Timeline = z.object({
  id,
  name: z.string(),
  recording: Recording.optional(),
  layers: z.array(TimelineLayer),
  markers: z.array(TimelineMarker).default([]),
  /** Milliseconds the lights run earlier (negative) or later (positive) than the sound. */
  offsetMs: z.number().min(-500).max(500).default(0),
  /** Starts again from the beginning at its end, lights only (as a song starts it), until something else takes the stage. */
  loop: z.boolean().optional(),
}).superRefine((t, ctx) => {
  // The runner tells blocks apart by id, across all the layers.
  const seen = new Set<string>();
  for (const layer of t.layers) {
    for (const b of layer.blocks) {
      if (seen.has(b.id)) ctx.addIssue({ code: 'custom', message: `two blocks have the id "${b.id}"`, path: ['layers'] });
      seen.add(b.id);
    }
  }
});
export type Timeline = z.infer<typeof Timeline>;

export const Show = z.object({
  schemaVersion: z.literal(SCHEMA_VERSION),
  name: z.string(),
  profiles: z.array(Profile),
  fixtures: z.array(Fixture),
  groups: z.array(Group),
  palettes: z.array(Palette).default([]),
  presets: z.array(Preset),
  looks: z.array(Look),
  operator: OperatorLayout.default({ looks: [], groups: [], manualForOperators: false, runningOrder: [], quickLooks: [] }),
  settings: Settings.default({ output: { kind: 'artnet', host: '2.255.255.255' }, outputEnabled: true, frameRate: 40, gamma: 2.2 }),
  stage: StagePlan.default({ grid: 10 }),
  timelines: z.array(Timeline).default([]),
  /** The effect library (the Effects page). */
  effects: z.array(LibraryEffect).default([]),
});
export type Show = z.infer<typeof Show>;

/** Parse a show and check every reference inside it. Throws with a readable message. */
export function parseShow(input: unknown): Show {
  const show = Show.parse(input);
  dropMissingFaceGroups(show);
  const problems = checkReferences(show);
  if (problems.length) throw new Error(`Show has broken references:\n- ${problems.join('\n- ')}`);
  return show;
}

export function checkReferences(show: Show): string[] {
  const problems: string[] = [];
  const unique = (kind: string, ids: string[]) => {
    const seen = new Set<string>();
    for (const i of ids) {
      if (seen.has(i)) problems.push(`duplicate ${kind} id "${i}"`);
      seen.add(i);
    }
    return seen;
  };
  const profiles = unique('profile', show.profiles.map((p) => p.id));
  for (const p of BUILT_IN_PROFILES) profiles.add(p.id);
  const fixtures = unique('fixture', show.fixtures.map((f) => f.id));
  const groups = unique('group', show.groups.map((g) => g.id));
  const palettes = new Map(show.palettes.map((p) => [p.id, p]));
  unique('palette', show.palettes.map((p) => p.id));
  const presets = new Map(show.presets.map((p) => [p.id, p]));
  unique('preset', show.presets.map((p) => p.id));
  const looks = unique('look', show.looks.map((l) => l.id));

  for (const f of show.fixtures) {
    if (!profiles.has(f.profile)) problems.push(`fixture "${f.id}" uses unknown profile "${f.profile}"`);
  }
  for (const g of show.groups) {
    for (const f of g.fixtures) if (!fixtures.has(f)) problems.push(`group "${g.id}" lists unknown fixture "${f}"`);
  }
  for (const p of show.presets) {
    if (!groups.has(p.group)) problems.push(`preset "${p.id}" belongs to unknown group "${p.group}"`);
    for (const layer of p.layers) {
      for (const c of layerColours(layer)) {
        if (!('palette' in c)) continue;
        const pal = palettes.get(c.palette);
        if (!pal) problems.push(`preset "${p.id}" uses unknown palette "${c.palette}"`);
        else if (c.index >= pal.colours.length) problems.push(`preset "${p.id}" uses colour ${c.index} of palette "${c.palette}", which has ${pal.colours.length}`);
      }
    }
  }
  for (const l of show.looks) {
    for (const e of l.groups) {
      const p = presets.get(e.preset);
      if (!groups.has(e.group)) problems.push(`look "${l.id}" lists unknown group "${e.group}"`);
      if (!p) problems.push(`look "${l.id}" uses unknown preset "${e.preset}"`);
      else if (p.group !== e.group) problems.push(`look "${l.id}" puts preset "${e.preset}" (group "${p.group}") on group "${e.group}"`);
    }
  }
  for (const l of show.operator.looks) if (!looks.has(l)) problems.push(`operator layout lists unknown look "${l}"`);
  for (const g of show.operator.groups) if (!groups.has(g)) problems.push(`operator layout lists unknown group "${g}"`);
  for (const l of show.operator.runningOrder) if (!looks.has(l)) problems.push(`running order lists unknown look "${l}"`);
  for (const l of show.operator.kept ?? []) if (!looks.has(l)) problems.push(`kept rows list unknown look "${l}"`);
  for (const q of show.operator.quickLooks) if (!looks.has(q.look)) problems.push(`quick looks list unknown look "${q.look}"`);
  if (show.operator.safeLook && !looks.has(show.operator.safeLook)) problems.push(`Safe uses unknown look "${show.operator.safeLook}"`);
  for (const g of show.settings.standardSongs?.faceGroups ?? []) if (!groups.has(g)) problems.push(`the standard songs light faces with unknown group "${g}"`);
  return problems;
}

/** Forgets, in place, the face groups of the standard songs that the show no longer has (a group deleted in Patch). */
export function dropMissingFaceGroups(show: Show): void {
  const standard = show.settings.standardSongs;
  if (!standard?.faceGroups) return;
  const groups = new Set(show.groups.map((g) => g.id));
  standard.faceGroups = standard.faceGroups.filter((g) => groups.has(g));
}

/** The show's own profile with this id, else the built-in one. */
export function findProfile(show: Show, id: string): Profile | undefined {
  return show.profiles.find((p) => p.id === id) ?? BUILT_IN_PROFILES.find((p) => p.id === id);
}

/**
 * How a fixture is drawn on the stage plan. A stored shape wins; otherwise as before shapes were stored:
 * a smoke cloud in a smoke group, a bar when it has a size, else a dot.
 */
export function fixtureShape(show: Show, fixture: Fixture): FixtureShape {
  if (fixture.shape) return fixture.shape;
  if (show.groups.some((g) => g.kind === 'smoke' && g.fixtures.includes(fixture.id))) return 'smoke';
  return fixture.w || fixture.h ? 'bar' : 'dot';
}

/** Channels a fixture occupies, for overlap warnings. */
export function footprint(show: Show, fixture: Fixture): number {
  return findProfile(show, fixture.profile)?.channels.length ?? 0;
}

/** Fixtures whose DMX addresses overlap or run past channel 512. */
export function addressProblems(show: Show): string[] {
  const problems: string[] = [];
  const used = new Map<string, string>();
  for (const f of show.fixtures) {
    const n = footprint(show, f);
    if (f.address + n - 1 > 512) problems.push(`fixture "${f.id}" runs past channel 512`);
    for (let ch = f.address; ch < f.address + n && ch <= 512; ch++) {
      const key = `${f.universe}:${ch}`;
      const other = used.get(key);
      if (other) {
        problems.push(`fixture "${f.id}" overlaps "${other}" at universe ${f.universe} channel ${ch}`);
        break;
      }
      used.set(key, f.id);
    }
  }
  return problems;
}
