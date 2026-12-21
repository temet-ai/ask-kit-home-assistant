export const meta = {
  purpose:
    "Take a backup of Home Assistant and its database, to its local backup location, and say when it finished and how big it is. Run it only when the request asks for a backup, or before a change the request asked for. The backups there are: await ha.backups().",
  params: { name: "the backup's name, default \"before a change by ask-kit <time>\"" },
  returns: "{id, name, date, bytes, agents, seconds}",
  example: 'await scripts.run("backup", { name: "before the new kitchen dashboard" })',
};

export default async function ({ ha }, { name } = {}) {
  return ha.backup({ name });
}
