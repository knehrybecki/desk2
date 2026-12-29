#!/usr/bin/env node
// What the background service of Desk costs a real Android phone. Reads only the statistics of the phone itself.
//   node scripts/phone-battery.mjs start <label> [--dev]   resets the counters, then unplug the phone and leave it alone
//   node scripts/phone-battery.mjs stop <label>            the result, also per day; kept for the comparison
//   node scripts/phone-battery.mjs table                   all results side by side
// The phone has to be unplugged in between, best over Wi-Fi debugging or plugged in only for these two commands.
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const FILE = path.join(os.homedir(), ".desk-phone-battery.json");
const HOUR = 3600_000;

/** One line for each fact of `dumpsys batterystats --checkin`: `9,<uid>,l,<kind>,…` (AOSP, BatteryStats.java). */
export function readStats(text, uid) {
  const out = { lockMs: 0, locks: 0, alarms: 0, mobileKb: 0, wifiKb: 0, mobilePackets: 0, wifiPackets: 0 };
  for (const line of text.split("\n")) {
    const c = line.trim().split(",");
    if (c[1] !== String(uid) || c[2] !== "l") continue;
    if (c[3] === "wl" && c[4]?.startsWith("desk:")) {
      const at = c.indexOf("p", 5);
      if (at > 0) { out.lockMs += Number(c[at - 1]) || 0; out.locks += Number(c[at + 1]) || 0; }
    }
    if (c[3] === "wua") out.alarms += Number(c.at(-1)) || 0;
    if (c[3] === "nt") {
      const n = c.slice(4).map(Number);
      out.mobileKb += (n[0] + n[1]) / 1024; out.wifiKb += (n[2] + n[3]) / 1024;
      out.mobilePackets += n[4] + n[5]; out.wifiPackets += n[6] + n[7];
    }
  }
  return out;
}
export const perDay = (r) => {
  const day = (24 * HOUR) / r.ms;
  return {
    "czas próby [h]": +(r.ms / HOUR).toFixed(1), "blokada uśpienia [h/dobę]": +((r.lockMs * day) / HOUR).toFixed(2), "budziki [na dobę]": Math.round(r.alarms * day),
    "dane [MB/dobę]": +(((r.mobileKb + r.wifiKb) * day) / 1024).toFixed(1), "pakiety [na godzinę]": Math.round(((r.mobilePackets + r.wifiPackets) * HOUR) / r.ms),
    "bateria [% na dobę, cały telefon]": +((r.level[0] - r.level[1]) * day).toFixed(1),
  };
};

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [what, label] = process.argv.slice(2);
  const adb = (...args) => execFileSync("adb", ["shell", ...args], { encoding: "utf8", maxBuffer: 64 << 20 });
  const all = fs.existsSync(FILE) ? JSON.parse(fs.readFileSync(FILE, "utf8")) : {};
  const keep = () => fs.writeFileSync(FILE, JSON.stringify(all, null, 2));
  const level = () => Number(/level: (\d+)/.exec(adb("dumpsys", "battery"))?.[1]);
  if (what === "table") console.table(Object.fromEntries(Object.entries(all).filter(([, r]) => r.ms).map(([name, r]) => [name, perDay(r)])));
  else if (!label || !["start", "stop"].includes(what)) throw new Error("start <label> [--dev] | stop <label> | table");
  else if (what === "start") {
    const app = process.argv.includes("--dev") ? "app.desk2.mobile.dev" : "app.desk2.mobile";
    const uid = Number(/(?:appId|userId)=(\d+)/.exec(adb("dumpsys", "package", app))?.[1]);
    if (!uid) throw new Error(`${app} is not on this phone`);
    adb("dumpsys", "batterystats", "--reset");
    all[label] = { app, uid, from: Date.now(), level: [level()] };
    keep();
    console.log(`Od teraz: „${label}”. Odłącz telefon, zgaś ekran i zostaw go na co najmniej 2 godziny.`);
  } else {
    const r = all[label];
    if (!r) throw new Error(`no start of "${label}"`);
    Object.assign(r, readStats(adb("dumpsys", "batterystats", "--checkin"), r.uid), { ms: Date.now() - r.from, level: [r.level[0], level()] });
    keep();
    console.table(perDay(r));
  }
}
