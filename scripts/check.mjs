export const meta = {
  purpose:
    "Check entity ids against Home Assistant: which ones it does not have, with the ids most like each, and which are unavailable or disabled. Give a dashboard (its url_path), a dashboard file (JSON or YAML) or a list of ids. For a dashboard it also names the custom cards it uses and the resource that provides each.",
  params: { dashboard: "a dashboard's url_path (lovelace for Overview)", file: "a dashboard file, JSON or YAML", entities: "a list of entity ids, or one string with ids separated by spaces or commas" },
  returns: "{homeAssistant, source, named, ok, missing:[{id, near:[\"id (name)\"]}], unavailable, disabled, customCards?}",
  example: 'await scripts.run("check", { dashboard: "lancre-cottage" })',
};

export default async function ({ ha }, { dashboard, file, entities } = {}) {
  if (typeof entities === "string") entities = entities.split(/[\s,]+/).filter(Boolean);
  return ha.check({ dashboard, file, entities });
}
