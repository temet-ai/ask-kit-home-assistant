# ask-kit-home-assistant

An [ask-kit](https://github.com/temet-ai/ask-kit) kit that lets your coding agent's `ask` tool answer
questions about a Home Assistant, and deploy dashboards and custom cards to it when asked. A cheap
model works through Home Assistant's REST API, its websocket, a shell on its machine and a headless
browser. It runs outside your agent's context and answers with entity ids, dashboard paths, log lines
and screenshot paths. Its code comes from [floorplan](https://github.com/temet-ai/floorplan)'s tools
for a house map card, made generic.

Questions from its bench, put to floorplan's example Home Assistant (Weatherwax Cottage), where the
bench sets up a dashboard called lancre-cottage:

- Does the Wi-Fi point at the cottage still work? Which Home Assistant entity says so?
- The dashboard lancre-cottage shows warnings. Which entity ids does it name that Home Assistant does
  not have, and what were they probably meant to be?
- Which custom card resources are registered on Home Assistant that no dashboard uses?
- Look at the dashboard lancre-cottage at phone size. Which cards fail to show, and what opens when
  the Kitchen tile is tapped?

## Install

You need [ask-kit](https://github.com/temet-ai/ask-kit#set-it-up), Node 22 or newer, and a Home
Assistant you can reach with a long-lived access token (your profile in Home Assistant, Security, at
the bottom). Previews and screenshots also need a Node `playwright` package and a Chromium
(`mise use -g npm:playwright`, then `playwright install chromium`).

Paste this into your agent:

```
Read ~/.config/ask-kit/AGENTS.md, then add this kit: github.com/temet-ai/ask-kit-home-assistant
```

Or run it yourself:

```sh
ask-kit kit install temet-ai/ask-kit-home-assistant        # shows what it reaches, changes and runs
ask-kit kit install temet-ai/ask-kit-home-assistant --yes  # installs and enables it
```

Then give it the address and the token, in the environment or in `~/.config/ask-kit/config.json`
under `domains.home-assistant.settings`:

| Setting | What it is |
|---|---|
| `HA_URL`, `HA_TOKEN` | the address, such as `http://homeassistant.local:8123`, and the token |
| `HA_ENV_FILE` | instead: a `.env` file that holds both (`HA_URL` and `HA_TOKEN` or `HA_LONG_LIVED_TOKEN`, `HASS_SERVER` and `HASS_TOKEN`, or `FLOORPLAN_HA_URL` and `FLOORPLAN_HA_TOKEN`). When it is set, both come from the file |
| `HA_SSH` | for Home Assistant OS: the name ssh knows the machine by, through the Terminal & SSH add-on with your key. Used for `ha core logs`, `ha backups` and copying card files |
| `HA_CONTAINER` | for a Container install on this machine: its Docker container. Left empty, the kit finds a running Home Assistant container that publishes the address's port |
| `PLAYWRIGHT_MODULE` | the folder of the `playwright` package, for previews and screenshots. Found under mise's `npm-playwright` installs and the global `node_modules`; set it when yours is elsewhere. The browser is the newest Chromium under `~/.cache/ms-playwright`, else `/usr/bin/chromium` or Google Chrome |

Restart your agents so `ask` lists `home-assistant`.

## What it carries

| | |
|---|---|
| Scripts | `find` (entities by name, room, device or integration), `check` (the ids a dashboard, a file or a list names that Home Assistant does not have, with the ids most like each), `devices` (by maker, model, room or integration, with all their entities), `still` (a camera's picture, saved to a file), `history` (state changes, hours in each state), `dashboards` (dashboards, card resources, the ones nothing uses), `logs` (`ha core logs`, `docker logs` or `/api/error_log`, and the system log's errors and warnings), `preview` (a dashboard that is not deployed yet, in the real frontend), `look` (the deployed dashboard at phone and desktop size), `plan` (what a deploy would change, changing nothing), `deploy`, `backup` |
| Roles | `deployer` for putting a dashboard, card or resource on Home Assistant or taking it off; `dashboard-reviewer` for looking at a dashboard on a phone and a desktop and giving PASS or REVISE |

Each script also runs with no model: `ask-kit run home-assistant check dashboard=lancre-cottage`, or
`ask(do: "home-assistant.check", params: { dashboard: "lancre-cottage" })` from an agent. Run that
way, `deploy` and `backup` change Home Assistant unless `act: false` is given.

`preview` and `look` log in to the frontend with the token, wait for the cards, and do the steps they
are given: screenshots, a tap on a text or a point, a swipe, a two-finger pinch whose fingers lift in
the order asked, another view, a key, or a service call. On the phone size, taps, swipes and pinches
are real touch input. Each returns the screenshot paths, the cards that failed with their entity, what
a tap opened, what the browser complained about, and the card resources the page loaded. The
investigator looks at the screenshots itself.

## What it can change

The kit changes Home Assistant only through these calls:

- `deploy` (a script): copies card files into `/config/www/<folder>` over ssh or `docker exec`,
  registers or moves card resources, makes a dashboard and saves its config. First it takes a backup
  when none is from the last 24 hours. It keeps the dashboard's config, the resource list and the
  files it replaces in `~/.local/state/ask-kit/home-assistant/before/`. It stops, changing nothing,
  when the dashboard names an entity Home Assistant does not have. Every changed file gets a `?v=` of
  its content, so phones load it again. It never restarts Home Assistant.
- `backup` (a script), and in the investigator's REPL `ha.restart()` (only when the configuration
  checks valid), `ha.remove()` (a card resource or a dashboard, keeping a copy first), `ha.call()` (a
  service), `ha.onHost()` (a command on the Home Assistant machine), and any websocket command or REST
  call that changes something.

ask-kit lets an ask act unless its caller passes `act: false`. A question that asks what a change
would do gets `plan`, which changes nothing, and the kit's instructions tell the investigator to
change Home Assistant only when the request asks for that change in its own words. Pass `act: false`
to make sure: then every call above is refused. A script run with no model (`ask-kit run`, or
`ask(do: ...)`) acts unless `act: false` is passed, so `ask-kit run home-assistant deploy ...`
deploys.

`look` and `preview` never change anything: every message that would (a tap on a switch, a service
call) is dropped and listed.

The token goes to Home Assistant and into the headless browser's storage, and nowhere else. It is
masked in every result and error. Calls whose answer is a credential (a new token, a signed path) are
refused.

## How well it works

`bench/questions.json` holds seven questions and one script run. They are put to floorplan's example
Home Assistant: run `example/home-assistant/start.py` in a floorplan checkout, then
`HA_ENV_FILE=<floorplan>/example/.env node bench/fixture.mjs` here; the fixture refuses any other
instance. Run `ask-kit kit test home-assistant` from this folder.
`node test/offline.test.mjs` checks the parts that need no Home Assistant.

The first run, on 21 December 2026 with `agy-hydrogen-low` (the default backend there), passed 6 of 8
in a median of 10 s. The two failures came from the kit: asked what a deploy would change, the
investigator ran the `deploy` script, which then deployed because the ask could act, and the two
questions after it found the dashboard already fixed. Since then `plan` is a script of its own and
`deploy` only deploys. The bench has not been run again.

The investigator looks at screenshots with `view(path)`, which ask-kit has on a branch and not yet in
a release; without it, a review gives the screenshot paths and says it did not look. With it, the
`dashboard-reviewer` role on `claude-haiku` read every card's text correctly. On `agy-hydrogen-low`
it quoted words for a card below the edge of the phone shot that the card does not show.
