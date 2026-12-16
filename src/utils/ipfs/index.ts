import { EffectContext } from "envio";
import axios from "axios";
import https from "https";

const httpsAgent = new https.Agent({
  // rejectUnauthorized: false, // Disable TLS cert check for debug
  keepAlive: true,
  maxSockets: 100,
});

const RETRY_DELAY_MS = 5000;
const GATEWAY_TIMEOUT_MS = 30_000;

async function fetchFromEndpoint(
  endpoint: string,
  ipfsHash: string,
  context: EffectContext
): Promise<JSON | null> {
  try {
    const response = await axios.get(`${endpoint}/${ipfsHash}`, {
      httpsAgent,
      timeout: GATEWAY_TIMEOUT_MS,
    });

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

export async function tryFetchIpfsFile(
  tokenId: string,
  context: EffectContext,
  retry = true
): Promise<JSON | null> {
  const endpoints = [
    process.env.ENVIO_KLEROS_CDN_LINK || "",
    "https://ipfs.io/ipfs",
  ];

  for (const endpoint of endpoints) {
    if (!endpoint) continue;

    const metadata = await fetchFromEndpoint(endpoint, tokenId, context);
    if (metadata) {
      return metadata;
    }
  }

  if (retry) {
    await new Promise((r) => setTimeout(r, RETRY_DELAY_MS));
    return tryFetchIpfsFile(tokenId, context, false);
  }

  context.log.warn(`No gateway served IPFS file ${tokenId}`);
  return null;
}
