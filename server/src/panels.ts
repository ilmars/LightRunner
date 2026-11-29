// Where each device keeps the operator page's panels (Arrange on the Live page). Kept here on the server, not in the
// browser, so Safari clearing a site's storage never loses the church iPad's layout. A device is known by a long-lived
// cookie the server gives it; nothing else about it is stored. Only the newest DEVICES_KEPT devices are kept.

import { readFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import { z } from 'zod';
import { writeAtomic } from './store.ts';

export const COLUMNS = 12;
export const ROWS = 8;
export const DEVICES_KEPT = 50;
const COOKIE = 'lr_device';

/** A panel's place on the grid (columns and rows from 0), or null when it is hidden. */
const Place = z
  .object({
    x: z.number().int().min(0).max(COLUMNS - 1),
    y: z.number().int().min(0).max(ROWS - 1),
    w: z.number().int().min(1).max(COLUMNS),
    h: z.number().int().min(1).max(ROWS),
  })
  .refine((p) => p.x + p.w <= COLUMNS && p.y + p.h <= ROWS, 'A panel must stay on the page.');
export type Place = z.infer<typeof Place>;

/** One arrangement: the stage always shows; who, pads and colour can be hidden, and who can sit in the top bar. */
/** Where Fade, Tempo (with Tap) and Master sit: the top bar (as built in), the bottom bar, or hidden. */
const Spot = z.enum(['top', 'bottom', 'hidden']);
const Arrangement = z
  .object({
    stage: Place,
    who: z.union([Place, z.literal('top')]).nullable(),
    pads: Place.nullable(),
    colour: Place.nullable(),
    controls: z.object({ fade: Spot, tempo: Spot, master: Spot }).optional(),
  })
  .refine((a) => !overlaps(a), 'Panels must not cover each other.');

/** A device's panels: which arrangement it uses, and each one (null: the built-in one). */
export const PanelLayout = z.object({
  use: z.enum(['full', 'simple']),
  full: Arrangement.nullable(),
  simple: Arrangement.nullable(),
});
export type PanelLayout = z.infer<typeof PanelLayout>;

export const DEFAULT_LAYOUT: PanelLayout = { use: 'full', full: null, simple: null };

function overlaps(a: { stage: Place; who: Place | 'top' | null; pads: Place | null; colour: Place | null }): boolean {
  const placed = [a.stage, a.who, a.pads, a.colour].filter((p): p is Place => !!p && p !== 'top');
  return placed.some((p, i) =>
    placed.slice(i + 1).some((q) => p.x < q.x + q.w && q.x < p.x + p.w && p.y < q.y + q.h && q.y < p.y + p.h),
  );
}

/** The device's id from its cookie, if it has one that looks like ours. */
export function deviceId(req: IncomingMessage): string | undefined {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const [k, ...v] = part.trim().split('=');
    if (k === COOKIE && /^[a-f0-9]{32}$/.test(v.join('='))) return v.join('=');
  }
  return undefined;
}

export function newDeviceId(): string {
  return randomBytes(16).toString('hex');
}

/** Ten years: the iPad keeps its layout whoever holds it. Set by the server, so Safari does not cut it short. */
export function deviceCookie(id: string): string {
  return `${COOKIE}=${id}; HttpOnly; SameSite=Lax; Path=/; Max-Age=${10 * 365 * 24 * 3600}`;
}

export class Panels {
  private devices = new Map<string, PanelLayout>();
  private readonly file: string | undefined;

  constructor(file?: string) {
    this.file = file;
    if (!file) return;
    try {
      const data = JSON.parse(readFileSync(file, 'utf8')) as { devices?: Record<string, unknown> };
      for (const [id, layout] of Object.entries(data.devices ?? {})) {
        const ok = PanelLayout.safeParse(layout);
        if (ok.success) this.devices.set(id, ok.data);
      }
    } catch {
      // No file yet, or one that can't be read: every device starts with the built-in layout.
    }
  }

  get(id: string | undefined): PanelLayout {
    return (id && this.devices.get(id)) || DEFAULT_LAYOUT;
  }

  /** Keeps a device's layout (checked); throws a ZodError for one that doesn't fit the page. */
  set(id: string, layout: unknown): PanelLayout {
    const ok = PanelLayout.parse(layout);
    this.devices.delete(id);
    this.devices.set(id, ok);
    while (this.devices.size > DEVICES_KEPT) this.devices.delete(this.devices.keys().next().value as string);
    if (this.file) {
      try {
        writeAtomic(this.file, JSON.stringify({ devices: Object.fromEntries(this.devices) }));
      } catch {
        // Not written (a full disk): it still works until the next restart.
      }
    }
    return ok;
  }
}
