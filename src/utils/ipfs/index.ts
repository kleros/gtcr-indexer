import { EffectContext } from "envio";
import axios from "axios";
import https from "https";

const httpsAgent = new https.Agent({
  // rejectUnauthorized: false, // Disable TLS cert check for debug
  keepAlive: true,
});

const RETRY_DELAY_MS = 5000;
const GATEWAY_TIMEOUT_MS = 30_000;
const MAX_FILE_BYTES = 5_000_000;

let freeDownloads = 100;
const waitingDownloads: (() => void)[] = [];

async function whenDownloadIsFree<T>(download: () => Promise<T>): Promise<T> {
  if (freeDownloads > 0) freeDownloads--;
  else await new Promise<void>((resolve) => waitingDownloads.push(resolve));
  try {
    return await download();
  } finally {
    const startNext = waitingDownloads.shift();
    if (startNext) startNext();
    else freeDownloads++;
  }
}

const TEXT_POSTGRES_REFUSES = /[\u0000\ud800-\udfff]/gu;

export const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

function toStorable(value: unknown): unknown {
  if (typeof value === "string") {
    return value.replace(TEXT_POSTGRES_REFUSES, "");
  }
  if (Array.isArray(value)) return value.map(toStorable);
  if (!isRecord(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, field]) => [
      key.replace(TEXT_POSTGRES_REFUSES, ""),
      toStorable(field),
    ])
  );
}

export const keepUsableFields = (
  file: unknown,
  isUsable: (value: unknown, key: string) => boolean
): unknown =>
  isRecord(file)
    ? Object.fromEntries(
        Object.entries(file).filter(([key, value]) => isUsable(value, key))
      )
    : file;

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
      return toStorable(metadata);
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
