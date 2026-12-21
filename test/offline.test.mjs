// Offline checks of the parts that need no Home Assistant: node test/offline.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { access, configDiff, customCards, entitiesIn, make, nearIds, readConfigFile, resolvePath, stampConfig, wsWrites } from "../ha.mjs";
import { parseSteps } from "../browse.mjs";

const here = path.dirname(new URL(import.meta.url).pathname);
const broken = readConfigFile(path.join(here, "..", "bench", "fixtures", "lancre-cottage-broken.yaml"));
const fixed = readConfigFile(path.join(here, "..", "bench", "fixtures", "lancre-cottage.yaml"));

// entity ids from keys, lists and templates; not from file names, icons or card types
assert.deepEqual(entitiesIn(broken), [
  "binary_sensor.someone_at_the_gate", "binary_sensor.wifi_point", "climate.bedroom", "light.front_room", "light.kitchen",
  "sensor.outside_temp", "sensor.outside_temperature", "switch.cabbages_and_beans", "switch.lawn_by_the_pear_tree",
]);
assert.deepEqual(entitiesIn({ content: "{{ states.sensor.mended_drum_till.state }} and /local/x/y.js and mdi:broom" }), ["sensor.mended_drum_till"]);
assert.deepEqual(customCards(broken), ["broomstick-card"]);

// the ids most like a missing one: the same domain first, then the same object id elsewhere
const ids = ["binary_sensor.wi_fi_point", "input_boolean.wifi_point", "sensor.outside_temperature", "light.kitchen"];
assert.equal(nearIds("binary_sensor.wifi_point", ids)[0], "binary_sensor.wi_fi_point");
assert.ok(nearIds("binary_sensor.wifi_point", ids).includes("input_boolean.wifi_point"));
assert.deepEqual(nearIds("sensor.outside_temp", ids), ["sensor.outside_temperature"]);
assert.deepEqual(nearIds("switch.kitchen", ids), ["light.kitchen"]);

// a changed file gets a new address wherever the config names it
const stamped = stampConfig(broken, "lancre-cottage", [{ as: "broomstick.svg", sha: "abcdef0123456789" }]);
assert.equal(stamped.views[0].cards[4].picture, "/local/lancre-cottage/broomstick.svg?v=abcdef01");
assert.equal(stampConfig(stamped, "lancre-cottage", [{ as: "broomstick.svg", sha: "99999999aaaa" }]).views[0].cards[4].picture, "/local/lancre-cottage/broomstick.svg?v=99999999");

// what a deploy would change
const d = configDiff(broken, fixed);
assert.deepEqual(d.cards, ["Downstairs: card 4 (entities) changed"]);
assert.deepEqual(d.entitiesAdded, ["binary_sensor.wi_fi_point"]);
assert.deepEqual(d.entitiesRemoved, ["binary_sensor.wifi_point", "sensor.outside_temp"]);

// websocket commands that change things
for (const t of ["call_service", "lovelace/config/save", "lovelace/resources/create", "backup/generate", "frontend/set_user_data", "config/entity_registry/update"]) assert.ok(wsWrites(t), t);
for (const t of ["get_states", "lovelace/config", "lovelace/resources", "subscribe_events", "backup/info", "frontend/get_user_data", "system_log/list"]) assert.ok(!wsWrites(t), t);

// steps as strings
assert.deepEqual(parseSteps("shot:open click:Front room pinch:0.5,0.5,2,first set:light.kitchen=turn_off"), [
  { shot: "open" }, { click: "Front room" }, { pinch: [0.5, 0.5, 2], lift: "first" }, { set: "light.kitchen=turn_off" },
]);

// a named .env file gives both the address and the token, over HA_URL and HA_TOKEN
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ha-kit-"));
const env = path.join(dir, "lancre.env");
fs.writeFileSync(env, "# the cottage\nFLOORPLAN_HA_URL=http://lancre.example.com:8123/\nFLOORPLAN_HA_TOKEN='headology-token'\n");
assert.deepEqual(access({ HA_ENV_FILE: env, HA_URL: "http://ankh-morpork.example.com", HA_TOKEN: "vetinari" }), { url: "http://lancre.example.com:8123", token: "headology-token", from: env });
assert.deepEqual(access({ HA_URL: "http://ankh-morpork.example.com/", HA_TOKEN: "vetinari" }).url, "http://ankh-morpork.example.com");
assert.throws(() => access({ HA_URL: "http://ankh-morpork.example.com" }), /HA_TOKEN/);
const longLived = path.join(dir, "watch.env");
fs.writeFileSync(longLived, "HA_URL=http://pseudopolis-yard.example.com\nHA_LONG_LIVED_TOKEN=vimes-token\n");
assert.equal(access({ HA_ENV_FILE: longLived }).token, "vimes-token");

// a relative path is the caller's, then the kit's
const ha = make({ settings: { HA_ENV_FILE: env, HA_CWD: dir }, kitDir: path.join(here, "..") });
assert.equal(resolvePath("lancre.env"), env);
assert.equal(resolvePath("bench/fixtures/lancre-cottage.yaml"), path.join(here, "..", "bench", "fixtures", "lancre-cottage.yaml"));

// changes need act; the token never shows in an error
await assert.rejects(ha.deploy({ dashboard: "lancre-cottage" }), /not in this ask/);
await assert.rejects(ha.call("light", "turn_off", {}), /not in this ask/);
await assert.rejects(ha.ws("lovelace/config/save", {}), /not in this ask/);
await assert.rejects(ha.ws("auth/long_lived_access_token", {}), /credential/);
await assert.rejects(ha.find("x"), (e) => !e.message.includes("headology-token"));
fs.rmSync(dir, { recursive: true });
console.log("offline: all passed");
