import { handleRelayRequest } from "../lib/stream-core.mjs";

export async function OPTIONS(request) {
  return handleRelayRequest(request);
}

export async function HEAD(request) {
  return handleRelayRequest(request);
}

export async function GET(request) {
  return handleRelayRequest(request);
}
