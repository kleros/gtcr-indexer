import { EffectContext, S } from "envio";
import axios from "axios";
import https from "https";

const httpsAgent = new https.Agent({
  // rejectUnauthorized: false, // Disable TLS cert check for debug
  keepAlive: true,
  maxSockets: 100,
});

// A file the CDN has stored answers in well under a second. One it cannot
// locate yet takes about 55 s to fail, and blocks indexing meanwhile. Give up
// sooner: an item whose fetch fails is fetched again later (see
// mappings/helpers/itemMetadata.ts).
const REQUEST_TIMEOUT_MS = 15_000;

// Tried in order when the Kleros CDN fails. ipfs.io and dweb.link now answer
// every server request with 429, and cloudflare-ipfs.com no longer resolves.
const DEFAULT_FALLBACK_GATEWAYS = ["https://gateway.pinata.cloud/ipfs"];

/** Comma-separated gateways in ENVIO_IPFS_FALLBACK_GATEWAYS replace the default. */
export function fallbackGateways(): string[] {
  const configured = process.env.ENVIO_IPFS_FALLBACK_GATEWAYS;
  if (configured === undefined) return DEFAULT_FALLBACK_GATEWAYS;
  return configured
    .split(",")
    .map((gateway) => gateway.trim().replace(/\/+$/, ""))
    .filter(Boolean);
}

async function fetchFromEndpoint<T extends object>(
  endpoint: string,
  ipfsHash: string,
  context: EffectContext,
  schema: S.Schema<T>
): Promise<T | null> {
  const url = `${endpoint}/${ipfsHash}`;
  try {
    const { data } = await axios.get<unknown>(url, {
      httpsAgent,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });

    // A gateway can return HTML or an error object with HTTP 200. Even
    // schemas with only optional fields must recognize at least one field.
    const parsed = S.parseOrThrow(data, schema);
    if (Object.values(parsed).some((value) => value !== undefined)) {
      return parsed;
    }
    context.log.warn(`No recognized fields in ${url}`);
  } catch (error) {
    context.log.warn(
      axios.isAxiosError(error)
        ? `IPFS request failed: ${url}: ${error.response?.status ?? error.code ?? error.name}`
        : `Invalid IPFS metadata: ${url}`
    );
  }
  return null;
}

/**
 * Fetches an IPFS file from the Kleros CDN, then from the fallback gateways,
 * and returns the first response that matches the schema. Throws if none does.
 */
export async function tryFetchIpfsFile<T extends object>(
  ipfsHash: string,
  context: EffectContext,
  schema: S.Schema<T>
): Promise<T> {
  const endpoints = [
    process.env.ENVIO_KLEROS_CDN_LINK || "",
    ...fallbackGateways(),
  ];

  for (const endpoint of endpoints) {
    if (!endpoint) continue;

    const metadata = await fetchFromEndpoint(endpoint, ipfsHash, context, schema);
    if (metadata) {
      return metadata;
    }
  }

  throw new Error(`Unable to fetch valid metadata for ${ipfsHash} from any IPFS gateway`);
}
