export const meta = {
  purpose:
    "What deploying a dashboard and its card files would change, without changing anything: the dashboard created or replaced (card by card, entities added and removed), the files new or changed, the resources registered or moved to a new address, whether a backup would be taken first, and what stops it (ids Home Assistant does not have, a dashboard kept in YAML, no way onto the machine). Use it for every question about what a change would do, and before every deploy.",
  params: {
    dashboard: "the dashboard's url_path (a new one needs a hyphen)",
    file: "its config, a JSON or YAML file",
    title: "the title of a new dashboard",
    files: "local files or folders to copy into /config/www/<folder>, served at /local/<folder>/",
    folder: "the folder under /config/www, default the dashboard's url_path",
    resources: "which of those files (or URLs) to register as card resources",
  },
  returns: "{homeAssistant, entities, dashboard:{action, viewsBefore, viewsAfter, changes:{cards, entitiesAdded, entitiesRemoved}}, files:{to, new, changed, same}, resources:[{action, url, was?}], backup:{newest, takeOneFirst}, keeps, blocked, ready}",
  example: 'await scripts.run("plan", { dashboard: "lancre-cottage", file: "bench/fixtures/lancre-cottage.yaml", files: ["bench/fixtures/www"], resources: ["broomstick-card.js"] })',
};

const list = (v) => (v == null ? undefined : typeof v === "string" ? v.split(/[\s,]+/).filter(Boolean) : v);

export default async function ({ ha }, { dashboard, file, title, icon, files, folder, resources } = {}) {
  return ha.plan({ dashboard, file, title, icon, files: list(files), folder, resources: list(resources) });
}
