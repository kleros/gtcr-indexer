import { EffectContext, S } from "envio";
import axios from "axios";
import https from "https";

const httpsAgent = new https.Agent({ keepAlive: true, maxSockets: 100 });
const REQUEST_TIMEOUT_MS = 10_000;
const RETRY_DELAY_MS = 5_000;

export async function tryFetchIpfsFile<T extends object>(
  ipfsHash: string,
  context: EffectContext,
  schema: S.Schema<T>
): Promise<T | undefined> {
  const endpoints = [process.env.ENVIO_KLEROS_CDN_LINK, "https://ipfs.io/ipfs"];

  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt > 0) {
      await new Promise((resolve) => setTimeout(resolve, RETRY_DELAY_MS));
    }

    for (const [index, endpoint] of endpoints.entries()) {
      if (!endpoint) continue;

      try {
        const { data } = await axios.get<unknown>(`${endpoint}/${ipfsHash}`, {
          httpsAgent,
          signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
        });

        // A gateway can serve HTML or an error object with HTTP 200. Validate
        // before accepting the response, even for schemas with optional fields.
        const parsed = S.parseOrThrow(data, schema);
        if (Object.values(parsed).some((value) => value !== undefined)) {
          return parsed;
        }
        throw new Error("No recognized metadata fields");
      } catch (error) {
        const reason = axios.isAxiosError(error)
          ? (error.response?.status ?? error.code ?? "request failed")
          : "invalid metadata";
        context.log.warn(`IPFS gateway ${index + 1} failed: ${reason}`);
      }
    }
  }

  // Keep successful results cacheable, but let a later run retry this input.
  context.cache = false;
  context.log.error("Unable to fetch valid metadata from any IPFS gateway");
  return undefined;
}
