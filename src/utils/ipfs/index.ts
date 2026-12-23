import { EffectContext, S } from "envio";
import axios from "axios";
import https from "https";

/** The most files fetched from one gateway at a time. The rest wait in line. */
export const MAX_PARALLEL_FETCHES = 100;

const httpsAgent = new https.Agent({
  // rejectUnauthorized: false, // Disable TLS cert check for debug
  keepAlive: true,
  maxSockets: MAX_PARALLEL_FETCHES,
});

const lines = new Map<string, { free: number; waiting: (() => void)[] }>();

/**
 * Runs a fetch once the gateway has a free place. Envio starts every fetch of
 * a batch at once, which in a resync can be thousands. A deadline must start
 * inside `run`: if it also counted the wait, a few slow files would hold every
 * connection until all the files behind them had timed out unrequested.
 */
async function inTurn<T>(endpoint: string, run: () => Promise<T>): Promise<T> {
  let line = lines.get(endpoint);
  if (!line) {
    line = { free: MAX_PARALLEL_FETCHES, waiting: [] };
    lines.set(endpoint, line);
  }
  const { waiting } = line;
  if (line.free > 0) line.free--;
  else await new Promise<void>((resolve) => waiting.push(resolve));
  try {
    return await run();
  } finally {
    // Hand the place to the next in line, or give it back.
    const next = waiting.shift();
    if (next) next();
    else line.free++;
  }
}

// How long to wait for one gateway. A file the CDN cannot locate takes about
// 55 s to fail, and blocks indexing meanwhile. Item files give up sooner
// (ITEM_REQUEST_TIMEOUT_MS) because a failed item is fetched again later (see
// mappings/helpers/itemMetadata.ts). List and evidence files are read only
// once, so they wait long enough for a slow gateway.
const DEFAULT_REQUEST_TIMEOUT_MS = 60_000;
export const ITEM_REQUEST_TIMEOUT_MS = 15_000;
const MAX_FILE_BYTES = 5_000_000;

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

export type FetchOptions = {
  timeoutMs?: number;
  /** Turns a downloaded file into one the schema and the database accept. */
  clean?: (file: unknown) => unknown;
};

async function fetchFromEndpoint<T extends object>(
  endpoint: string,
  ipfsHash: string,
  context: EffectContext,
  schema: S.Schema<T>,
  { timeoutMs, clean }: Required<FetchOptions>
): Promise<T | null> {
  const url = `${endpoint}/${ipfsHash}`;
  try {
    const { data } = await inTurn(endpoint, () =>
      axios.get<unknown>(url, {
        httpsAgent,
        signal: AbortSignal.timeout(timeoutMs),
        maxContentLength: MAX_FILE_BYTES,
      })
    );

    // A gateway can return HTML or an error object with HTTP 200. HTML fails
    // the schema. An object with none of the schema's fields is a gateway
    // error if it has an "error" key; otherwise it is a file that just lacks
    // them, which is saved as it is.
    const parsed = S.parseOrThrow(clean(data), schema);
    if (Object.values(parsed).some((value) => value !== undefined)) {
      return parsed;
    }
    if (!(typeof data === "object" && data !== null && "error" in data)) {
      context.log.warn(`No recognized fields in ${url}; saved as it is`);
      return parsed;
    }
    context.log.warn(`Gateway error object from ${url}`);
  } catch (error) {
    context.log.warn(
      axios.isAxiosError(error)
        ? `IPFS request failed: ${url}: ${error.response?.status ?? error.code ?? error.name}`
        : `Invalid IPFS metadata: ${url}: ${error}`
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
  schema: S.Schema<T>,
  {
    timeoutMs = DEFAULT_REQUEST_TIMEOUT_MS,
    clean = (file) => file,
  }: FetchOptions = {}
): Promise<T> {
  const endpoints = [
    process.env.ENVIO_KLEROS_CDN_LINK || "",
    ...fallbackGateways(),
  ].filter(Boolean);
  if (endpoints.length === 0) {
    throw new Error(
      "No IPFS gateway configured: set ENVIO_KLEROS_CDN_LINK or ENVIO_IPFS_FALLBACK_GATEWAYS"
    );
  }

  for (const endpoint of endpoints) {
    const metadata = await fetchFromEndpoint(
      endpoint,
      ipfsHash,
      context,
      schema,
      { timeoutMs, clean }
    );
    if (metadata) {
      return metadata;
    }
  }

  throw new Error(`Unable to fetch valid metadata for ${ipfsHash} from any IPFS gateway`);
}
