export const meta = {
  purpose:
    "Every dashboard (url_path, title, storage or YAML mode, views, cards, custom cards) and every registered card resource with the dashboards that use it, and the resources nothing uses. Every resource loads on every dashboard, so unused ones slow phones.",
  params: {},
  returns: "{homeAssistant, resourceMode, dashboards:[{url_path, title, mode, views, cards, customCards, entities | config}], resources:[{id, url, type, usedBy}], unused:[url]}",
  example: 'await scripts.run("dashboards")',
};

export default async function ({ ha }) {
  return ha.dashboards();
}
