export const meta = {
  purpose:
    "Find entities by what people call them: every entity whose id, name, area, device or integration holds all the words, with its state. Use it before naming an entity id anywhere: ids that look right and are not are the most common dashboard fault.",
  params: { words: "words to look for, such as \"kitchen light\" or \"motion\"", domain: "only this domain, such as light or sensor", area: "only this area (room)" },
  returns: "{homeAssistant, matches:[{id, state, name, area, device, integration, unit}], total, note?}",
  example: 'await scripts.run("find", { words: "front room", domain: "light" })',
};

export default async function ({ ha }, { words = "", domain, area } = {}) {
  return ha.find(String(words), { domain, area });
}
