export const meta = {
  purpose:
    "Deploy a dashboard and its card files to Home Assistant: run this only when the request asks for the deploy in its own words (for what a deploy would change, run plan). It carries out plan's changes: a backup when none is from the last 24 hours, keeps the dashboard's config, the resource list and the files it replaces, copies the files, registers the resources with ?v=<hash>, saves the dashboard, and gives the address. It stops, changing nothing, when plan is blocked.",
  params: {
    dashboard: "the dashboard's url_path (a new one needs a hyphen)",
    file: "its config, a JSON or YAML file",
    title: "the title of a new dashboard",
    files: "local files or folders to copy into /config/www/<folder>, served at /local/<folder>/",
    folder: "the folder under /config/www, default the dashboard's url_path",
    resources: "which of those files (or URLs) to register as card resources",
  },
  returns: "{done: true, changed, kept, address, plan} or {done: false, why, plan}",
  example: 'await scripts.run("deploy", { dashboard: "lancre-cottage", file: "bench/fixtures/lancre-cottage.yaml", files: ["bench/fixtures/www"], resources: ["broomstick-card.js"] })',
};

const list = (v) => (v == null ? undefined : typeof v === "string" ? v.split(/[\s,]+/).filter(Boolean) : v);

export default async function ({ ha }, { dashboard, file, title, icon, files, folder, resources } = {}) {
  return ha.deploy({ dashboard, file, title, icon, files: list(files), folder, resources: list(resources) });
}
