export const meta = {
  purpose:
    "Which devices Home Assistant has, by maker, model, name, room or integration (Shelly plugs, a mower, everything in the garage), each with all its entities, enabled and disabled, their states, units and key attributes, and the integrations set up that match. A unit of W, A or kWh shows what measures power.",
  params: { words: "words that must all match; a comma starts another search, such as \"shelly, sonoff, tuya\"", area: "only this area (room)", limit: "how many devices, default 40" },
  returns: "{homeAssistant, devices:[{name, maker, model, area, integrations, disabledBy?, entities:[{id, state, unit, disabledBy?, attributes?}]}], total, integrations:[{domain, title, state}], note?}",
  example: 'await scripts.run("devices", { words: "shelly, zigbee" })',
};

export default async function ({ ha }, { words = "", area, limit = 40 } = {}) {
  return ha.devices(String(words), { area, limit: Number(limit) });
}
