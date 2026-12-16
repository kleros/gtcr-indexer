import { EffectContext } from "envio";
import axios from "axios";
import https from "https";
import { limitConcurrency } from "../limitConcurrency";

const httpsAgent = new https.Agent({
  // rejectUnauthorized: false, // Disable TLS cert check for debug
  keepAlive: true,
});

const RETRY_DELAY_MS = 5000;
const GATEWAY_TIMEOUT_MS = 30_000;
const MAX_FILE_BYTES = 5_000_000;

const whenDownloadIsFree = limitConcurrency(100);

const TEXT_POSTGRES_REFUSES = /[\u0000\ud800-\udfff]/gu;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const toStorable = (text: string) => text.replace(TEXT_POSTGRES_REFUSES, "");

const losesNameClash = (file: object, key: string) => {
  const name = toStorable(key);
  return name !== key && Object.prototype.hasOwnProperty.call(file, name);
};

export const withStorableKeys = (file: unknown): unknown =>
  isRecord(file)
    ? Object.fromEntries(
        Object.entries(file)
          .filter(([key]) => !losesNameClash(file, key))
          .map(([key, value]) => [toStorable(key), value])
      )
    : file;

export const keepUsableFields = (
  file: unknown,
  isUsable: (value: unknown, key: string) => boolean
): unknown => {
  const fields = withStorableKeys(file);
  return isRecord(fields)
    ? Object.fromEntries(
        Object.entries(fields)
          .filter(([key, value]) => isUsable(value, key))
          .map(([key, value]) => [
            key,
            typeof value === "string" ? toStorable(value) : value,
          ])
      )
    : fields;
};

async function fetchFromEndpoint(
  endpoint: string,
  ipfsHash: string,
  context: EffectContext
): Promise<unknown> {
  try {
    const response = await whenDownloadIsFree(() =>
      axios.get(`${endpoint}/${ipfsHash}`, {
        httpsAgent,
        signal: AbortSignal.timeout(GATEWAY_TIMEOUT_MS),
        maxContentLength: MAX_FILE_BYTES,
      })
    );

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
): Promise<unknown> {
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
