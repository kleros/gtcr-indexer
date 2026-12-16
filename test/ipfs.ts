import assert from "node:assert/strict";
import axios, { AxiosError } from "axios";
import { EffectArgs, EffectContext, S } from "envio";
import { fetchItemData } from "../src/utils/ipfs/fetchItemData";
import { fetchEvidenceData } from "../src/utils/ipfs/fetchEvidenceData";
import { fetchRegistryMetadata } from "../src/utils/ipfs/fetchRegistryMetadata";

const cdn = "https://cdn.example/ipfs";
const fallback = "https://ipfs.io/ipfs";
const item = {
  columns: [
    {
      label: "Symbol",
      description: "Ticker",
      type: "text",
      isIdentifier: true,
    },
  ],
  values: { Symbol: "USD1" },
};

// Envio exposes opaque effect types. Exercise the actual handlers and output
// schemas without starting an indexer or opening a network connection.
type RuntimeEffect = {
  handler: (args: EffectArgs<{ ipfsHash: string }>) => Promise<unknown>;
  output: S.Schema<unknown>;
  defaultShouldCache: boolean;
};

async function runEffect(effect: unknown, ipfsHash = "cid/item.json") {
  const { handler, defaultShouldCache } = effect as RuntimeEffect;
  const context: EffectContext = {
    cache: defaultShouldCache,
    log: { debug() {}, info() {}, warn() {}, error() {} },
    effect: async () => {
      throw new Error("Unexpected nested effect");
    },
  };
  const result = await handler({ input: { ipfsHash }, context });
  return { result, cache: context.cache };
}

describe("IPFS effects", () => {
  const originalAdapter = axios.defaults.adapter;
  const originalCdn = process.env.ENVIO_KLEROS_CDN_LINK;
  let requests: string[];
  let signals: unknown[];
  let responses: unknown[];

  beforeEach(() => {
    process.env.ENVIO_KLEROS_CDN_LINK = cdn;
    requests = [];
    signals = [];
    responses = [];
    axios.defaults.adapter = async (config) => {
      requests.push(config.url!);
      signals.push(config.signal);
      const data = responses.shift();
      return { config, data, headers: {}, status: 200, statusText: "OK" };
    };
  });

  afterEach(() => {
    axios.defaults.adapter = originalAdapter;
    if (originalCdn === undefined) delete process.env.ENVIO_KLEROS_CDN_LINK;
    else process.env.ENVIO_KLEROS_CDN_LINK = originalCdn;
  });

  for (const [name, effect, payload] of [
    ["item", fetchItemData, item],
    ["registry", fetchRegistryMetadata, { metadata: { tcrTitle: "Tokens" } }],
    ["evidence", fetchEvidenceData, { fileURI: "/ipfs/cid" }],
  ] as const) {
    it(`rejects cached nulls and falls back on invalid ${name} JSON`, async () => {
      const { output } = effect as unknown as RuntimeEffect;
      assert.throws(() => S.parseOrThrow(null, output));
      const expected = S.parseOrThrow(payload, output);
      responses = [{ error: "unavailable" }, payload];
      const { result, cache } = await runEffect(effect);
      assert.deepEqual(result, expected);
      assert.equal(cache, true);
      assert.deepEqual(requests, [
        `${cdn}/cid/item.json`,
        `${fallback}/cid/item.json`,
      ]);
    });
  }

  it("does not stop on a gateway's HTTP 200 HTML error page", async () => {
    responses = ["<html>Bad gateway</html>", item];
    assert.deepEqual(await runEffect(fetchItemData), {
      result: item,
      cache: true,
    });
    assert.equal(requests.length, 2);
  });

  it("skips the unset CDN and bounds each request", async () => {
    delete process.env.ENVIO_KLEROS_CDN_LINK;
    responses = [item];
    await runEffect(fetchItemData);
    assert.ok(signals[0] instanceof AbortSignal);
    assert.deepEqual(requests, [`${fallback}/cid/item.json`]);
  });

  it("retries once and only caches successful results", async function () {
    this.timeout(10_000);
    const attempts = new Map<string, number>();
    axios.defaults.adapter = async (config) => {
      const key = config.url!.split("/").pop()!;
      const count = (attempts.get(key) ?? 0) + 1;
      attempts.set(key, count);
      if (key === "recover" && count === 3) {
        return {
          config,
          data: item,
          headers: {},
          status: 200,
          statusText: "OK",
        };
      }
      throw new AxiosError("timeout", "ECONNABORTED");
    };
    const [success, ...failures] = await Promise.all([
      runEffect(fetchItemData, "recover"),
      runEffect(fetchItemData, "item"),
      runEffect(fetchEvidenceData, "evidence"),
      runEffect(fetchRegistryMetadata, "registry"),
    ]);
    assert.deepEqual(success, { result: item, cache: true });
    assert.equal(attempts.get("recover"), 3);
    for (const failure of failures) {
      assert.deepEqual(failure, { result: undefined, cache: false });
    }
    for (const key of ["item", "evidence", "registry"]) {
      assert.equal(attempts.get(key), 4);
    }
  });
});
