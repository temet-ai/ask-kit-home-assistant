// A client for one Home Assistant: its REST API, its websocket, and a shell on the machine it runs
// on (ssh to Home Assistant OS, or `docker exec` into a Container install on this machine). It finds
// and checks entities, reads states and history, lists dashboards and card resources, reads the log,
// previews and looks at dashboards in a headless browser, and, when the caller asked for a change
// (act), deploys a dashboard and its card files, takes a backup, restarts, removes a resource or a
// dashboard, or calls a service.
//
// Three rules hold in every call. The token never leaves this module: it is masked in every result
// and error, and calls whose whole answer is a credential are refused. A change needs `act`, and
// `plan` says what `deploy` would change before anything is changed. And what was there before a
// change is kept in the state folder, so it can be put back.
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseYaml } from "./yaml.mjs";
import { browse, wsWrites } from "./browse.mjs";

export { wsWrites };

const notInThisAsk = (what) =>
  new Error(`not in this ask: ${what} changes Home Assistant, and the caller did not ask for a change (act: true), so nothing was done. Answer what you can, put the plan in the answer, and say that this needs \`ask\` with act: true. Do not look for another way to do it.`);

// ---- small helpers ------------------------------------------------------------------------------

export const stateDir = () => path.join(process.env.ASK_KIT_STATE || path.join(os.homedir(), ".local", "state", "ask-kit"), "home-assistant");
const stamp = () => new Date().toISOString().replace(/[:T]/g, "-").slice(0, 19);
const expandHome = (p) => (p && p.startsWith("~") ? path.join(os.homedir(), p.slice(1)) : p);
const sha1 = (buf) => crypto.createHash("sha1").update(buf).digest("hex");
const q = (s) => "'" + String(s).replace(/'/g, "'\\''") + "'";
const isLocalHost = (h) => /^(localhost|\[?::1\]?|0\.0\.0\.0|127(\.\d+){3})$/.test(h) || h.endsWith(".localhost");

/** Run a program with no shell. `input` is a string, a Buffer or a readable stream for its stdin. */
export function run(cmd, args, { input, timeoutMs = 60_000, binary = false } = {}) {
  return new Promise((resolve) => {
    let p;
    try {
      p = spawn(cmd, args, { stdio: ["pipe", "pipe", "pipe"] });
    } catch (e) {
      return resolve({ code: 127, out: binary ? Buffer.alloc(0) : "", err: e.message });
    }
    const out = [], err = [];
    let timedOut = false;
    const t = setTimeout(() => { timedOut = true; p.kill("SIGKILL"); }, timeoutMs);
    p.stdout.on("data", (d) => out.push(d));
    p.stderr.on("data", (d) => err.push(d));
    p.stdin.on("error", () => {});
    p.on("error", (e) => { clearTimeout(t); resolve({ code: 127, out: binary ? Buffer.alloc(0) : "", err: e.message, timedOut }); });
    p.on("close", (code) => {
      clearTimeout(t);
      const o = Buffer.concat(out);
      resolve({ code, out: binary ? o : o.toString("utf8"), err: Buffer.concat(err).toString("utf8"), timedOut });
    });
    if (input && typeof input.pipe === "function") input.pipe(p.stdin);
    else { if (input != null) p.stdin.write(input); p.stdin.end(); }
  });
}

export function readEnvFile(file) {
  const out = {};
  for (const line of fs.readFileSync(file, "utf8").split(/\r?\n/)) {
    if (/^\s*#/.test(line)) continue;
    const m = /^\s*(?:export\s+)?([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)$/.exec(line);
    if (m) out[m[1]] = m[2].trim().replace(/^(["'])(.*)\1$/, "$2");
  }
  return out;
}

const pick = (vars, names, suffix) => names.map((n) => vars[n]).find(Boolean) ?? Object.entries(vars).find(([k, v]) => k.endsWith(suffix) && v)?.[1];

/**
 * Where Home Assistant is and the token for it. A .env file named by HA_ENV_FILE wins over the
 * environment, and gives both: a HA_URL left in a shell must not send the kit to another Home
 * Assistant with this one's token. The file may say HA_URL and HA_TOKEN (or HA_LONG_LIVED_TOKEN),
 * HASS_SERVER and HASS_TOKEN, or any NAME_HA_URL and NAME_HA_TOKEN (floorplan writes FLOORPLAN_HA_URL).
 */
export function access(settings = {}) {
  const file = expandHome(settings.HA_ENV_FILE || "");
  if (file) {
    if (!fs.existsSync(file)) throw new Error(`HA_ENV_FILE names ${file}, which does not exist`);
    const v = readEnvFile(file);
    const url = pick(v, ["HA_URL", "HASS_SERVER"], "_HA_URL"), token = pick(v, ["HA_TOKEN", "HA_LONG_LIVED_TOKEN", "HASS_TOKEN"], "_HA_TOKEN");
    if (!url || !token) throw new Error(`${file} must hold both the address (HA_URL) and a long-lived access token (HA_TOKEN)`);
    return { url: url.replace(/\/+$/, ""), token, from: file };
  }
  if (!settings.HA_URL || !settings.HA_TOKEN) throw new Error("set HA_URL and HA_TOKEN (a long-lived access token: your profile in Home Assistant, Security), or HA_ENV_FILE naming a .env file that holds them");
  return { url: String(settings.HA_URL).replace(/\/+$/, ""), token: settings.HA_TOKEN, from: "settings" };
}

// Answers that are a credential: refused whatever act says.
const CREDENTIAL_WS = /^auth\/(long_lived_access_token|refresh_tokens|sign_path|delete_refresh_token)$|^hassio\/.*token/;
const READING_POSTS = new Set(["/api/template", "/api/config/core/check_config"]);

// Entity domains, for telling an entity id from other dotted words in a dashboard.
const DOMAINS = "air_quality alarm_control_panel assist_satellite automation binary_sensor button calendar camera climate conversation counter cover date datetime device_tracker event fan group humidifier image input_boolean input_button input_datetime input_number input_select input_text lawn_mower light lock media_player notify number person remote scene schedule script select sensor siren stt sun switch text time timer todo tts update vacuum valve wake_word water_heater weather zone".split(" ");

function lev(a, b) {
  const m = a.length, n = b.length;
  if (!m || !n) return m || n;
  let prev = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    const cur = [i];
    for (let j = 1; j <= n; j++) cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = cur;
  }
  return prev[n];
}

/** The ids most like a missing one: the same object id in another domain first, then the same domain by shared words and spelling. */
export function nearIds(id, ids) {
  const [dom, obj = ""] = id.split(".");
  const other = ids.filter((x) => x.split(".")[1] === obj && x !== id);
  const words = new Set(obj.split("_").filter(Boolean));
  const scored = ids
    .filter((x) => x.startsWith(dom + ".") && x !== id)
    .map((x) => {
      const o = x.split(".")[1];
      const shared = o.split("_").filter((t) => words.has(t)).length;
      const close = 1 - lev(obj, o) / Math.max(obj.length, o.length);
      return { x, score: shared * 2 + close * 3 + (o.includes(obj) || obj.includes(o) ? 2 : 0) };
    })
    .filter((c) => c.score >= 3)
    .sort((a, b) => b.score - a.score)
    .map((c) => c.x);
  return [...new Set([...scored.slice(0, 2), ...other, ...scored.slice(2)])].slice(0, 4);
}

/** Every entity id a dashboard config (or any value) names: in entity, entity_id and entities keys, and in text such as templates. */
export function entitiesIn(value, known = new Set(DOMAINS)) {
  const found = new Set();
  const fromText = (s) => {
    for (const m of String(s).replace(/\bstates\./g, " ").matchAll(/(?<![\w./:-])([a-z][a-z0-9_]*)\.([a-z0-9_]+)\b(?![./-]?\w*\/)/g)) if (known.has(m[1])) found.add(`${m[1]}.${m[2]}`);
  };
  const direct = (v) => {
    if (typeof v === "string" && /^[a-z][a-z0-9_]*\.[a-z0-9_]+$/.test(v.trim())) found.add(v.trim());
    else if (Array.isArray(v)) v.forEach(direct);
    else if (v && typeof v === "object" && typeof v.entity === "string") direct(v.entity);
  };
  const walk = (v) => {
    if (typeof v === "string") return fromText(v);
    if (Array.isArray(v)) return v.forEach(walk);
    if (v && typeof v === "object") {
      for (const [k, x] of Object.entries(v)) {
        if (["entity", "entity_id", "entities"].includes(k)) direct(x);
        walk(x);
      }
    }
  };
  walk(value);
  return [...found].sort();
}

/** The custom card types a config uses (custom:button-card → button-card). */
export function customCards(value) {
  const found = new Set();
  const walk = (v) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") for (const [k, x] of Object.entries(v)) (k === "type" && typeof x === "string" && x.startsWith("custom:") ? found.add(x.slice(7)) : walk(x));
  };
  walk(value);
  return [...found].sort();
}

const norm = (s) => String(s).toLowerCase().replace(/[^a-z0-9]/g, "");
/** The resource's own name: its file name without the extension, query and a "lovelace-" prefix. */
const resourceStem = (url) => path.basename(String(url).split("?")[0]).replace(/\.(m?js|css)$/i, "").replace(/^lovelace-/, "").replace(/\.min$/, "");
/** Does a dashboard config use this resource? Its name in a custom card type, or anywhere in the config (card-mod is used as card_mod:). */
const uses = (configText, cards, url) => {
  const stem = norm(resourceStem(url));
  if (!stem) return false;
  return cards.some((c) => norm(c).includes(stem) || stem.includes(norm(c).replace(/card$/, ""))) || norm(configText).includes(stem);
};

const viewTitles = (c) => (c?.views ?? []).map((v, i) => `${v.title ?? v.path ?? `view ${i + 1}`} (${(v.cards?.length ?? 0) + (v.sections ?? []).reduce((n, x) => n + (x.cards?.length ?? 0), 0)} cards)`);

/** What differs between two dashboard configs, card by card, and the entities one names that the other does not. */
export function configDiff(before, after) {
  const cardsOf = (v) => [...(v.cards ?? []), ...(v.sections ?? []).flatMap((x) => x.cards ?? [])];
  const key = (v) => v.path ?? v.title;
  const va = before?.views ?? [], vb = after?.views ?? [], cards = [];
  vb.forEach((v, i) => {
    const name = v.title ?? v.path ?? `view ${i + 1}`, w = va.find((x) => key(x) === key(v));
    if (!w) return cards.push(`new view ${name}`);
    const ca = cardsOf(w), cb = cardsOf(v);
    cb.forEach((c, j) => JSON.stringify(c) !== JSON.stringify(ca[j]) && cards.push(`${name}: card ${j + 1} (${c.type}) ${ca[j] ? "changed" : "added"}`));
    if (ca.length > cb.length) cards.push(`${name}: ${ca.length - cb.length} cards removed`);
    if (JSON.stringify({ ...v, cards: 0, sections: 0 }) !== JSON.stringify({ ...w, cards: 0, sections: 0 })) cards.push(`${name}: view settings changed`);
  });
  va.forEach((w) => !vb.some((v) => key(v) === key(w)) && cards.push(`view ${w.title ?? w.path} removed`));
  const ea = new Set(entitiesIn(before ?? {})), eb = new Set(entitiesIn(after ?? {}));
  return { cards, entitiesAdded: [...eb].filter((e) => !ea.has(e)), entitiesRemoved: [...ea].filter((e) => !eb.has(e)) };
}

/**
 * A path as given. A relative one is looked up in the caller's folder (HA_CWD: the investigator's own folder is another one),
 * then in this process's folder, then in the kit's folder (the bench's fixtures).
 */
let kitFolder = null, callerFolder = null;
export function resolvePath(p) {
  const given = expandHome(String(p));
  if (path.isAbsolute(given)) return given;
  const tries = [callerFolder, process.cwd(), kitFolder].filter(Boolean).map((d) => path.resolve(d, given));
  return tries.find((t) => fs.existsSync(t)) ?? tries[0];
}

export function readConfigFile(file) {
  const text = fs.readFileSync(resolvePath(file), "utf8");
  if (/\.ya?ml$/i.test(file)) return parseYaml(text.replace(/!(include|secret|env_var)\b/g, "")); // HA's own tags: read as plain text
  return JSON.parse(text);
}

function filesOf(entries) {
  const out = [];
  for (const e of [].concat(entries ?? [])) {
    const p = resolvePath(e);
    if (!fs.existsSync(p)) throw new Error(`no such file or folder: ${p}`);
    if (fs.statSync(p).isDirectory()) {
      const walk = (d, rel) => {
        for (const f of fs.readdirSync(d)) {
          if (f.startsWith(".")) continue;
          const full = path.join(d, f), r = rel ? `${rel}/${f}` : f;
          fs.statSync(full).isDirectory() ? walk(full, r) : out.push({ from: full, as: r });
        }
      };
      walk(p, "");
    } else out.push({ from: p, as: path.basename(p) });
  }
  return out.map((f) => {
    const buf = fs.readFileSync(f.from);
    return { ...f, bytes: buf.length, sha: sha1(buf) };
  });
}

/** Give every /local/<folder>/<file> the config names a ?v= of that file's content, so phones fetch a changed file again. */
export function stampConfig(config, folder, files) {
  const by = new Map(files.map((f) => [f.as, f.sha.slice(0, 8)]));
  const re = new RegExp(`/local/${folder.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/([^\\s"'?)#]+)(\\?v=[\\w.-]*)?`, "g");
  const walk = (v) => {
    if (typeof v === "string") return v.replace(re, (m, rel) => (by.has(rel) ? `/local/${folder}/${rel}?v=${by.get(rel)}` : m));
    if (Array.isArray(v)) return v.map(walk);
    if (v && typeof v === "object") return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, walk(x)]));
    return v;
  };
  return walk(config);
}

/** What a camera answered: its type and size in pixels, from the bytes; null when they are not a JPEG, PNG, GIF or WebP. */
export function imageInfo(buf) {
  if (buf.length > 24 && buf.readUInt32BE(0) === 0x89504e47) return { type: "png", width: buf.readUInt32BE(16), height: buf.readUInt32BE(20) };
  if (buf.length > 10 && buf.toString("latin1", 0, 4) === "GIF8") return { type: "gif", width: buf.readUInt16LE(6), height: buf.readUInt16LE(8) };
  if (buf.length > 12 && buf.toString("latin1", 0, 4) === "RIFF" && buf.toString("latin1", 8, 12) === "WEBP") return { type: "webp" };
  if (buf.length < 4 || buf.readUInt16BE(0) !== 0xffd8) return null;
  for (let i = 2; i + 9 < buf.length && buf[i] === 0xff; i += 2 + buf.readUInt16BE(i + 2)) {
    const m = buf[i + 1];
    if (m >= 0xc0 && m <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(m)) return { type: "jpg", width: buf.readUInt16BE(i + 7), height: buf.readUInt16BE(i + 5) };
  }
  return { type: "jpg" };
}

// The attributes a question about a device asks for: what it can be set to, and where it is.
const DEVICE_ATTRS = ["options", "min", "max", "step", "latitude", "longitude", "gps_accuracy"];

/**
 * Devices joined with their area, integrations and entities. Words separated by spaces must all match; a comma starts another
 * search ("shelly, sonoff"). They match a device's name, maker, model, area and integrations.
 */
export function joinDevices({ devs, ents, states, areas, entries = [] }, words = "", { area, limit = 40 } = {}) {
  const searches = String(words).toLowerCase().split(",").map((s) => s.split(/\s+/).filter(Boolean)).filter((s) => s.length);
  const hit = (...parts) => {
    const text = parts.flat().filter(Boolean).join(" ").toLowerCase();
    return !searches.length || searches.some((s) => s.every((w) => text.includes(w)));
  };
  const areaName = new Map(areas.map((a) => [a.area_id, a.name])), state = new Map(states.map((s) => [s.entity_id, s]));
  const entry = new Map(entries.map((e) => [e.entry_id, e])), of = Map.groupBy(ents, (e) => e.device_id);
  const all = devs
    .map((d) => {
      const mine = of.get(d.id) ?? [];
      return {
        name: d.name_by_user || d.name,
        maker: d.manufacturer ?? null,
        model: d.model ?? null,
        area: areaName.get(d.area_id) ?? null,
        integrations: [...new Set([...(d.config_entries ?? []).map((id) => entry.get(id)?.domain), ...mine.map((e) => e.platform)].filter(Boolean))],
        ...(d.disabled_by ? { disabledBy: d.disabled_by } : {}),
        entities: mine.map((e) => {
          const s = state.get(e.entity_id), a = s?.attributes ?? {};
          const attrs = Object.fromEntries(DEVICE_ATTRS.filter((k) => a[k] !== undefined && (k !== "options" || !e.entity_id.startsWith("sensor."))).map((k) => [k, a[k]]));
          return { id: e.entity_id, state: s?.state ?? null, unit: a.unit_of_measurement ?? null, ...(e.disabled_by ? { disabledBy: e.disabled_by } : {}), ...(Object.keys(attrs).length ? { attributes: attrs } : {}) };
        }),
      };
    })
    .filter((d) => (!area || (d.area ?? "").toLowerCase().includes(String(area).toLowerCase())) && hit(d.name, d.maker, d.model, d.area, d.integrations));
  return {
    devices: all.slice(0, limit),
    total: all.length,
    integrations: entries.filter((e) => hit(e.domain, e.title)).map((e) => ({ domain: e.domain, title: e.title, state: e.state })),
  };
}

// ---- the client -----------------------------------------------------------------------------------

export function make({ settings = {}, act = false, kitDir } = {}) {
  kitFolder = kitDir ?? kitFolder;
  callerFolder = settings.HA_CWD || callerFolder;
  let who = null;
  const conn = () => (who ??= access(settings));
  const mask = (s) => {
    const t = who?.token;
    return t ? String(s).split(t).join("‹token›") : String(s);
  };
  const scrub = (v) => {
    const t = who?.token;
    if (!t || v == null) return v;
    const s = JSON.stringify(v);
    return s && s.includes(t) ? JSON.parse(s.split(t).join("‹token›")) : v;
  };
  const guard = (fn) => async (...a) => {
    try {
      return scrub(await fn(...a));
    } catch (e) {
      throw new Error(mask(e?.message ?? e));
    }
  };
  const needAct = (what) => {
    if (!act) throw notInThisAsk(what);
  };

  // REST
  async function rest(method, p, body, { timeoutMs = 30_000 } = {}) {
    const { url, token, from } = conn();
    let r;
    try {
      r = await fetch(url + p, { method, headers: { Authorization: `Bearer ${token}`, ...(body !== undefined ? { "Content-Type": "application/json" } : {}) }, body: body !== undefined ? JSON.stringify(body) : undefined, signal: AbortSignal.timeout(timeoutMs) });
    } catch (e) {
      throw new Error(`Home Assistant at ${url} does not answer (${e.cause?.code || e.name}: ${e.cause?.message || e.message})`);
    }
    if (r.status === 401) throw new Error(`Home Assistant at ${url} refused the token (401; it came from ${from}). Use a long-lived access token: inside the Terminal & SSH add-on, SUPERVISOR_TOKEN gets 401 from this API.`);
    if (r.ok && /^(image|video|audio)\/|^application\/octet-stream/.test(r.headers.get("content-type") ?? "")) return Buffer.from(await r.arrayBuffer()); // as text it would be damaged
    const text = await r.text();
    if (!r.ok) throw new Error(`${method} ${p}: ${r.status} ${text.slice(0, 300)}`);
    try { return JSON.parse(text); } catch { return text; }
  }

  // Websocket: one connection per call; it is closed when the call ends, so nothing keeps a shot running.
  async function socket() {
    const { url, token, from } = conn();
    const ws = new WebSocket(url.replace(/^http/, "ws") + "/api/websocket");
    let n = 0;
    const waiting = new Map();
    const version = await new Promise((resolve, reject) => {
      const t = setTimeout(() => reject(new Error(`Home Assistant at ${url} did not answer on its websocket within 20 s`)), 20_000);
      ws.onerror = (e) => { clearTimeout(t); reject(new Error(`Home Assistant at ${url} does not answer on its websocket (${e?.message || e?.error?.message || "connection failed"})`)); };
      ws.onclose = () => { for (const w of waiting.values()) w.reject(new Error("Home Assistant closed the websocket")); waiting.clear(); };
      ws.onmessage = (ev) => {
        const m = JSON.parse(ev.data);
        if (m.type === "auth_required") ws.send(JSON.stringify({ type: "auth", access_token: token }));
        else if (m.type === "auth_ok") { clearTimeout(t); resolve(m.ha_version); }
        else if (m.type === "auth_invalid") { clearTimeout(t); reject(new Error(`Home Assistant at ${url} refused the token (it came from ${from}): ${m.message}. Use a long-lived access token; SUPERVISOR_TOKEN gets 401.`)); }
        else if (m.type === "result" && waiting.has(m.id)) {
          const w = waiting.get(m.id);
          waiting.delete(m.id);
          m.success ? w.resolve(m.result) : w.reject(Object.assign(new Error(`${w.type}: ${m.error?.message ?? "failed"}`), { code: m.error?.code }));
        }
      };
    });
    const ask = (type, data = {}, { timeoutMs = 60_000 } = {}) =>
      new Promise((resolve, reject) => {
        const id = ++n;
        const t = setTimeout(() => { waiting.delete(id); reject(new Error(`${type}: no answer within ${timeoutMs / 1000} s`)); }, timeoutMs);
        waiting.set(id, { type, resolve: (v) => { clearTimeout(t); resolve(v); }, reject: (e) => { clearTimeout(t); reject(e); } });
        ws.send(JSON.stringify({ id, type, ...data }));
      });
    return { version, ask, close: () => ws.close() };
  }
  const withSocket = async (fn) => {
    const s = await socket();
    try {
      return await fn(s.ask, s.version);
    } finally {
      s.close();
    }
  };

  // A shell on the Home Assistant machine.
  async function findContainer() {
    const u = new URL(conn().url);
    if (!isLocalHost(u.hostname)) return null;
    const port = u.port || (u.protocol === "https:" ? "443" : "80");
    const r = await run("docker", ["ps", "--format", "{{.Names}}\t{{.Image}}\t{{.Ports}}"], { timeoutMs: 10_000 });
    if (r.code !== 0) return null;
    const rows = r.out.split("\n").filter(Boolean).map((l) => l.split("\t"));
    const ha = rows.filter(([, image]) => /home-?assistant/i.test(image));
    return (ha.find(([, , ports]) => new RegExp(`:${port}->`).test(ports ?? "")) ?? ha.find(([, , ports]) => !ports && port === "8123"))?.[0] ?? null;
  }
  let routeCache;
  async function hostRoute() {
    if (routeCache !== undefined) return routeCache;
    if (settings.HA_SSH) {
      const h = settings.HA_SSH;
      return (routeCache = { kind: "ssh", name: h, run: (cmd, o) => run("ssh", ["-o", "BatchMode=yes", "-o", "ConnectTimeout=10", h, cmd], o) });
    }
    const c = settings.HA_CONTAINER || (await findContainer());
    if (c) return (routeCache = { kind: "docker", name: c, run: (cmd, o) => run("docker", ["exec", "-i", c, "sh", "-c", cmd], o) });
    return (routeCache = null);
  }
  const noRoute = "no way onto the Home Assistant machine: set HA_SSH to the name ssh knows it by (Home Assistant OS with the Terminal & SSH add-on), or run Home Assistant in a Docker container on this machine (found from HA_URL's port, or named by HA_CONTAINER)";

  // Everything about the entities, joined: states, the entity, device and area registries.
  async function inventory() {
    return withSocket(async (ask) => {
      const [states, config] = await Promise.all([ask("get_states"), ask("get_config")]);
      let ents = [], devs = [], areas = [], registry = true;
      try {
        [ents, devs, areas] = await Promise.all([ask("config/entity_registry/list"), ask("config/device_registry/list"), ask("config/area_registry/list")]);
      } catch {
        registry = false; // a token of a user who is not an administrator
      }
      const areaName = new Map(areas.map((a) => [a.area_id, a.name]));
      const dev = new Map(devs.map((d) => [d.id, d]));
      const reg = new Map(ents.map((e) => [e.entity_id, e]));
      const list = states.map((s) => {
        const e = reg.get(s.entity_id), d = e?.device_id ? dev.get(e.device_id) : null;
        return {
          id: s.entity_id,
          state: s.state,
          name: s.attributes?.friendly_name ?? null,
          area: areaName.get(e?.area_id ?? d?.area_id) ?? null,
          device: d ? d.name_by_user || d.name : null,
          integration: e?.platform ?? null,
          unit: s.attributes?.unit_of_measurement ?? null,
          changed: s.last_changed,
        };
      });
      const disabled = ents.filter((e) => e.disabled_by && !states.some((s) => s.entity_id === e.entity_id)).map((e) => ({ id: e.entity_id, disabledBy: e.disabled_by, integration: e.platform }));
      return { list, disabled, registry, timeZone: config.time_zone, version: config.version, locationName: config.location_name };
    });
  }

  const localTime = (iso, tz) => {
    try {
      return new Date(iso).toLocaleString("sv-SE", { timeZone: tz, hour12: false });
    } catch {
      return iso;
    }
  };

  async function loadConfig({ dashboard, file, config }) {
    if (config) return { config, source: "the config given" };
    if (file) return { config: readConfigFile(file), source: resolvePath(file) };
    if (dashboard) {
      const c = await withSocket((ask) => ask("lovelace/config", { url_path: dashboard === "lovelace" ? null : dashboard }).catch((e) => (e.code === "config_not_found" ? null : Promise.reject(e))));
      if (!c) throw new Error(`dashboard ${dashboard} has no saved config: Home Assistant makes it up from the entities (auto-generated), so there is nothing to check`);
      return { config: c, source: `dashboard ${dashboard}` };
    }
    throw new Error("name a dashboard (its url_path), a file (JSON or YAML) or a config");
  }

  async function check({ entities, dashboard, file, config } = {}) {
    const inv = await inventory();
    const have = new Map(inv.list.map((e) => [e.id, e]));
    const known = new Set([...DOMAINS, ...inv.list.map((e) => e.id.split(".")[0])]);
    let named = [], source = "the entities given", cards = [];
    if (entities) named = [].concat(entities).map(String);
    else {
      const got = await loadConfig({ dashboard, file, config });
      named = entitiesIn(got.config, known);
      cards = customCards(got.config);
      source = got.source;
    }
    const ids = [...have.keys()];
    const disabled = new Map(inv.disabled.map((d) => [d.id, d]));
    const missing = [], unavailable = [], off = [];
    for (const id of named) {
      if (have.has(id)) {
        const s = have.get(id).state;
        if (s === "unavailable" || s === "unknown") unavailable.push({ id, state: s, name: have.get(id).name });
      } else if (disabled.has(id)) off.push(disabled.get(id));
      else missing.push({ id, near: nearIds(id, ids).map((x) => `${x} (${have.get(x)?.name ?? "no name"})`) });
    }
    let resources = null;
    if (cards.length) {
      resources = await withSocket((ask) => ask("lovelace/resources").catch(() => []));
    }
    return {
      homeAssistant: conn().url,
      source,
      named: named.length,
      ok: named.length - missing.length - unavailable.length - off.length,
      missing,
      unavailable,
      disabled: off,
      ...(cards.length ? { customCards: cards.map((c) => ({ type: `custom:${c}`, resource: resources.find((r) => uses("", [c], r.url))?.url ?? null })) } : {}),
      ...(cards.length && cards.some((c) => !resources.find((r) => uses("", [c], r.url))) ? { note: "a custom card with no resource that names it may still come from a bundle; preview shows a card that does not load as an error card" } : {}),
    };
  }

  async function find(words = "", { domain, area, limit = 40 } = {}) {
    const inv = await inventory();
    const ws = String(words).toLowerCase().split(/\s+/).filter(Boolean);
    const hay = (e) => `${e.id} ${e.id.replace(/[._]/g, " ")} ${e.name ?? ""} ${e.area ?? ""} ${e.device ?? ""} ${e.integration ?? ""}`.toLowerCase();
    let pool = inv.list.filter((e) => (!domain || e.id.startsWith(domain + ".")) && (!area || (e.area ?? "").toLowerCase().includes(String(area).toLowerCase())));
    let hits = pool.filter((e) => ws.every((w) => hay(e).includes(w)));
    let partial = false;
    if (!hits.length && ws.length > 1) {
      partial = true;
      hits = pool.map((e) => ({ e, n: ws.filter((w) => hay(e).includes(w)).length })).filter((x) => x.n).sort((a, b) => b.n - a.n).map((x) => x.e);
    }
    const disabled = inv.disabled.filter((d) => ws.every((w) => d.id.includes(w)));
    return {
      homeAssistant: conn().url,
      matches: hits.slice(0, limit).map((e) => ({ id: e.id, state: e.state, name: e.name, area: e.area, device: e.device, integration: e.integration, unit: e.unit })),
      total: hits.length,
      ...(partial ? { note: "no entity matched every word; these match some of them" } : {}),
      ...(disabled.length ? { disabled } : {}),
      ...(inv.registry ? {} : { note2: "the token's user is not an administrator: areas, devices and integrations are not known" }),
    };
  }

  async function devices(words = "", { area, limit = 40 } = {}) {
    return withSocket(async (ask) => {
      const [devs, ents, states, areas, entries] = await Promise.all([ask("config/device_registry/list"), ask("config/entity_registry/list"), ask("get_states"), ask("config/area_registry/list"), ask("config_entries/get").catch(() => null)]);
      return { homeAssistant: conn().url, ...joinDevices({ devs, ents, states, areas, entries: entries ?? [] }, words, { area, limit }), ...(entries ? {} : { note: "this token may not list the integrations" }) };
    });
  }

  // Pictures from a camera, saved as they came. The default folder is the kit's own: an investigator's folder is removed after the ask.
  async function still({ entity, file, wait = 0, count = 1, every = 10 } = {}) {
    if (!/^(camera|image)\.[a-z0-9_]+$/.test(entity ?? "")) throw new Error("name a camera entity, such as camera.front_door");
    const { time_zone: tz } = await rest("GET", "/api/config");
    const sleep = (s) => new Promise((r) => setTimeout(r, s * 1000));
    const target = file ? resolvePath(file) : null, stills = [];
    if (wait > 0) await sleep(wait);
    for (let i = 1; i <= count; i++) {
      if (i > 1) await sleep(every);
      const buf = await rest("GET", `/api/${entity.split(".")[0]}_proxy/${entity}`);
      const at = new Date().toISOString(), info = Buffer.isBuffer(buf) ? imageInfo(buf) : null;
      if (!info) throw new Error(`${entity} did not answer with a picture (${Buffer.isBuffer(buf) ? `${buf.length} bytes of another kind` : String(buf).slice(0, 200)})`);
      const ext = target ? path.extname(target) : `.${info.type}`;
      const base = target ? target.slice(0, target.length - ext.length) : path.join(stateDir(), "stills", `${entity.split(".")[1]}-${stamp()}`);
      const to = `${base}${count > 1 ? `-${i}` : ""}${ext}`;
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.writeFileSync(to, buf);
      stills.push({ path: to, bytes: buf.length, ...info, takenAt: localTime(at, tz) });
    }
    return { homeAssistant: conn().url, entity, timeZone: tz, stills };
  }

  async function history(entities, { hours = 24, since, until } = {}) {
    const ids = [].concat(entities ?? []).map(String).filter(Boolean);
    if (!ids.length) throw new Error("name one or more entity ids");
    const end = until ? new Date(until) : new Date();
    const start = since ? new Date(since) : new Date(end.getTime() - Number(hours) * 3600_000);
    const [rows, tz] = await Promise.all([
      rest("GET", `/api/history/period/${encodeURIComponent(start.toISOString())}?filter_entity_id=${encodeURIComponent(ids.join(","))}&end_time=${encodeURIComponent(end.toISOString())}&minimal_response&no_attributes`, undefined, { timeoutMs: 60_000 }),
      withSocket((ask) => ask("get_config")).then((c) => c.time_zone).catch(() => "UTC"),
    ]);
    const byId = new Map();
    for (const series of rows ?? []) {
      const id = series[0]?.entity_id;
      if (id) byId.set(id, series);
    }
    return {
      homeAssistant: conn().url,
      timeZone: tz,
      from: localTime(start, tz),
      to: localTime(end, tz),
      entities: ids.map((id) => {
        const s = byId.get(id);
        if (!s) return { id, note: "no history in this window: the entity does not exist, or the recorder leaves it out" };
        const points = s.map((p) => ({ state: p.state, at: new Date(p.last_changed ?? p.last_updated) }));
        const time = {};
        points.forEach((p, i) => {
          const from = Math.max(p.at.getTime(), start.getTime()), to = (points[i + 1]?.at ?? end).getTime();
          time[p.state] = (time[p.state] ?? 0) + Math.max(0, to - from);
        });
        const changes = points.filter((p) => p.at >= start).length;
        return {
          id,
          now: points.at(-1).state,
          changes,
          hoursIn: Object.fromEntries(Object.entries(time).map(([k, v]) => [k, Math.round((v / 3600_000) * 100) / 100]).filter(([, h]) => h > 0)),
          timeline: points.slice(-25).map((p) => ({ state: p.state, at: localTime(p.at, tz) })),
          ...(points.length > 25 ? { earlier: points.length - 25 } : {}),
        };
      }),
    };
  }

  async function dashboards() {
    return withSocket(async (ask) => {
      const [list, info, resources] = await Promise.all([ask("lovelace/dashboards/list"), ask("lovelace/info").catch(() => ({})), ask("lovelace/resources").catch(() => [])]);
      const all = [{ url_path: "lovelace", title: "Overview", mode: info.mode ?? "storage", default: true }, ...list];
      const boards = [];
      for (const d of all) {
        let config = null, err = null;
        try {
          config = await ask("lovelace/config", { url_path: d.default ? null : d.url_path });
        } catch (e) {
          err = e.code === "config_not_found" ? "auto-generated: no saved config" : e.message;
        }
        const cards = config ? customCards(config) : [];
        const views = config?.views ?? [];
        const countCards = (v) => (v.cards?.length ?? 0) + (v.sections ?? []).reduce((n, s) => n + (s.cards?.length ?? 0), 0);
        boards.push({
          url_path: d.url_path,
          title: d.title,
          mode: d.mode ?? "storage",
          ...(d.default ? { default: true } : {}),
          ...(err ? { config: err } : config.strategy ? { config: `made by the ${config.strategy.type} strategy` } : { views: views.length, cards: views.reduce((n, v) => n + countCards(v), 0), customCards: cards, entities: entitiesIn(config).length }),
          text: config ? JSON.stringify(config) : "",
          cardList: cards,
        });
      }
      const res = resources.map((r) => {
        const usedBy = boards.filter((b) => b.text && uses(b.text, b.cardList, r.url)).map((b) => b.url_path);
        return { id: r.id, url: r.url, type: r.type ?? r.res_type, usedBy };
      });
      return {
        homeAssistant: conn().url,
        resourceMode: info.resource_mode ?? "storage",
        dashboards: boards.map(({ text, cardList, ...b }) => b),
        resources: res,
        unused: res.filter((r) => !r.usedBy.length).map((r) => r.url),
        note: "every registered resource loads on every dashboard, so unused ones slow phones. A resource used without a card type (a theme, card-mod, a helper loaded by another card) may show as unused: check before removing",
      };
    });
  }

  async function backups() {
    return withSocket(async (ask) => {
      const info = await ask("backup/info");
      const list = (info.backups ?? []).map((b) => ({ id: b.backup_id, name: b.name, date: b.date, bytes: Object.values(b.agents ?? {})[0]?.size ?? b.size ?? null, agents: Object.keys(b.agents ?? {}) })).sort((a, b) => String(b.date).localeCompare(String(a.date)));
      return { state: info.state, backups: list, newest: list[0] ?? null };
    });
  }

  async function backup({ name } = {}) {
    needAct("a backup");
    const label = name || `before a change by ask-kit ${stamp()}`;
    const t0 = Date.now();
    try {
      const out = await withSocket(async (ask) => {
        const agents = (await ask("backup/agents/info")).agents ?? [];
        const local = agents.filter((a) => /\.local$/.test(a.agent_id)).map((a) => a.agent_id);
        const ids = local.length ? local : agents.slice(0, 1).map((a) => a.agent_id);
        if (!ids.length) throw new Error("Home Assistant has no backup location");
        const before = new Set(((await ask("backup/info")).backups ?? []).map((b) => b.backup_id));
        await ask("backup/generate", { agent_ids: ids, include_homeassistant: true, include_database: true, name: label }, { timeoutMs: 60_000 });
        for (;;) {
          await new Promise((r) => setTimeout(r, 3000));
          const info = await ask("backup/info");
          const made = (info.backups ?? []).find((b) => !before.has(b.backup_id));
          if (made && info.state === "idle") return { id: made.backup_id, name: made.name, date: made.date, bytes: Object.values(made.agents ?? {})[0]?.size ?? null, agents: Object.keys(made.agents ?? {}), via: "backup/generate" };
          if (info.state === "idle" && !made && Date.now() - t0 > 15_000) throw new Error(`the backup did not appear (last event: ${JSON.stringify(info.last_action_event ?? null)})`);
          if (Date.now() - t0 > 15 * 60_000) return { still: "running after 15 minutes; it is not finished", via: "backup/generate" };
        }
      });
      return { ...out, seconds: Math.round((Date.now() - t0) / 1000) };
    } catch (e) {
      const route = await hostRoute();
      if (route?.kind !== "ssh") throw e;
      const r = await route.run(`ha backups new --name ${q(label)}`, { timeoutMs: 30 * 60_000 });
      if (r.code !== 0) throw new Error(`backup/generate failed (${e.message}), and so did \`ha backups new\` over ssh: ${r.err || r.out}`);
      return { via: "ha backups new", said: r.out.trim().slice(-500), seconds: Math.round((Date.now() - t0) / 1000) };
    }
  }

  function keep(name, data) {
    const dir = path.join(stateDir(), "before", new URL(conn().url).host.replace(/[^\w.-]/g, "_"));
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `${name}-${stamp()}${Buffer.isBuffer(data) ? ".tar" : ".json"}`);
    fs.writeFileSync(file, Buffer.isBuffer(data) ? data : JSON.stringify(data, null, 1));
    return file;
  }

  /** What deploy would change, change by change, and what stops it. Changes nothing. */
  async function plan(o = {}) {
    const { dashboard, title, icon } = o;
    const blocked = [];
    const out = { homeAssistant: conn().url };
    let config = null;
    if (o.config || o.file) config = (await loadConfig(o)).config;
    const files = o.files ? filesOf(o.files) : [];
    const folder = String(o.folder ?? dashboard ?? "").replace(/^\/+|\/+$/g, "");
    if (files.length && !/^[\w.-]+(\/[\w.-]+)*$/.test(folder)) blocked.push(`files need a folder under /config/www: a name such as "${dashboard || "my-cards"}"`);
    if (files.length && folder) config &&= stampConfig(config, folder, files);
    if (!dashboard && config) blocked.push("name the dashboard (its url_path) the config is for");
    if (!config && !files.length && !o.resources) blocked.push("nothing to deploy: give a config or file for the dashboard, files, or resources");

    const live = await withSocket(async (ask) => {
      const [list, info, resources, back] = await Promise.all([ask("lovelace/dashboards/list"), ask("lovelace/info").catch(() => ({})), ask("lovelace/resources").catch(() => []), ask("backup/info").catch(() => null)]);
      const there = dashboard ? (dashboard === "lovelace" ? { url_path: "lovelace", mode: info.mode ?? "storage", default: true } : list.find((d) => d.url_path === dashboard)) : null;
      let before = null;
      if (there) before = await ask("lovelace/config", { url_path: there.default ? null : dashboard }).catch(() => null);
      return { list, info, resources, back, there, before };
    });

    if (config) {
      const chk = await check({ config });
      out.entities = { named: chk.named, missing: chk.missing, unavailable: chk.unavailable, disabled: chk.disabled };
      if (chk.missing.length) blocked.push(`${chk.missing.length} entities the dashboard names are not in Home Assistant: ${chk.missing.map((m) => m.id).join(", ")}`);
      if (!live.there) {
        if (!/-/.test(dashboard)) blocked.push(`a new dashboard's url_path must contain a hyphen: "${dashboard}" has none`);
        out.dashboard = { action: "create", url_path: dashboard, title: title ?? config.title ?? dashboard, icon: icon ?? "mdi:view-dashboard", views: viewTitles(config) };
      } else if ((live.there.mode ?? "storage") === "yaml") {
        blocked.push(`dashboard ${dashboard} is kept in YAML (mode: yaml): Home Assistant does not let it be saved through its API. Put the config in its YAML file by hand`);
        out.dashboard = { action: "none: YAML mode", url_path: dashboard };
      } else {
        const same = JSON.stringify(live.before) === JSON.stringify(config);
        out.dashboard = { action: same ? "unchanged" : "replace its config", url_path: dashboard, viewsBefore: viewTitles(live.before), viewsAfter: viewTitles(config), ...(same ? {} : { changes: configDiff(live.before, config) }) };
      }
    }

    let route = null;
    if (files.length) {
      route = await hostRoute();
      if (!route) blocked.push(`files cannot be copied: ${noRoute}`);
      else {
        const www = `/config/www/${folder}`;
        const r = await route.run(`test -d /config/www && echo www; test -d ${q(www)} && cd ${q(www)} && find . -type f -exec sha1sum {} +`, { timeoutMs: 30_000 });
        if (r.code === 255 && route.kind === "ssh") blocked.push(`ssh ${route.name} failed: ${r.err.trim()}`);
        const there = new Map(r.out.split("\n").map((l) => /^([0-9a-f]{40})\s+\.\/(.+)$/.exec(l)).filter(Boolean).map((m) => [m[2], m[1]]));
        out.files = {
          to: `${route.kind === "ssh" ? `ssh ${route.name}` : `container ${route.name}`}:${www}`,
          servedAt: `/local/${folder}/`,
          new: files.filter((f) => !there.has(f.as)).map((f) => f.as),
          changed: files.filter((f) => there.has(f.as) && there.get(f.as) !== f.sha).map((f) => f.as),
          same: files.filter((f) => there.get(f.as) === f.sha).length,
          ...(/^www$/m.test(r.out) ? {} : { note: "/config/www does not exist yet: Home Assistant serves /local/ only after a restart once it is made. Deploy does not restart" }),
        };
      }
    }

    if (o.resources) {
      if ((live.info.resource_mode ?? "storage") === "yaml") blocked.push("card resources are kept in YAML (lovelace: resources: in configuration.yaml): add them there by hand");
      out.resources = [].concat(o.resources).map((r) => {
        const f = files.find((x) => x.as === r || x.as === path.basename(String(r)));
        const url = f ? `/local/${folder}/${f.as}?v=${f.sha.slice(0, 8)}` : String(r);
        if (!f && !/^(\/|https?:)/.test(url)) blocked.push(`resource ${r} is neither one of the files deployed nor a URL`);
        const type = /\.css(\?|$)/.test(url) ? "css" : "module";
        const was = live.resources.find((x) => x.url.split("?")[0] === url.split("?")[0]);
        return { action: !was ? "register" : was.url === url ? "unchanged" : "point at the new address", url, type, ...(was && was.url !== url ? { was: was.url, id: was.id } : was ? { id: was.id } : {}) };
      });
    }

    const newest = live.back?.backups?.map((b) => b.date).sort().at(-1) ?? null;
    out.backup = live.back ? { newest, takeOneFirst: !newest || Date.now() - new Date(newest).getTime() > 24 * 3600_000 } : { note: "the backup integration does not answer; take one by hand first (Settings, System, Backups)" };
    out.keeps = "the dashboard's config and the resource list as they are now, and every file it replaces, in " + path.join(stateDir(), "before");
    out.blocked = blocked;
    out.ready = !blocked.length;
    out._ = { config, files, folder, live, route };
    return out;
  }

  async function deploy(o = {}) {
    needAct("deploy");
    const p = await plan(o);
    const { _: x, ...shown } = p;
    if (!p.ready) return { done: false, plan: shown, why: p.blocked };
    const done = [], kept = [];
    if (p.backup.takeOneFirst) {
      const b = await backup({ name: `before deploying ${o.dashboard ?? o.folder}` });
      done.push(`took a backup first: ${b.name ?? b.via} (${b.seconds} s)`);
    }
    if (o.dashboard && x.live.there) kept.push(keep(o.dashboard, x.live.before));
    if (o.resources) kept.push(keep("resources", x.live.resources));
    if (x.files.length) {
      const www = `/config/www/${x.folder}`;
      const replace = p.files.changed;
      if (replace.length) {
        const old = await x.route.run(`cd ${q(www)} && tar -cf - -- ${replace.map(q).join(" ")}`, { binary: true, timeoutMs: 120_000 });
        if (old.code === 0) kept.push(keep(`${x.folder.replace(/\//g, "_")}-files`, old.out));
      }
      const send = x.files.filter((f) => p.files.new.includes(f.as) || replace.includes(f.as));
      if (send.length) {
        const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "ha-deploy-"));
        try {
          for (const f of send) {
            fs.mkdirSync(path.dirname(path.join(tmp, f.as)), { recursive: true });
            fs.copyFileSync(f.from, path.join(tmp, f.as));
          }
          const tar = spawn("tar", ["-C", tmp, "-cf", "-", "."], { stdio: ["ignore", "pipe", "ignore"] });
          const r = await x.route.run(`mkdir -p ${q(www)} && tar -C ${q(www)} -xf -`, { input: tar.stdout, timeoutMs: 300_000 });
          if (r.code !== 0) throw new Error(`copying the files failed: ${r.err || r.out}`);
        } finally {
          fs.rmSync(tmp, { recursive: true, force: true });
        }
        done.push(`copied ${send.length} files to ${p.files.to}`);
      }
    }
    await withSocket(async (ask) => {
      for (const r of p.resources ?? []) {
        if (r.action === "register") { await ask("lovelace/resources/create", { res_type: r.type, url: r.url }); done.push(`registered ${r.url}`); }
        else if (r.action === "point at the new address") { await ask("lovelace/resources/update", { resource_id: r.id, res_type: r.type, url: r.url }); done.push(`moved resource ${r.was} to ${r.url}`); }
      }
      if (p.dashboard?.action === "create") {
        await ask("lovelace/dashboards/create", { url_path: o.dashboard, title: p.dashboard.title, icon: p.dashboard.icon, show_in_sidebar: true, require_admin: false });
        done.push(`made dashboard ${o.dashboard}`);
      }
      if (x.config && p.dashboard && p.dashboard.action !== "unchanged") {
        await ask("lovelace/config/save", { url_path: o.dashboard === "lovelace" ? null : o.dashboard, config: x.config });
        done.push(`saved the config of ${o.dashboard}`);
      }
    });
    return { done: true, changed: done, kept, address: o.dashboard ? `${conn().url}/${o.dashboard}` : null, plan: shown, after: "phones keep old files until the page is pulled to refresh or the app is closed and opened" };
  }

  async function remove({ resource, dashboard } = {}) {
    needAct("removing a resource or a dashboard");
    return withSocket(async (ask) => {
      const done = [], kept = [];
      if (resource) {
        const all = await ask("lovelace/resources");
        const r = all.find((x) => x.id === resource || x.url === resource || x.url.split("?")[0] === String(resource).split("?")[0]);
        if (!r) throw new Error(`no registered resource ${resource}`);
        kept.push(keep("resources", all));
        await ask("lovelace/resources/delete", { resource_id: r.id });
        done.push(`unregistered ${r.url}`);
      }
      if (dashboard) {
        const d = (await ask("lovelace/dashboards/list")).find((x) => x.url_path === dashboard);
        if (!d) throw new Error(`no dashboard ${dashboard} (the default Overview cannot be removed)`);
        kept.push(keep(dashboard, await ask("lovelace/config", { url_path: dashboard }).catch(() => null)));
        await ask("lovelace/dashboards/delete", { dashboard_id: d.id });
        done.push(`removed dashboard ${dashboard}`);
      }
      return { done, kept };
    });
  }

  async function restart() {
    needAct("a restart");
    const c = await rest("POST", "/api/config/core/check_config");
    if (c.result !== "valid") throw new Error(`the configuration is not valid, so Home Assistant was not restarted: ${c.errors ?? JSON.stringify(c)}`);
    const t0 = Date.now();
    await rest("POST", "/api/services/homeassistant/restart", {}).catch(() => {});
    let down = false;
    while (Date.now() - t0 < 5 * 60_000) {
      await new Promise((r) => setTimeout(r, 2000));
      const up = await rest("GET", "/api/", undefined, { timeoutMs: 3000 }).then(() => true, () => false);
      if (!up) down = true;
      else if (down || Date.now() - t0 > 20_000) return { checked: "valid", restarted: true, seconds: Math.round((Date.now() - t0) / 1000) };
    }
    return { checked: "valid", restarted: "asked for, but Home Assistant has not answered for 5 minutes" };
  }

  async function call(domain, service, data = {}) {
    needAct(`${domain}.${service}`);
    const changed = await rest("POST", `/api/services/${domain}/${service}`, data);
    return { called: `${domain}.${service}`, changed: (Array.isArray(changed) ? changed : changed?.changed_states ?? []).map((s) => ({ id: s.entity_id, state: s.state })) };
  }

  async function logs({ grep, lines = 150, since } = {}) {
    const route = await hostRoute();
    let source, text = "";
    if (route?.kind === "ssh") {
      const r = await route.run("ha core logs", { timeoutMs: 60_000 });
      if (r.code === 0 && r.out.trim()) { source = `ssh ${route.name} ha core logs`; text = r.out; }
      else {
        const f = await route.run("tail -n 5000 /config/home-assistant.log", { timeoutMs: 30_000 });
        source = `ssh ${route.name} tail /config/home-assistant.log`;
        text = f.out;
        if (!text.trim()) source += ` (empty; ha core logs said: ${(r.err || r.out).trim().slice(0, 200)})`;
      }
    } else if (route?.kind === "docker") {
      const r = await run("docker", ["logs", "--tail", "5000", ...(since ? ["--since", String(since)] : []), route.name], { timeoutMs: 30_000 });
      source = `docker logs ${route.name}`;
      text = r.out + r.err;
    } else {
      text = String(await rest("GET", "/api/error_log").catch((e) => `(${e.message})`));
      source = "/api/error_log" + (text.trim() ? "" : " (empty: on Home Assistant OS it is empty on current versions; set HA_SSH to read ha core logs)");
    }
    // one entry per log line that starts with a time, with the traceback lines that follow it
    const entries = [];
    for (const l of text.replace(/\x1b\[[0-9;]*m/g, "").split("\n")) {
      const timed = (x) => /^\d{4}-\d\d-\d\d[ T]\d\d:\d\d/.test(x);
      if (timed(l) || !entries.length || !timed(entries[entries.length - 1])) { if (l.trim()) entries.push(l); }
      else if (l.trim()) entries[entries.length - 1] += "\n" + l;
    }
    const re = grep ? new RegExp(grep, "i") : null;
    const hit = re ? entries.filter((e) => re.test(e)) : entries;
    const systemLog = await withSocket((ask) => ask("system_log/list")).catch(() => null);
    const tz = await withSocket((ask) => ask("get_config")).then((c) => c.time_zone).catch(() => "UTC");
    return {
      homeAssistant: conn().url,
      source,
      matched: hit.length,
      lines: hit.slice(-lines).map((e) => mask(e).slice(0, 2000)),
      ...(systemLog
        ? {
            errorsAndWarnings: systemLog
              .filter((s) => !re || re.test(`${s.level} ${s.name} ${s.message.join(" ")} ${s.exception}`))
              .sort((a, b) => b.timestamp - a.timestamp)
              .slice(0, 30)
              .map((s) => ({ level: s.level, logger: s.name, message: mask(s.message.join(" | ")).slice(0, 400), count: s.count, last: localTime(s.timestamp * 1000, tz), source: s.source?.join(":"), ...(s.exception ? { exception: mask(s.exception).slice(-600) } : {}) })),
          }
        : {}),
      timeZone: tz,
    };
  }

  async function where() {
    const c = conn();
    const route = await hostRoute().catch(() => null);
    const info = await withSocket(async (ask, version) => {
      const [user, config] = await Promise.all([ask("auth/current_user").catch(() => null), ask("get_config")]);
      return { version, user: user?.name, admin: user?.is_admin, location: config.location_name, timeZone: config.time_zone };
    });
    return { url: c.url, from: c.from, ...info, shell: route ? `${route.kind} ${route.name}` : null, playwright: settings.PLAYWRIGHT_MODULE || null };
  }

  async function ws(type, data = {}) {
    if (CREDENTIAL_WS.test(type)) throw new Error(`not allowed: ${type} answers with a credential`);
    if (wsWrites(type)) needAct(type);
    return withSocket((ask) => ask(type, data));
  }

  async function restCall(method, p, body) {
    method = String(method).toUpperCase();
    if (/\/auth\/token/.test(p)) throw new Error("not allowed: that answers with a credential");
    if (method !== "GET" && !READING_POSTS.has(p.split("?")[0])) needAct(`${method} ${p}`);
    return rest(method, p, body);
  }

  async function onHost(command) {
    if (/SUPERVISOR_TOKEN|secrets\.yaml|\.storage\/auth\b/.test(command)) throw new Error("not allowed: that prints a credential");
    const route = await hostRoute();
    if (!route) throw new Error(noRoute);
    const r = await route.run(command, { timeoutMs: 120_000 });
    return { code: r.code, out: mask(r.out).slice(-20_000), err: mask(r.err).slice(-4000) };
  }

  // The browser: a dashboard in the real frontend, always read-only. The ask may act by default, and a tap in a look must not
  // switch something in a house nobody asked to change; a change a look should show is made first with call().
  async function look(o = {}) {
    const c = conn();
    return browse({ ...o, url: c.url, token: c.token, mask, playwrightDir: settings.PLAYWRIGHT_MODULE, readOnly: true, outDir: path.join(stateDir(), "shots") });
  }
  async function preview(o = {}) {
    const c = conn();
    let config = null, files = [], resources = [];
    if (o.config || o.file) config = (await loadConfig(o)).config;
    const folder = String(o.folder ?? o.dashboard ?? "").replace(/^\/+|\/+$/g, "");
    if (o.files) {
      files = filesOf(o.files);
      if (config) config = stampConfig(config, folder, files);
    }
    for (const r of [].concat(o.resources ?? [])) {
      const f = files.find((x) => x.as === r || x.as === path.basename(String(r)));
      resources.push(f ? `/local/${folder}/${f.as}` : String(r));
    }
    return browse({ ...o, config, files, folder, resources, url: c.url, token: c.token, mask, playwrightDir: settings.PLAYWRIGHT_MODULE, readOnly: true, outDir: path.join(stateDir(), "shots") });
  }

  return {
    act,
    where: guard(where),
    find: guard(find),
    check: guard(check),
    devices: guard(devices),
    still: guard(still),
    history: guard(history),
    dashboards: guard(dashboards),
    dashboard: guard(async (url_path) => (await loadConfig({ dashboard: url_path })).config),
    backups: guard(backups),
    plan: guard(async (o) => {
      const { _, ...shown } = await plan(o);
      return shown;
    }),
    logs: guard(logs),
    preview: guard(preview),
    look: guard(look),
    ws: guard(ws),
    rest: guard(restCall),
    deploy: guard(deploy),
    backup: guard(backup),
    restart: guard(restart),
    remove: guard(remove),
    call: guard(call),
    onHost: guard(onHost),
  };
}
