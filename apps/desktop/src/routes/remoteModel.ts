import qrcode from "qrcode-generator";
import type { RemoteDevice } from "@desk2/protocol";

/**
 * Where a phone gets the app. Android: the phone releases only, so the newest file is on top
 * (GitHub finds nothing for "mobile-v", only for the whole word).
 * iPhone: Apple's TestFlight; Desk itself arrives there by an invitation.
 */
export const PHONE_APPS = {
  android: "https://github.com/knehrybecki/desk2/releases?q=mobile&expanded=true",
  iphone: "https://apps.apple.com/app/testflight/id899247664",
} as const;

/** Real QR code of the pairing payload: one path of horizontal runs, 4-module quiet zone on every side. */
export function qrFor(payload: string): { path: string; view: string } {
  const qr = qrcode(0, "M");
  qr.addData(payload);
  qr.make();
  const n = qr.getModuleCount();
  let path = "";
  for (let y = 0; y < n; y++) {
    for (let x = 0; x < n; ) {
      if (!qr.isDark(y, x)) {
        x++;
        continue;
      }
      const start = x;
      while (x < n && qr.isDark(y, x)) x++;
      path += `M${start + 4} ${y + 4}h${x - start}v1h-${x - start}z`;
    }
  }
  const size = n + 8;
  return { path, view: `0 0 ${size} ${size}` };
}

export type DeviceKind = "ios" | "ipad" | "android";

export function deviceKind(name: string): DeviceKind {
  if (/ipad/i.test(name)) return "ipad";
  if (/iphone|ios/i.test(name)) return "ios";
  return "android";
}

/**
 * The phone mockup stands for "a phone of this kind", and kind comes from a name the phone
 * chose itself. It may only show a real device when exactly one matches; with two (an old
 * and a new iPhone) it shows none, and it never changes a device's grant: that is done
 * from a device's own row, by its node id.
 */
export function previewDevice<T extends { kind: DeviceKind }>(devices: T[], kind: DeviceKind): T | null {
  const same = devices.filter((d) => d.kind === kind);
  return same.length === 1 ? same[0] : null;
}

const ROUTE_LABEL = { lan: "LAN", direct: "direct", relay: "relay" } as const;

/** Short, stable form of a device's node id: tells two phones with the same name apart. */
export function fingerprint(nodeId: string): string {
  return nodeId.length > 10 ? `${nodeId.slice(0, 4)}…${nodeId.slice(-4)}` : nodeId;
}

export interface DeviceView {
  id: string;
  /** See `fingerprint`. */
  fingerprint: string;
  kind: DeviceKind;
  name: string;
  /** "" while offline. */
  route: string;
  latencyMs: number | null;
  lastSeen: number;
}

export function deviceViews(devices: RemoteDevice[]): DeviceView[] {
  return devices.map((d) => ({
    id: d.nodeId,
    fingerprint: fingerprint(d.nodeId),
    kind: deviceKind(d.name),
    name: d.name,
    route: d.route ? ROUTE_LABEL[d.route.kind] : "",
    latencyMs: d.route ? d.route.latencyMs : null,
    lastSeen: d.lastSeen,
  }));
}

/** "2 dni temu" style age for the offline line. */
export function ago(lastSeen: number, nowSec: number, lang: "pl" | "en" = "pl"): string {
  const s = Math.max(0, nowSec - lastSeen);
  const d = Math.floor(s / 86400);
  const h = Math.floor(s / 3600);
  const m = Math.floor(s / 60);
  const pl = (n: number, one: string, few: string, many: string) =>
    n === 1 ? one : n % 10 >= 2 && n % 10 <= 4 && (n % 100 < 12 || n % 100 > 14) ? few : many;
  if (lang === "en") return d ? `${d} d ago` : h ? `${h} h ago` : `${Math.max(m, 1)} min ago`;
  if (d) return `${d} ${pl(d, "dzień", "dni", "dni")} temu`;
  if (h) return `${h} ${pl(h, "godzinę", "godziny", "godzin")} temu`;
  return `${Math.max(m, 1)} min temu`;
}
