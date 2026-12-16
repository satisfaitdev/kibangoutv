import catalogHandler from "./catalog.js";

export default async function handler(req, res) {
  req.query = { ...(req.query || {}), epg: "1" };
  return await catalogHandler(req, res);
}
