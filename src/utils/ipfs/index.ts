import { EffectContext, S } from "envio";
import axios from "axios";
import https from "https";

const httpsAgent = new https.Agent({
  // rejectUnauthorized: false, // Disable TLS cert check for debug
  keepAlive: true,
  maxSockets: 100,
});

const REQUEST_TIMEOUT_MS = 10_000;
const RETRY_DELAY_MS = 5000;

async function fetchFromEndpoint<T extends object>(
  endpoint: string,
  ipfsHash: string,
  context: EffectContext,
  schema: S.Schema<T>
): Promise<T | null> {
  try {
    const { data } = await axios.get<unknown>(`${endpoint}/${ipfsHash}`, {
      httpsAgent,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    // A gateway can return HTML or an error object with HTTP 200. Even
    // schemas with only optional fields must recognize at least one field.
    const parsed = S.parseOrThrow(data, schema);
    if (Object.values(parsed).some((value) => value !== undefined)) {
      return parsed;
    }
    context.log.warn("IPFS response contained no recognized fields");
  } catch (error) {
    context.log.warn(
      axios.isAxiosError(error)
        ? `IPFS request failed: ${error.response?.status ?? error.code ?? error.name}`
        : "Invalid IPFS metadata"
    );
  }
  return null;
}

export async function tryFetchIpfsFile<T extends object>(
  tokenId: string,
  context: EffectContext,
  schema: S.Schema<T>,
  retry = true
): Promise<T> {
  const endpoints = [
    process.env.ENVIO_KLEROS_CDN_LINK || "",
    "https://ipfs.io/ipfs",
  ];

  for (const endpoint of endpoints) {
    if (!endpoint) continue;

    const metadata = await fetchFromEndpoint(endpoint, tokenId, context, schema);
    if (metadata) {
      return metadata;
    }
  }

  // Retry once after a short pause to ride out transient gateway errors.
  if (retry) {
    await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
    return tryFetchIpfsFile(tokenId, context, schema, false);
  }

  throw new Error("Unable to fetch valid metadata from any IPFS gateway");
}
