export const meta = {
  purpose:
    "Home Assistant's log: `ha core logs` over ssh on Home Assistant OS, `docker logs` on a Container install, else /api/error_log (empty on Home Assistant OS). Lines that match grep, with their tracebacks, and the errors and warnings the system log collected, with counts and source lines.",
  params: { grep: "a regex for the lines to keep, such as \"error|warning\" or a logger name", lines: "how many of the last matching entries, default 150", since: "for docker logs: a time such as 2h or an ISO date" },
  returns: "{homeAssistant, source, matched, lines:[entry], errorsAndWarnings:[{level, logger, message, count, last, source, exception?}], timeZone}",
  example: 'await scripts.run("logs", { grep: "template|error" })',
};

export default async function ({ ha }, { grep, lines = 150, since } = {}) {
  return ha.logs({ grep, lines: Number(lines), since });
}
