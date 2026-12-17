// The addresses the iPads can use to reach this computer, best first, and which one to show.

import { networkInterfaces } from 'node:os';

/** @typedef {{ name: string, address: string, kind?: 'name' }} LanAddress */

// Ethernet and Wi-Fi by the names Mac (en0), Windows (Ethernet, Wi-Fi, WLAN) and Linux (eth0, wlan0, enp3s0, wlp2s0, end0) give them.
const REAL = /^(eth|en\d|enp|ens|eno|end\d|wlan|wlp|wi-?fi|wireless)/i;
// VPNs, virtual machines, containers and the Mac's own sharing: an iPad is rarely on these.
const VIRTUAL = /(vethernet|virtual|vmware|vbox|hyper-v|docker|^br-|^bridge|^veth|utun|^tun|^tap|tap-|^ppp|^wg|wireguard|tailscale|zerotier|vpn|hamachi|^awdl|^llw|^anpi|loopback|npcap)/i;

/** @param {string} name */
function rank(name) {
  if (VIRTUAL.test(name)) return 2;
  if (REAL.test(name)) return 0;
  return 1;
}

/**
 * This computer's IPv4 addresses on a network (not the computer's own 127.x, not a self-assigned 169.254.x),
 * Ethernet and Wi-Fi first, then other networks, then VPNs and virtual ones; otherwise in the system's order.
 * @param {ReturnType<typeof networkInterfaces>} [interfaces]
 * @returns {LanAddress[]}
 */
export function lanAddresses(interfaces = networkInterfaces()) {
  /** @type {(LanAddress & { rank: number })[]} */
  const found = [];
  for (const [name, list] of Object.entries(interfaces)) {
    for (const a of list ?? []) {
      // Node 18.0 gave the family as a number.
      const ipv4 = a.family === 'IPv4' || /** @type {unknown} */ (a.family) === 4;
      if (!ipv4 || a.internal || a.address.startsWith('169.254.') || a.address.startsWith('127.')) continue;
      found.push({ name, address: a.address, rank: rank(name) });
    }
  }
  // Array sort is stable, so the system's order is kept within a rank.
  return found.sort((x, y) => x.rank - y.rank).map(({ name, address }) => ({ name, address }));
}

/**
 * The address to show: the one chosen before while this computer still has it, otherwise the first.
 * @param {LanAddress[]} list
 * @param {string | null | undefined} saved
 * @returns {LanAddress | null}
 */
export function pickAddress(list, saved) {
  return list.find((a) => a.address === saved) ?? list[0] ?? null;
}

/**
 * A name typed for the iPads (one the router gives this computer, such as dmlights.lv), as Safari would take it:
 * without "http://", a path or a trailing dot, in small letters, with a port only when one is typed. '' for an empty
 * field; null when it can't be a name.
 * @param {unknown} text
 * @returns {string | null}
 */
export function cleanName(text) {
  if (typeof text !== 'string') return null;
  const t = text.trim().replace(/^https?:\/\//i, '').replace(/[/?#].*$/, '').replace(/\.(?=:|$)/, '').toLowerCase();
  if (!t) return '';
  const m = /^([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?)*)(?::(\d{1,5}))?$/.exec(t);
  if (!m || m[1].length > 253) return null;
  if (m[2] !== undefined && (Number(m[2]) < 1 || Number(m[2]) > 65535)) return null;
  return t;
}

/**
 * The choices for the iPads: the name typed in Options first (when there is one), then this computer's addresses.
 * @param {LanAddress[]} lan
 * @param {string | null | undefined} name
 * @returns {LanAddress[]}
 */
export function addressChoices(lan, name) {
  return name ? [{ name: 'Name', address: name, kind: 'name' }, ...lan.filter((a) => a.address !== name)] : lan;
}

/**
 * The web address an iPad types: a name as it was typed (the router decides the port, so none is added unless typed),
 * this computer's own address with Light Runner's port.
 * @param {LanAddress | null} choice
 * @param {number} port
 */
export function urlFor(choice, port) {
  if (choice?.kind === 'name') return `http://${choice.address}`;
  return `http://${choice?.address ?? 'localhost'}:${port}`;
}
