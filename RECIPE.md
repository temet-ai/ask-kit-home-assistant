# Recipe: home-assistant kit

## What it answers

One Home Assistant instance. It answers which entity is which, found by name, area, device or
integration, and whether the ids a dashboard, a file or a list names exist, with the ids most like a
missing one. It gives states and history, the dashboards with their mode and custom cards, and the
registered card resources with the dashboards that use them. It reads the log and the system log's
errors and warnings, and lists backups. It shows a dashboard in the real frontend at phone and desktop
size, with screenshots, failed cards, what a tap opened and what loaded. When asked, it deploys a
dashboard and its card files, previews one before deploying, takes a backup, restarts, removes a
resource or a dashboard, and calls a service.

## What it needs

- Node 22 or newer, for its own `fetch` and `WebSocket`.
- A Home Assistant address and a long-lived access token. `SUPERVISOR_TOKEN` inside the Terminal &
  SSH add-on gets 401 from this API.
- For logs, backups over ssh and copying files: ssh to Home Assistant OS (Terminal & SSH add-on, key
  based), or Docker with Home Assistant's container on this machine.
- For `preview` and `look`: a Node `playwright` or `playwright-core` package (`PLAYWRIGHT_MODULE`,
  detected as in the browser kit) and a Chromium under `~/.cache/ms-playwright`, or
  `/usr/bin/chromium`, or Google Chrome.

## What it reads and runs

- REST: `/api/config`, `/api/camera_proxy`, `/api/image_proxy`, `/api/history/period`, `/api/error_log`, `/api/config/core/check_config`, `/api/services`.
- Websocket, one connection per call, closed after it: `get_states`, `get_config`, the entity, device
  and area registries, `config_entries/get`, `lovelace/dashboards/list`, `lovelace/config`, `lovelace/info`,
  `lovelace/resources`, `system_log/list`, `backup/info`, `backup/agents/info`. For a change it also
  sends `backup/generate`, `lovelace/resources/create|update|delete`,
  `lovelace/dashboards/create|delete` and `lovelace/config/save`.
- On the machine: `ha core logs`, `ha backups new` (a fallback), `sha1sum` of `/config/www/<folder>`,
  and `tar` to copy files in and keep the ones it replaces. Over `ssh -o BatchMode=yes HOST`, or
  `docker exec -i CONTAINER sh -c`. `docker logs --tail 5000` on a Container install. The container
  is found with `docker ps`, from an image named home-assistant that publishes the address's port.
- A headless Chromium per `preview` or `look`. It puts the token into `localStorage` as
  `hassTokens`, blocks service workers (Playwright's routes do not see their requests) and routes the
  websocket.
- Writes only under `$ASK_KIT_STATE/home-assistant/` (default `~/.local/state/ask-kit/`):
  `before/<host>/` for what a change replaced, `shots/` for screenshots and `stills/` for camera
  pictures; a still goes to the caller's path when one is given.

## Rebuild it from an empty folder

`ask-kit.toml`: one `module` source named `ha` (`ha.mjs`, `api.d.ts`), settings `HA_URL`, `HA_TOKEN`
(secret), `HA_ENV_FILE`, `HA_SSH`, `HA_CONTAINER`, `HA_CWD` (detected with `pwd`) and `PLAYWRIGHT_MODULE` (with the browser kit's
detect line). `acts` lists `ha.deploy`, `ha.backup`, `ha.restart`, `ha.remove`, `ha.call` and
`ha.onHost`, and one entry in prose for the calls the module holds back itself, and the roles
`deployer` and `dashboard-reviewer`.

`ha.mjs` exports `make({settings, act})`. The address and token come from `HA_ENV_FILE` when it is set,
and then the file gives both, or from `HA_URL` and `HA_TOKEN`. Every public function is wrapped so
that its result and its error text have the token replaced by `‹token›`. A websocket command counts as
a change when its last part has a verb such as save, create, update, delete, set, remove, generate or
turn, or it is `call_service`. `auth/long_lived_access_token`, `auth/refresh_tokens` and
`auth/sign_path` are refused. Pure helpers, exported for the tests:

- `entitiesIn(config)`: ids from `entity`, `entity_id` and `entities` keys, and from text whose
  domain is a known one;
- `nearIds(id, ids)`: close ids in the same domain by shared words and edit distance, then the same
  object id in another domain;
- `customCards`, `stampConfig(config, folder, files)`: adds `?v=<8 hex of sha1>` to every
  `/local/<folder>/<file>`;
- `configDiff(before, after)`: card by card, and the entities added and removed.

`plan(o)` reads the live dashboards, resources and backups, checks the config's entities, hashes the
local files against `sha1sum` on the machine, and lists every change and every reason it is blocked:
missing entities, a new url_path with no hyphen, YAML mode, no way onto the machine. `deploy(o)` runs
`plan`, takes a backup when none is from the last 24 hours, keeps the before state, copies with a tar
stream, then registers resources, makes the dashboard and saves the config.

`browse.mjs` exports `browse(o)` for `preview` and `look`. It opens 390 x 844 at scale 2 with touch,
and 1440 x 900. It waits until a deep walk of every shadow root finds the view and its cards, and
reports error cards with the entity from the card's own config. Steps are `shot`, `click` (the middle
of a text or selector's box, tapped or clicked), `tap`, `swipe` and `pinch` (CDP
`Input.dispatchTouchEvent`, fingers lifting in the order given), `scroll`, `view`, `key`, `set` (the
frontend's own `hass.callService`) and `wait`. Read-only means it drops every writing websocket
message (answered with an error and listed) and every non-GET REST call. It answers the frontend's own
`system_log.write` without listing it. A preview also answers `lovelace/config` for the dashboard with
the local config, serves the local files under `/local/<folder>/`, puts local resources in
`lovelace/resources` in place of the same path, and adds a panel when the dashboard does not exist.

Scripts: `find`, `check`, `devices`, `still`, `history`, `dashboards`, `logs`, `preview`, `look`, `plan` (changes nothing),
`deploy` and `backup`. ask-kit lets an ask act unless the caller passes `act: false`, so the scripts
that change Home Assistant are separate from the ones that read, and `instructions.md` says to change
only what the request asks for in its own words. `preview` and `look` are always read-only. The investigator
runs in a folder of its own, so a relative file path is looked up in the caller's folder (`HA_CWD`,
detected with `pwd`), then in the kit's folder, where the bench's fixtures are.

## Bench

`bench/questions.json`: seven questions of the kinds agents answered by hand on floorplan's house map
and a real Home Assistant, August to December 2026, and one script run. They are put to floorplan's
example Home Assistant after `bench/fixture.mjs` has saved the dashboard `lancre-cottage` with two
ids that look right and are not, and registered a card resource nothing uses.
