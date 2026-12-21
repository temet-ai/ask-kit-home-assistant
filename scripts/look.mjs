export const meta = {
  purpose:
    "Look at a deployed dashboard in the real frontend at phone (390 px) and desktop (1440 px) size: screenshots after the steps, the cards that failed (error cards with their entity), what a tap opened, browser complaints, and the card resources the page loaded. Always read-only: a tap that would switch something is dropped and listed in dropped. To show a switched entity, switch it first with ha.call when the request asks for that. Look at the screenshots with view(path).",
  params: {
    dashboard: "its url_path (lovelace for Overview)",
    view: "a view's path to open first",
    steps: "steps in order, such as [\"shot:open\", \"click:Kitchen\", \"shot:sheet\", \"key:Escape\", \"scroll:bottom\", \"shot:bottom\", \"view:garden\", \"shot:garden\"]; a click on a view's tab opens that view; default one shot",
    sizes: "phone, desktop or both (default)",
  },
  returns: "{address, readOnly, shotsIn, sizes:[{size, shots:[{name, path}], msToCards, cardsOnLastView, errorCards, steps:[{step, ok, dialog?, note?}], complaints, dropped?, resourcesLoaded}]}",
  example: 'await scripts.run("look", { dashboard: "lancre-cottage", steps: ["shot:open", "click:Kitchen", "shot:sheet"] })',
};

export default async function ({ ha }, { dashboard, view, steps, sizes } = {}) {
  return ha.look({ dashboard, view, steps, sizes });
}
