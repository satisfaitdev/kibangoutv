import { handleRelayRequest } from "../../lib/stream-core.mjs";

export default async function handler(request) {
  return handleRelayRequest(request);
}
