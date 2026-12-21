// A dashboard in Home Assistant's real frontend, in a headless Chromium at a phone and a desktop size.
// It logs in with the long-lived token, waits for the dashboard's cards, does the steps it is given
// (shots, clicks, real touch taps, swipes and pinches, service calls), and reports screenshot paths,
// the cards that failed (error cards), what the browser complained about, the card resources the page
// loaded, and every message that would have changed Home Assistant.
//
// Read-only (a preview always; a look unless the ask may act): every websocket message that could change
// something and every REST call that is not a GET is dropped, answered with an error, and listed. A preview
// also answers the frontend's request for the dashboard with a local config, serves local card files under
// /local/<folder>/, and adds local resources, so a dashboard is seen before it is deployed.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

export const wsWrites = (type) =>
  /^(call_service|execute_script|fire_event)$/.test(type) ||
  /(^|_)(save|create|update|delete|set|remove|start|stop|reload|restart|enable|disable|clear|reset|move|rename|import|toggle|turn|generate|restore|upload|install|uninstall|expose|ignore|migrate|purge|apply|assign|trigger|press)(_|$)/.test(String(type).split("/").pop());

export const SIZES = {
  phone: { width: 390, height: 844, scale: 2, mobile: true },
  desktop: { width: 1440, height: 900, scale: 1, mobile: false },
};

function loadPlaywright(dir) {
  if (!dir) throw new Error("PLAYWRIGHT_MODULE is not set: no Node playwright or playwright-core package was found. Install one (mise use -g npm:playwright) or set PLAYWRIGHT_MODULE to its folder.");
  const real = fs.realpathSync(dir);
  const pkg = JSON.parse(fs.readFileSync(path.join(real, "package.json"), "utf8"));
  const req = createRequire(path.join(real, "package.json"));
  let mod;
  if (pkg.name === "playwright") {
    try { mod = req("playwright-core"); } catch { mod = req(real); }
  } else mod = req(real);
  if (!mod?.chromium) throw new Error(`${dir} has no chromium export`);
  return mod.chromium;
}

function findExecutable() {
  const root = path.join(os.homedir(), ".cache", "ms-playwright");
  const newest = (prefix, rel) => {
    try {
      return fs.readdirSync(root).filter((d) => d.startsWith(prefix + "-")).sort((a, b) => Number(b.split("-")[1]) - Number(a.split("-")[1])).map((d) => path.join(root, d, rel)).find((p) => fs.existsSync(p));
    } catch { return undefined; }
  };
  const found = newest("chromium", "chrome-linux64/chrome") || newest("chromium_headless_shell", "chrome-headless-shell-linux64/chrome-headless-shell");
  if (found) return found;
  for (const p of ["/usr/bin/chromium", "/usr/bin/chromium-browser", "/usr/bin/google-chrome-stable", "/usr/bin/google-chrome", "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome"]) if (fs.existsSync(p)) return p;
  throw new Error("no Chromium found: none under ~/.cache/ms-playwright and none of /usr/bin/chromium, google-chrome-stable");
}

/** Steps as objects. A string step is "shot:NAME", "click:TEXT", "tap:X,Y", "wait:MS", "set:ENTITY=SERVICE" and the like. */
export function parseSteps(steps) {
  if (steps == null || steps === "") return [];
  if (typeof steps === "string") {
    const s = steps.trim();
    steps = s.startsWith("[") ? JSON.parse(s) : s.split(/\s+(?=(?:shot|click|tap|swipe|pinch|scroll|view|set|wait|key):)/);
  }
  return [].concat(steps).map((st) => {
    if (typeof st !== "string") return st;
    const i = st.indexOf(":");
    const k = i < 0 ? st : st.slice(0, i), v = i < 0 ? "" : st.slice(i + 1);
    const nums = () => v.split(",").map(Number);
    if (k === "tap") return { tap: nums() };
    if (k === "swipe") return { swipe: nums() };
    if (k === "pinch") { const [a, b, c, lift] = v.split(","); return { pinch: [Number(a), Number(b), Number(c)], ...(lift ? { lift } : {}) }; }
    if (k === "wait" || (k === "scroll" && v !== "bottom")) return { [k]: Number(v) };
    return { [k]: v || true };
  });
}

// In the page: walk every shadow root for the view, the cards, the cards that failed, and an error screen.
const SCAN = () => {
  const out = { view: false, huiCards: 0, cards: 0, errors: [], screen: null, dialog: null };
  const text = (e) => (e.shadowRoot?.textContent || "") + " " + (e.textContent || "");
  const walk = (root) => {
    for (const e of root.querySelectorAll("*")) {
      const t = e.tagName.toLowerCase();
      if (t === "hui-view" || t === "hui-sections-view" || t === "hui-masonry-view" || t === "hui-panel-view") out.view = true;
      if (t === "hui-card") out.huiCards++;
      else if (/-card$/.test(t) && t !== "ha-card") out.cards++;
      if (t === "hui-error-card" || t === "hui-warning" || t === "hui-warning-element") {
        // the entity or card the warning is about, from the element that holds it
        const host = e.getRootNode()?.host;
        const about = [e, host, host?.getRootNode()?.host].map((h) => h?._config?.entity ?? h?.config?.entity ?? h?._config?.type ?? h?.config?.type).find(Boolean);
        out.errors.push(`${text(e).replace(/\s+/g, " ").trim().slice(0, 200)}${about ? ` (${about})` : ""}`);
      }
      if (/^ha-more-info-(info|dialog)$/.test(t) && e.entityId) out.dialog = `more-info of ${e.entityId}`;
      else if (!out.dialog && /^ha-(md-|adaptive-)?dialog$|^ha-bottom-sheet$/.test(t) && e.open === true) out.dialog = (e.headerTitle || e.heading || text(e)).replace(/\s+/g, " ").trim().slice(0, 80) || t;
      if (t === "hass-error-screen" || t === "ha-init-page") out.screen = `${t}: ${text(e).replace(/\s+/g, " ").trim().slice(0, 200)}`;
      if (e.shadowRoot) walk(e.shadowRoot);
    }
  };
  walk(document);
  return out;
};

export async function browse(o) {
  const { url, token, mask, playwrightDir, readOnly, outDir } = o;
  const dashboard = String(o.dashboard ?? "lovelace").replace(/^\/+|\/+$/g, "");
  const steps = parseSteps(o.steps);
  const sizes = [].concat(o.sizes ?? ["phone", "desktop"]).flatMap((s) => String(s).split(",")).map((s) => s.trim()).filter(Boolean);
  const files = o.files ?? [], folder = o.folder ?? "", resources = o.resources ?? [];
  const config = o.config ?? null;
  const chromium = loadPlaywright(playwrightDir);
  const dir = path.join(outDir, `${dashboard.replace(/[^\w-]/g, "_")}-${new Date().toISOString().replace(/[:T]/g, "-").slice(0, 19)}`);
  fs.mkdirSync(dir, { recursive: true });
  const browser = await chromium.launch({ executablePath: findExecutable(), headless: true, args: ["--use-angle=swiftshader", "--no-first-run", "--no-default-browser-check"] });
  const hardStop = setTimeout(() => browser.close().catch(() => {}), (120 + steps.length * 15) * 1000 * Math.max(1, sizes.length));
  const results = [];
  try {
    for (const name of sizes) {
      const size = SIZES[name] ?? (Number(name) ? { width: Number(name), height: Number(name) < 700 ? 844 : 900, scale: Number(name) < 700 ? 2 : 1, mobile: Number(name) < 700 } : null);
      if (!size) throw new Error(`no size ${name}: use phone, desktop or a width in px`);
      results.push(await oneSize(browser, name, size));
    }
  } finally {
    clearTimeout(hardStop);
    await Promise.race([browser.close().catch(() => {}), new Promise((r) => setTimeout(r, 5000))]);
  }
  return {
    address: `${url}/${dashboard}${o.view ? "/" + o.view : ""}`,
    readOnly,
    ...(config ? { config: "local (not deployed)" } : {}),
    ...(files.length ? { localFiles: `${files.length} files served at /local/${folder}/` } : {}),
    shotsIn: dir,
    sizes: results,
    look: "the screenshots are image files: look at them with view(path) before saying how the dashboard looks",
  };

  async function oneSize(browser, name, size) {
    const ctx = await browser.newContext({ viewport: { width: size.width, height: size.height }, deviceScaleFactor: size.scale, isMobile: size.mobile, hasTouch: size.mobile, serviceWorkers: "block" });
    await ctx.addInitScript(([t, u]) => {
      localStorage.setItem("hassTokens", JSON.stringify({ access_token: t, token_type: "Bearer", expires_in: 1e9, expires: Date.now() + 1e12, hassUrl: u, clientId: u + "/", refresh_token: "" }));
    }, [token, url]);
    const dropped = [], complaints = [], shots = [], log = [], loaded = new Map();
    let resourceUrls = [];

    if (files.length) {
      const types = { ".js": "text/javascript", ".mjs": "text/javascript", ".css": "text/css", ".json": "application/json", ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp", ".svg": "image/svg+xml", ".gif": "image/gif" };
      const base = `${url}/local/${folder}/`;
      await ctx.route((u) => u.href.startsWith(base), (r) => {
        const rel = decodeURIComponent(new URL(r.request().url()).pathname.slice(`/local/${folder}/`.length));
        const f = files.find((x) => x.as === rel);
        if (!f) return r.fulfill({ status: 404, body: "not among the local files: " + rel });
        return r.fulfill({ contentType: types[path.extname(f.as).toLowerCase()] || "application/octet-stream", body: fs.readFileSync(f.from), headers: { "cache-control": "no-store" } });
      });
    }
    if (readOnly) {
      await ctx.route((u) => u.href.startsWith(url + "/api/") && !u.pathname.startsWith("/api/websocket"), (r) => {
        if (r.request().method() === "GET") return r.continue();
        dropped.push(`${r.request().method()} ${new URL(r.request().url()).pathname}`);
        return r.fulfill({ status: 403, body: "read-only" });
      });
    }
    await ctx.routeWebSocket(/\/api\/websocket/, (ws) => {
      const server = ws.connectToServer();
      const configIds = new Set(), resourceIds = new Set(), panelIds = new Set();
      ws.onMessage((m) => {
        let list;
        try { list = [].concat(JSON.parse(m)); } catch { return server.send(m); }
        const keep = [];
        for (const x of list) {
          // the frontend writes its own errors to Home Assistant's log: answered, not listed
          if (readOnly && x.type === "call_service" && x.domain === "system_log" && x.service === "write") {
            ws.send(JSON.stringify({ id: x.id, type: "result", success: true, result: null }));
            continue;
          }
          if (readOnly && x.type && x.type !== "auth" && wsWrites(x.type)) {
            dropped.push(x.type + (x.domain ? ` ${x.domain}.${x.service} ${JSON.stringify(x.target ?? x.service_data ?? {})}` : x.key ? ` ${x.key}` : ""));
            ws.send(JSON.stringify({ id: x.id, type: "result", success: false, error: { code: "read_only", message: "dropped: this look at Home Assistant is read-only" } }));
            continue;
          }
          if (config && x.type === "lovelace/config" && (x.url_path ?? "lovelace") === dashboard) configIds.add(x.id);
          if (x.type === "lovelace/resources") resourceIds.add(x.id);
          if (config && x.type === "get_panels") panelIds.add(x.id);
          keep.push(x);
        }
        if (keep.length) server.send(JSON.stringify(keep.length === 1 && !Array.isArray(JSON.parse(m)) ? keep[0] : keep));
      });
      server.onMessage((m) => {
        let parsed;
        try { parsed = JSON.parse(m); } catch { return ws.send(m); }
        const list = [].concat(parsed).map((x) => {
          if (x.type !== "result") return x;
          if (configIds.has(x.id)) return { id: x.id, type: "result", success: true, result: config };
          if (resourceIds.has(x.id) && x.success) {
            let result = x.result;
            for (const r of resources) {
              const p = r.split("?")[0];
              const same = result.find((y) => y.url.split("?")[0] === p);
              result = same ? result.map((y) => (y === same ? { ...y, url: r } : y)) : [...result, { id: `preview-${p}`, type: /\.css$/.test(p) ? "css" : "module", url: r }];
            }
            resourceUrls = result.map((y) => y.url);
            return { ...x, result };
          }
          if (panelIds.has(x.id) && x.success && !x.result[dashboard])
            return { ...x, result: { ...x.result, [dashboard]: { component_name: "lovelace", icon: "mdi:view-dashboard", title: config?.title ?? dashboard, config: { mode: "storage" }, url_path: dashboard, require_admin: false, config_panel_domain: null } } };
          return x;
        });
        ws.send(JSON.stringify(Array.isArray(parsed) ? list : list[0]));
      });
    });

    const page = await ctx.newPage();
    // Service workers are blocked so nothing is cached between looks; the frontend's complaints about that are left out.
    const noise = (t) => /Service Worker registration blocked|register-service-worker|^Cannot read properties of undefined \(reading 'addEventListener'\)/i.test(t);
    page.on("console", (m) => ["error", "warning"].includes(m.type()) && !noise(m.text()) && complaints.push(`${m.type()}: ${mask(m.text()).slice(0, 240)}`));
    page.on("pageerror", (e) => !noise(e.message) && complaints.push(`page error: ${mask(e.message).slice(0, 240)}`));
    page.on("requestfailed", (r) => !/\/api\/websocket/.test(r.url()) && complaints.push(`failed: ${mask(r.url()).slice(0, 200)} ${r.failure()?.errorText ?? ""}`));
    page.on("response", (r) => r.status() >= 400 && !(readOnly && r.status() === 403 && r.url().includes("/api/")) && complaints.push(`${r.status()} ${mask(r.url()).slice(0, 200)}`));
    page.on("requestfinished", async (r) => {
      const u = new URL(r.url());
      if (!resourceUrls.some((x) => x.split("?")[0] === u.pathname || x.split("?")[0] === r.url().split("?")[0])) return;
      const s = await r.sizes().catch(() => null);
      loaded.set(u.pathname + u.search, Math.round((s?.responseBodySize ?? 0) / 102.4) / 10);
    });

    const cdp = size.mobile ? await ctx.newCDPSession(page) : null;
    const at = (x, y) => [x <= 1 && y <= 1 ? x * size.width : x, x <= 1 && y <= 1 ? y * size.height : y];
    const touch = (type, pts) => cdp.send("Input.dispatchTouchEvent", { type, touchPoints: pts.map(([x, y, id]) => ({ x, y, id })) });
    const pause = (ms) => page.waitForTimeout(ms);

    const t0 = Date.now();
    let msToCards = null, scan = null, loadNote = null;
    const open = async (view) => {
      const t = Date.now();
      await page.goto(`${url}/${dashboard}${view ? "/" + view : ""}`, { waitUntil: "commit", timeout: 30_000 });
      try {
        await page.waitForFunction(`(${SCAN})()`, null, { timeout: 45_000, polling: 500 }).then(() => page.waitForFunction(`(()=>{const s=(${SCAN})();return s.screen||(s.view&&(s.huiCards||s.cards))||s.errors.length})()`, null, { timeout: 45_000, polling: 500 }));
        msToCards = Date.now() - t;
      } catch {
        loadNote = page.url().includes("/auth/authorize") ? "the frontend asked for a login: the token was refused" : "no cards showed within 45 s";
      }
      await pause(2500);
      scan = await page.evaluate(`(${SCAN})()`);
    };
    await open(o.view);

    const stateOf = (e) => page.evaluate((e) => document.querySelector("home-assistant")?.hass?.states?.[e]?.state ?? null, e);
    const target = (t) => (/^[.#[]|[>=]|^[a-z]+(-[a-z0-9]+)+(\s|$|[.#[:])/.test(t) ? page.locator(t).first() : page.getByText(t, { exact: false }).filter({ visible: true }).first());
    const shot = async (n, full) => {
      const file = path.join(dir, `${name}-${String(n).replace(/[^\w-]/g, "_")}.png`);
      await page.screenshot({ path: file, fullPage: !!full });
      shots.push({ name: n, path: file });
    };

    for (const st of steps) {
      const entry = { step: st };
      try {
        if (st.shot) await shot(st.shot === true ? `shot${shots.length + 1}` : st.shot, st.full);
        else if (st.click) {
          // a finger lands where the target shows, and whatever lies on top there gets the tap (a tile's container covers its text)
          const loc = target(String(st.click));
          await loc.waitFor({ state: "visible", timeout: 8000 }).catch(() => {
            throw new Error(`no visible "${st.click}" on ${new URL(page.url()).pathname}: it may be on another view or behind a sheet`);
          });
          await loc.scrollIntoViewIfNeeded({ timeout: 3000 }).catch(() => {});
          const b = await loc.boundingBox();
          if (!b) throw new Error(`${st.click} has no box on the page`);
          size.mobile ? await page.touchscreen.tap(b.x + b.width / 2, b.y + b.height / 2) : await page.mouse.click(b.x + b.width / 2, b.y + b.height / 2);
        } else if (st.tap) {
          const [x, y] = at(...st.tap);
          size.mobile ? await page.touchscreen.tap(x, y) : await page.mouse.click(x, y);
        } else if (st.swipe) {
          const [x0, y0] = at(st.swipe[0], st.swipe[1]), [x1, y1] = at(st.swipe[2], st.swipe[3]);
          if (!cdp) { await page.mouse.move(x0, y0); await page.mouse.down(); await page.mouse.move(x1, y1, { steps: 10 }); await page.mouse.up(); }
          else {
            await touch("touchStart", [[x0, y0, 0]]);
            for (let k = 1; k <= 10; k++) await touch("touchMove", [[x0 + ((x1 - x0) * k) / 10, y0 + ((y1 - y0) * k) / 10, 0]]);
            await touch("touchEnd", []);
          }
        } else if (st.pinch) {
          if (!cdp) throw new Error("pinch needs the phone size: it uses real touch input");
          const [cx, cy] = at(st.pinch[0], st.pinch[1]), s = Number(st.pinch[2]) || 2, d0 = 50, d1 = d0 * s;
          await touch("touchStart", [[cx - d0, cy, 0], [cx + d0, cy, 1]]);
          for (let k = 1; k <= 10; k++) { const d = d0 + ((d1 - d0) * k) / 10; await touch("touchMove", [[cx - d, cy, 0], [cx + d, cy, 1]]); }
          // fingers lift in the order asked: the one left behind still moves a little, as a real hand does
          if (st.lift === "first") { await touch("touchMove", [[cx + d1 + 3, cy, 1]]); await touch("touchEnd", []); }
          else if (st.lift === "second") { await touch("touchMove", [[cx - d1 - 3, cy, 0]]); await touch("touchEnd", []); }
          else await touch("touchEnd", []);
        } else if (st.scroll) {
          // "bottom": six screens' worth, which reaches the end of any dashboard view
          const [times, by] = st.scroll === "bottom" ? [6, size.height * 0.6] : [1, Number(st.scroll)];
          for (let n = 0; n < times; n++) {
            if (cdp) { const x = size.width / 2, y0 = size.height * 0.8; await touch("touchStart", [[x, y0, 0]]); for (let k = 1; k <= 10; k++) await touch("touchMove", [[x, y0 - (by * k) / 10, 0]]); await touch("touchEnd", []); await pause(250); }
            else { await page.mouse.move(size.width / 2, size.height / 2); await page.mouse.wheel(0, by); await pause(150); }
          }
        } else if (st.view) await open(st.view);
        else if (st.key) await page.keyboard.press(String(st.key));
        else if (st.set) {
          const [e, svc] = String(st.set).split("=");
          const kind = e.split(".")[0];
          const [service, data] = kind === "input_select" || kind === "select" ? ["select_option", { entity_id: e, option: svc }] : kind === "input_number" || kind === "number" ? ["set_value", { entity_id: e, value: Number(svc) }] : [svc, { entity_id: e }];
          const before = await stateOf(e);
          const err = await page.evaluate(([k, s, d]) => document.querySelector("home-assistant").hass.callService(k, s, d).then(() => "", (x) => x?.message || String(x)), [kind, service, data]);
          await pause(1500);
          entry.note = `${e}: ${before} before, ${await stateOf(e)} after${err ? ` (${err})` : ""}`;
        } else if (st.wait) await pause(Math.min(Number(st.wait) || 1000, 10_000));
        else throw new Error(`no such step: ${JSON.stringify(st)}`);
        if (!st.shot && !st.wait) await pause(900);
        if (st.click || st.tap || st.key) entry.dialog = (await page.evaluate(`(${SCAN})()`).catch(() => null))?.dialog ?? "none open";
        entry.ok = true;
      } catch (e) {
        entry.ok = false;
        entry.error = mask(e.message).split("\n")[0].slice(0, 240);
      }
      log.push(entry);
    }
    if (!shots.length) await shot("open");
    const end = await page.evaluate(`(${SCAN})()`).catch(() => scan);
    const uniq = (a) => [...new Set(a)];
    await ctx.close().catch(() => {});
    return {
      size: name,
      width: size.width,
      height: size.height,
      shots,
      ...(loadNote ? { problem: loadNote } : { msToCards }),
      cardsOnLastView: end?.huiCards || end?.cards || 0,
      errorCards: uniq([...(scan?.errors ?? []), ...(end?.errors ?? [])]).slice(0, 20),
      ...(end?.screen ? { screen: end.screen } : {}),
      ...(log.length ? { steps: log } : {}),
      complaints: uniq(complaints).slice(0, 20),
      ...(readOnly ? { dropped: uniq(dropped).slice(0, 40) } : {}),
      resourcesLoaded: [...loaded].map(([u, kb]) => ({ url: u, kb })),
      seconds: Math.round((Date.now() - t0) / 1000),
    };
  }
}
