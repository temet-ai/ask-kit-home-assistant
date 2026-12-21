export const meta = {
  purpose:
    "How entities changed over time: the state now, how many changes, hours in each state, and the last changes with their times (in Home Assistant's time zone). Look at a sensor's history before building on it: some report only while armed, or never.",
  params: { entities: "entity ids, a list or one string separated by spaces or commas", hours: "how far back, default 24", since: "a start date instead (ISO)", until: "an end date (ISO), default now" },
  returns: "{homeAssistant, timeZone, from, to, entities:[{id, now, changes, hoursIn:{state: hours}, timeline:[{state, at}], note?}]}",
  example: 'await scripts.run("history", { entities: "binary_sensor.bedroom_motion", hours: 48 })',
};

export default async function ({ ha }, { entities, hours = 24, since, until } = {}) {
  const ids = typeof entities === "string" ? entities.split(/[\s,]+/).filter(Boolean) : entities;
  return ha.history(ids, { hours: Number(hours), since, until });
}
