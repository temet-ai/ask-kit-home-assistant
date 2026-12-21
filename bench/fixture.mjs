// Sets up the bench on floorplan's example Home Assistant (Weatherwax Cottage), and on nothing else.
//
//   HA_ENV_FILE=<floorplan>/example/.env node bench/fixture.mjs
//
// It copies the bench's card files into /config/www/lancre-cottage, registers broomstick-card.js and
// octarine-card.js (which no dashboard uses), and saves the dashboard lancre-cottage with two entity ids
// that look right and are not (lancre-cottage-broken.yaml). It uses the kit's own deploy, so the first
// run also takes a backup.
import path from "node:path";
import { make, readConfigFile } from "../ha.mjs";

const here = path.dirname(new URL(import.meta.url).pathname);
const ha = make({ act: true, settings: { HA_ENV_FILE: process.env.HA_ENV_FILE, HA_URL: process.env.HA_URL, HA_TOKEN: process.env.HA_TOKEN } });
const where = await ha.where();
if (where.location !== "Weatherwax Cottage") {
  console.error(`refused: ${where.url} is "${where.location}", not floorplan's example Home Assistant (Weatherwax Cottage)`);
  process.exit(2);
}
const www = path.join(here, "fixtures", "www");
const files = await ha.deploy({ folder: "lancre-cottage", files: [www], resources: ["broomstick-card.js", "octarine-card.js"] });
console.log(files.done ? files.changed.join("\n") : `not deployed: ${files.why.join("; ")}`);
const boards = await ha.ws("lovelace/dashboards/list");
if (!boards.some((b) => b.url_path === "lancre-cottage")) await ha.ws("lovelace/dashboards/create", { url_path: "lancre-cottage", title: "Lancre Cottage", icon: "mdi:broom", show_in_sidebar: true, require_admin: false });
await ha.ws("lovelace/config/save", { url_path: "lancre-cottage", config: readConfigFile(path.join(here, "fixtures", "lancre-cottage-broken.yaml")) });
console.log(`saved dashboard lancre-cottage on ${where.url}, with binary_sensor.wifi_point and sensor.outside_temp`);
