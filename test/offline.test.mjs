// Offline checks of the parts that need no Home Assistant: node test/offline.test.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { access, configDiff, customCards, entitiesIn, imageInfo, joinDevices, make, nearIds, readConfigFile, resolvePath, stampConfig, wsWrites } from "../ha.mjs";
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
// devices by maker, model, room or integration, with their disabled entities; a comma starts another search
const house = {
  devs: [
    { id: "d1", name: "gate plug", name_by_user: "Gate plug", manufacturer: "Shelly", model: "Plus Plug S", area_id: "a1", config_entries: ["c1"] },
    { id: "d2", name: "Goat", manufacturer: "Dibbler", model: "Mower 2", area_id: null, config_entries: ["c2"] },
  ],
  ents: [{ entity_id: "sensor.gate_power", device_id: "d1", platform: "shelly" }, { entity_id: "switch.gate_led", device_id: "d1", platform: "shelly", disabled_by: "user" }, { entity_id: "number.goat_height", device_id: "d2", platform: "mower" }],
  states: [{ entity_id: "sensor.gate_power", state: "4", attributes: { unit_of_measurement: "W" } }, { entity_id: "number.goat_height", state: "3", attributes: { min: 1, max: 9, icon: "mdi:x" } }],
  areas: [{ area_id: "a1", name: "Garage" }],
  entries: [{ entry_id: "c1", domain: "shelly", title: "Gate", state: "loaded" }, { entry_id: "c2", domain: "mower", title: "Goat", state: "loaded" }],
};
const plug = joinDevices(house, "shelly garage");
assert.deepEqual(plug.devices, [{ name: "Gate plug", maker: "Shelly", model: "Plus Plug S", area: "Garage", integrations: ["shelly"], entities: [{ id: "sensor.gate_power", state: "4", unit: "W" }, { id: "switch.gate_led", state: null, unit: null, disabledBy: "user" }] }]);
assert.deepEqual(joinDevices(house, "shelly, mower").devices.map((d) => d.name), ["Gate plug", "Goat"]);
assert.deepEqual(joinDevices(house, "mower").devices[0].entities[0].attributes, { min: 1, max: 9 });
assert.deepEqual(joinDevices(house, "shelly").integrations, [{ domain: "shelly", title: "Gate", state: "loaded" }]);

// a camera's picture is saved byte for byte, where the caller said; an answer that is no picture is an error
const jpeg = Buffer.from("ffd8ffe000040000ffc0000b080168028001011100ffda00fffe80ffd9", "hex");
assert.deepEqual(imageInfo(jpeg), { type: "jpg", width: 640, height: 360 });
assert.equal(imageInfo(Buffer.from("<html>")), null);
const server = http.createServer((req, res) => {
  if (req.url === "/api/config") return res.writeHead(200, { "Content-Type": "application/json" }).end('{"time_zone":"Africa/Johannesburg"}');
  if (req.url === "/api/camera_proxy/camera.gate") return res.writeHead(200, { "Content-Type": "image/jpeg" }).end(jpeg);
  res.writeHead(200, { "Content-Type": "text/plain" }).end("no picture");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const cam = make({ settings: { HA_URL: `http://127.0.0.1:${server.address().port}`, HA_TOKEN: "headology-token" } });
const one = await cam.still({ entity: "camera.gate", file: path.join(dir, "new", "gate.jpg") });
assert.deepEqual(fs.readFileSync(path.join(dir, "new", "gate.jpg")), jpeg);
assert.equal(one.stills[0].width, 640);
const two = await cam.still({ entity: "camera.gate", file: path.join(dir, "gate.jpg"), count: 2, every: 0 });
assert.deepEqual(two.stills.map((s) => path.basename(s.path)), ["gate-1.jpg", "gate-2.jpg"]);
assert.deepEqual(await cam.rest("GET", "/api/camera_proxy/camera.gate"), jpeg);
await assert.rejects(cam.still({ entity: "camera.cellar" }), /did not answer with a picture/);
server.closeAllConnections();
server.close();
fs.rmSync(dir, { recursive: true });
console.log("offline: all passed");
