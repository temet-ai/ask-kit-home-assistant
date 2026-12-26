// One Home Assistant, through its REST API, its websocket and a shell on its machine (ssh to Home Assistant OS,
// or docker exec into a Container install on this machine). Every result names homeAssistant (its address).
// The token never appears in a result or an error; calls whose answer is a credential are refused.
// Calls that change Home Assistant throw "not in this ask" when the caller passed act: false. Most asks may act: make a change only
// when the request asks for it in its own words. A relative file path is looked up in the caller's folder, then in the kit's folder.

interface Entity { id: string; state: string; name: string | null; area: string | null; device: string | null; integration: string | null; unit: string | null }
interface Step {
  shot?: string; full?: boolean;     // save a screenshot named so; full: the whole scrolling page
  click?: string;                    // a text on the page ("Kitchen") or a selector ("hui-tile-card"): taps (phone) or clicks (desktop) the middle of it
  tap?: [number, number];            // x, y: fractions of the screen (0..1) or px. Real touch input on the phone size
  swipe?: [number, number, number, number]; // x0, y0, x1, y1, real touch on the phone
  pinch?: [number, number, number]; lift?: "first" | "second" | "together"; // x, y, scale (2 = zoom in); which finger lifts first. Phone only
  scroll?: number | "bottom";        // px down, or to the bottom of the view (touch drags on the phone)
  view?: string;                     // open another view of the dashboard by its path
  set?: string;                      // "light.kitchen=turn_off", "input_select.weather=rainy": asks the frontend to call the service, as a tap would; dropped and listed
  key?: string;                      // a key, such as "Escape" to close a sheet
  wait?: number;                     // ms, at most 10000
}
// A string step is "shot:NAME", "click:TEXT", "tap:X,Y", "swipe:X0,Y0,X1,Y1", "pinch:X,Y,SCALE[,first|second]", "view:PATH", "set:ENTITY=SERVICE", "key:Escape", "wait:MS".
interface SizeResult {
  size: string; width: number; height: number;
  shots: { name: string; path: string }[];  // PNG files: look at them with view(path)
  msToCards?: number; problem?: string;     // how long until cards showed; or why they did not (a refused token, nothing within 45 s)
  cardsOnLastView: number;
  errorCards: string[];                     // cards that failed, with the entity or card type: "Entity not found (sensor.x)", "Custom element doesn't exist: x-card"
  steps?: { step: Step; ok: boolean; error?: string; note?: string; dialog?: string }[]; // dialog: what a tap opened, "more-info of light.kitchen"
  complaints: string[];                     // console errors and warnings, page errors, failed requests
  dropped?: string[];                       // what a read-only look kept from Home Assistant: "call_service light.turn_off {...}"
  resourcesLoaded: { url: string; kb: number }[]; // the card resources this page loaded: every registered one loads on every dashboard
}

declare const ha: {
  act: boolean;

  // Which Home Assistant this is: url, where the address came from, version, the token's user, location name, time zone,
  // and the shell route ("docker <container>" or "ssh <host>") or null.
  where(): Promise<{ url: string; from: string; version: string; user: string; admin: boolean; location: string; timeZone: string; shell: string | null }>;

  // Entities whose id, name, area, device or integration holds every word ("kitchen light", "motion"). domain: "light"; area: a room name.
  find(words: string, o?: { domain?: string; area?: string; limit?: number }): Promise<{ matches: Entity[]; total: number; note?: string; disabled?: object[] }>;

  // Which of these ids Home Assistant does not have, with the ids most like each; unavailable and disabled ones.
  // Give entities, or a dashboard (url_path, "lovelace" for Overview), or a file (JSON or YAML), or a config object.
  // For a dashboard it also lists the custom card types it uses and the resource that provides each.
  check(o: { entities?: string[]; dashboard?: string; file?: string; config?: object }): Promise<{ named: number; ok: number;
    missing: { id: string; near: string[] }[]; unavailable: { id: string; state: string }[]; disabled: object[]; customCards?: { type: string; resource: string | null }[] }>;

  // Devices by maker, model, name, area or integration, with all their entities (disabled ones too), and the integrations set up that
  // match. Words must all match; a comma starts another search: "shelly, sonoff".
  devices(words?: string, o?: { area?: string; limit?: number }): Promise<{ devices: { name: string; maker: string | null; model: string | null; area: string | null; integrations: string[]; disabledBy?: string;
    entities: { id: string; state: string | null; unit: string | null; disabledBy?: string; attributes?: object }[] }[]; total: number; integrations: { domain: string; title: string; state: string }[]; note?: string }>;

  // Stills from a camera, saved on this machine as they came. file: where (default: the kit's state folder); wait, every: seconds.
  still(o: { entity: string; file?: string; wait?: number; count?: number; every?: number }): Promise<{ entity: string; timeZone: string;
    stills: { path: string; bytes: number; type: string; width?: number; height?: number; takenAt: string }[] }>;

  // State changes of entities over the last `hours` (default 24) or since/until (ISO dates). Times are in Home Assistant's time zone.
  history(entities: string[], o?: { hours?: number; since?: string; until?: string }): Promise<{ timeZone: string; from: string; to: string;
    entities: { id: string; now: string; changes: number; hoursIn: Record<string, number>; timeline: { state: string; at: string }[]; note?: string }[] }>;

  // Every dashboard (url_path, title, mode storage or yaml, views, cards, custom cards) and every registered card resource, with the
  // dashboards that use it, and the ones nothing uses.
  dashboards(): Promise<{ resourceMode: string; dashboards: object[]; resources: { id: string; url: string; type: string; usedBy: string[] }[]; unused: string[] }>;
  // One dashboard's saved config.
  dashboard(url_path: string): Promise<object>;
  // Backups Home Assistant knows, newest first.
  backups(): Promise<{ state: string; backups: { id: string; name: string; date: string; bytes: number }[]; newest: object | null }>;

  // The log: `ha core logs` over ssh (Home Assistant OS), `docker logs` (Container), else /api/error_log (empty on Home Assistant OS).
  // grep: a regex. Also errorsAndWarnings: what Home Assistant's system log collected, with counts and source lines.
  logs(o?: { grep?: string; lines?: number; since?: string }): Promise<{ source: string; matched: number; lines: string[]; errorsAndWarnings?: object[] }>;

  // What deploy would change, and what stops it. Changes nothing. o:
  //  dashboard: its url_path (a new one needs a hyphen); config or file: its config (JSON or YAML); title, icon: for a new dashboard;
  //  files: local files or folders to copy into /config/www/<folder>, served at /local/<folder>/ (folder defaults to the dashboard's url_path);
  //  resources: which of those files (or which URLs) to register as card resources.
  // Every /local/<folder>/<file> in the config and every resource gets ?v=<hash of the file>, so phones fetch a changed file again.
  plan(o: { dashboard?: string; config?: object; file?: string; title?: string; icon?: string; files?: string[]; folder?: string; resources?: string[] }): Promise<{
    entities?: object; dashboard?: { action: string; changes?: { cards: string[]; entitiesAdded: string[]; entitiesRemoved: string[] } };
    files?: { to: string; new: string[]; changed: string[]; same: number }; resources?: { action: string; url: string; was?: string }[];
    backup: { newest: string | null; takeOneFirst: boolean }; blocked: string[]; ready: boolean }>;

  // The dashboard in the real frontend at phone (390 px) and desktop (1440 px) size, with steps. Always read-only: a step that would
  // change something is dropped and listed. To show an entity switched, ha.call it first.
  look(o: { dashboard: string; view?: string; steps?: (Step | string)[] | string; sizes?: string[] | string }): Promise<{ address: string; shotsIn: string; sizes: SizeResult[] }>;
  // The same before a deploy: the frontend shows this config, these files served at /local/<folder>/ and these resources, with
  // Home Assistant's live states. Always read-only; the dashboard need not exist yet. Takes plan's options and look's.
  preview(o: { dashboard: string; config?: object; file?: string; files?: string[]; folder?: string; resources?: string[]; view?: string; steps?: (Step | string)[] | string; sizes?: string[] | string }): Promise<{ address: string; shotsIn: string; sizes: SizeResult[] }>;

  // Any websocket command or REST call. Ones that change things need act. A REST answer that is a picture or another binary file is a Buffer.
  ws(type: string, data?: object): Promise<any>;
  rest(method: string, path: string, body?: object): Promise<any>;

  // ---- changes: only when the request asks for them ----
  // plan, then: a backup when none is from the last 24 hours; keeps the dashboard's config, the resource list and the files it
  // replaces in the state folder (kept: their paths); copies the files; registers or moves the resources; makes and saves the dashboard.
  // Never restarts. Returns {done, changed, kept, address, plan} or {done: false, why, plan}.
  deploy(o: Parameters<typeof ha.plan>[0]): Promise<any>;
  // A backup of Home Assistant and its database, to its local backup location (backup/generate; `ha backups new` over ssh if that fails).
  backup(o?: { name?: string }): Promise<{ id?: string; name?: string; date?: string; bytes?: number; seconds: number }>;
  // Checks the configuration, and restarts only if it is valid; waits until Home Assistant answers again.
  restart(): Promise<object>;
  // Unregisters a card resource (id or URL) or removes a dashboard, keeping a copy first.
  remove(o: { resource?: string; dashboard?: string }): Promise<{ done: string[]; kept: string[] }>;
  // Calls a service: ha.call("light", "turn_off", { entity_id: "light.kitchen" }).
  call(domain: string, service: string, data?: object): Promise<{ called: string; changed: { id: string; state: string }[] }>;
  // A shell command on the Home Assistant machine (ssh or docker exec).
  onHost(command: string): Promise<{ code: number; out: string; err: string }>;
};
