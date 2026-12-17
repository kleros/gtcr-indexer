import { EffectContext } from "envio";
import axios from "axios";
import https from "https";

const httpsAgent = new https.Agent({
  // rejectUnauthorized: false, // Disable TLS cert check for debug
  keepAlive: true,
  maxSockets: 100,
});

async function fetchFromEndpoint(
  endpoint: string,
  ipfsHash: string,
  context: EffectContext
): Promise<JSON | null> {
  try {
    const response = await axios.get(`${endpoint}/${ipfsHash}`, { httpsAgent });

    if (response.data) {
      const metadata: any = response.data;
      context.log.info(metadata);
      return metadata;
    } else {
      throw new Error("Unable to fetch from endpoint");
    }
  } catch (e) {
    context.log.warn(`Unable to fetch from ${endpoint}/${ipfsHash} : ${e}`);
  }
  return null;
}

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

export async function tryFetchIpfsFile(
  tokenId: string,
  context: EffectContext
): Promise<JSON | null> {
  const endpoints = [
    process.env.ENVIO_KLEROS_CDN_LINK || "",
    ...fallbackGateways(),
  ];

  for (const endpoint of endpoints) {
    if (!endpoint) continue;

    const metadata = await fetchFromEndpoint(endpoint, tokenId, context);
    if (metadata) {
      return metadata;
    }
  }

  context.log.error("Unable to fetch from all endpoints");
  return null;
}
