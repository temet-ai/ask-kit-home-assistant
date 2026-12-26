export const meta = {
  purpose:
    "Take a still from a camera and save it on this machine, undamaged, with its size and the time it was taken. Several stills, or one a little later, with wait, count and every. Changes nothing in Home Assistant. Use this instead of fetching /api/camera_proxy by hand.",
  params: {
    entity: "the camera's entity id",
    file: "where to save it: the path the caller gave. Left out, it is kept in the kit's state folder, where the caller can open it later",
    wait: "seconds before the first still, default 0",
    count: "how many stills, default 1; with more, -1, -2 and so on go before the extension",
    every: "seconds between stills, default 10",
  },
  returns: "{homeAssistant, entity, timeZone, stills:[{path, bytes, type, width, height, takenAt}]}",
  example: 'await scripts.run("still", { entity: "camera.front_gate", file: "/tmp/lancre/gate.jpg" })',
};

export default async function ({ ha }, { entity, file, wait = 0, count = 1, every = 10 } = {}) {
  return ha.still({ entity, file, wait: Number(wait), count: Number(count), every: Number(every) });
}
