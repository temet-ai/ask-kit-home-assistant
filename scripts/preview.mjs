export const meta = {
  purpose:
    "See a dashboard before it is deployed: Home Assistant's real frontend with its live states, showing a local config, local card files and resources, at phone and desktop size. Every message that could change Home Assistant is dropped and listed, so a tap shows what it would have done. Returns screenshot paths (look at them with view), error cards, browser complaints and what was dropped.",
  params: {
    dashboard: "the url_path it will have",
    file: "its config, a JSON or YAML file (left out: the deployed config)",
    files: "local card files or folders, served at /local/<folder>/",
    folder: "default the dashboard's url_path",
    resources: "which of those files to load as card resources",
    view: "a view's path to open first",
    steps: "steps such as [\"shot:open\", \"click:Kitchen\", \"shot:sheet\"]; default one shot",
    sizes: "phone, desktop or both (default)",
  },
  returns: "{address, readOnly: true, shotsIn, sizes:[{size, shots:[{name, path}], msToCards, errorCards, steps, complaints, dropped, resourcesLoaded}]}",
  example: 'await scripts.run("preview", { dashboard: "lancre-cottage", file: "bench/fixtures/lancre-cottage.yaml", files: ["bench/fixtures/www"], resources: ["broomstick-card.js"], steps: ["shot:open", "click:Kitchen", "shot:sheet"] })',
};

const list = (v) => (v == null ? undefined : typeof v === "string" ? v.split(/[\s,]+/).filter(Boolean) : v);

export default async function ({ ha }, { dashboard, file, files, folder, resources, view, steps, sizes } = {}) {
  return ha.preview({ dashboard, file, files: list(files), folder, resources: list(resources), view, steps, sizes });
}
