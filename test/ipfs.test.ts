import assert from "node:assert/strict";
import axios from "axios";
import { EffectContext, S } from "envio";
import { fallbackGateways, MAX_PARALLEL_FETCHES, tryFetchIpfsFile } from "../src/utils/ipfs";
import { fetchItemData } from "../src/utils/ipfs/fetchItemData";
import { fetchEvidenceData } from "../src/utils/ipfs/fetchEvidenceData";
import { fetchRegistryMetadata } from "../src/utils/ipfs/fetchRegistryMetadata";

const log = { warn() {}, error() {}, info() {}, debug() {} };
const env = (name: string, value: string | undefined) => {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
};

describe("IPFS gateways", () => {
  const adapter = axios.defaults.adapter;
  const cdn = process.env.ENVIO_KLEROS_CDN_LINK;
  const fallbacks = process.env.ENVIO_IPFS_FALLBACK_GATEWAYS;
  const schema = S.schema({ title: S.optional(S.string) });
  const context: EffectContext = {
    log,
    cache: true,
    effect: async () => assert.fail("Unexpected nested effect"),
  };

  beforeEach(() => {
    process.env.ENVIO_KLEROS_CDN_LINK = "https://cdn.example/ipfs";
    process.env.ENVIO_IPFS_FALLBACK_GATEWAYS = "https://fallback.example/ipfs";
  });
  afterEach(() => {
    axios.defaults.adapter = adapter;
    env("ENVIO_KLEROS_CDN_LINK", cdn);
    env("ENVIO_IPFS_FALLBACK_GATEWAYS", fallbacks);
  });

  // From kleros/gtcr-indexer#11 by lovon-spec.
  const errors = { HTML: "<html/>", JSON: { error: "bad gateway" } };
  for (const [kind, invalid] of Object.entries(errors)) {
    it(`falls back with a fresh deadline on HTTP 200 ${kind} errors`, async () => {
      const signals: unknown[] = [];
      axios.defaults.adapter = async (config) => {
        signals.push(config.signal);
        const data =
          config.url === "https://fallback.example/ipfs/cid" ? { title: "OK" } : invalid;
        return { config, data, headers: {}, status: 200, statusText: "OK" };
      };
      const result = await tryFetchIpfsFile("cid", context, schema);
      assert.deepEqual(result, { title: "OK" });
      assert.equal(signals.length, 2);
      assert.ok(signals.every((signal) => signal instanceof AbortSignal));
      assert.notEqual(signals[0], signals[1]);
    });
  }

  it("gives up on a gateway at the deadline and tries the next", async () => {
    axios.defaults.adapter = (config) =>
      config.url === "https://fallback.example/ipfs/cid"
        ? Promise.resolve({ config, data: { title: "OK" }, headers: {}, status: 200, statusText: "OK" })
        : // Hangs until the deadline aborts it, and forever without one.
          new Promise((_, reject) =>
            config.signal?.addEventListener?.("abort", () =>
              reject(new axios.CanceledError("deadline"))
            )
          );
    const started = Date.now();
    assert.deepEqual(await tryFetchIpfsFile("cid", context, schema, { timeoutMs: 50 }), { title: "OK" });
    assert.ok(Date.now() - started < 1_000);
  });

  it("starts a file's deadline when it is requested, not while it waits in line", async () => {
    let active = 0;
    let most = 0;
    axios.defaults.adapter = async (config) => {
      most = Math.max(most, ++active);
      try {
        // Slow files never answer; the others take a moment, as real ones do.
        await new Promise<void>((resolve, reject) => {
          config.signal?.addEventListener?.("abort", () =>
            reject(new axios.CanceledError("deadline"))
          );
          if (!config.url!.includes("/slow")) setTimeout(resolve, 20);
        });
        return { config, data: { title: "OK" }, headers: {}, status: 200, statusText: "OK" };
      } finally {
        active--;
      }
    };
    process.env.ENVIO_IPFS_FALLBACK_GATEWAYS = "";
    const fetchAll = (name: string, count: number) =>
      Promise.allSettled(
        Array.from({ length: count }, (_, n) =>
          tryFetchIpfsFile(`${name}${n}`, context, schema, { timeoutMs: 500 })
        )
      );
    // The slow files take every place, for as long as the others' deadline.
    const [slow, good] = await Promise.all([
      fetchAll("slow", MAX_PARALLEL_FETCHES),
      fetchAll("good", MAX_PARALLEL_FETCHES * 2),
    ]);
    assert.ok(slow.every(({ status }) => status === "rejected"));
    assert.ok(good.every(({ status }) => status === "fulfilled"));
    assert.equal(most, MAX_PARALLEL_FETCHES);
  });

  it("logs why a response was rejected", async () => {
    const warnings: string[] = [];
    axios.defaults.adapter = async (config) => ({
      config,
      data: { title: 42 },
      headers: {},
      status: 200,
      statusText: "OK",
    });
    await assert.rejects(
      tryFetchIpfsFile("cid", { ...context, log: { ...log, warn: (m: string) => warnings.push(m) } } as any, schema)
    );
    assert.match(warnings[0], /^Invalid IPFS metadata: https:\/\/cdn\.example\/ipfs\/cid: .+/);
  });

  it("keeps a file with no known fields, unless it's a gateway error", async () => {
    axios.defaults.adapter = async (config) => ({
      config,
      data: { name: "a list file without our fields" },
      headers: {},
      status: 200,
      statusText: "OK",
    });
    assert.deepEqual(await tryFetchIpfsFile("cid", context, schema), { title: undefined });
  });

  it("says so when no gateway is configured", async () => {
    process.env.ENVIO_KLEROS_CDN_LINK = "";
    process.env.ENVIO_IPFS_FALLBACK_GATEWAYS = "";
    await assert.rejects(tryFetchIpfsFile("cid", context, schema), /No IPFS gateway configured/);
  });

  it("throws when no gateway returns valid metadata", async () => {
    axios.defaults.adapter = async () => {
      throw new axios.AxiosError("504", "ERR_BAD_RESPONSE");
    };
    await assert.rejects(tryFetchIpfsFile("cid", context, schema), /any IPFS gateway/);
  });
});

describe("IPFS effects", () => {
  const adapter = axios.defaults.adapter;
  const cdn = process.env.ENVIO_KLEROS_CDN_LINK;
  const fallbacks = process.env.ENVIO_IPFS_FALLBACK_GATEWAYS;

  beforeEach(() => {
    process.env.ENVIO_KLEROS_CDN_LINK = "https://cdn.example/ipfs";
    process.env.ENVIO_IPFS_FALLBACK_GATEWAYS = "";
  });
  afterEach(() => {
    axios.defaults.adapter = adapter;
    env("ENVIO_KLEROS_CDN_LINK", cdn);
    env("ENVIO_IPFS_FALLBACK_GATEWAYS", fallbacks);
  });

  const effects = { fetchItemData, fetchEvidenceData, fetchRegistryMetadata };
  for (const [name, effect] of Object.entries(effects)) {
    // The effect's handler and output schema, as Envio uses them.
    const { handler, output } = effect as any;

    it(`${name} does not cache a failure`, async () => {
      axios.defaults.adapter = async () => {
        throw new axios.AxiosError("504", "ERR_BAD_RESPONSE");
      };
      const context = { cache: true, log };
      assert.equal(await handler({ input: { ipfsHash: "cid" }, context }), undefined);
      assert.equal(context.cache, false);
    });

    it(`${name} fetches again a null cached by earlier versions`, () => {
      // Envio drops a cached output that no longer matches the output schema
      // and calls the effect again.
      assert.throws(() => S.parseOrThrow(null, output));
    });
  }

  it("fetchItemData accepts object, array and null values", () => {
    // Registered items store image lists as objects, and some values are null.
    const { itemMetadataSchema } = require("../src/utils/ipfs/fetchItemData");
    const metadata = {
      columns: [{ label: "Name", description: "d", type: "text", isIdentifier: true }],
      values: { Name: "x", Images: { front: "/ipfs/Qm" }, Tags: ["a"], encryptedPayload: null },
    };
    assert.deepEqual((S.parseOrThrow(metadata, itemMetadataSchema) as any).values, {
      Name: "x",
      // Kept as {}: the indexer only turns them into "-".
      Images: {},
      Tags: {},
      encryptedPayload: null,
    });
  });

  it("fetchItemData accepts columns with odd or missing fields", () => {
    // One malformed column must not leave the whole item without search keys.
    const { itemMetadataSchema } = require("../src/utils/ipfs/fetchItemData");
    const metadata = {
      columns: [
        { label: "Name", type: "text", isIdentifier: "true" },
        { label: 7, description: null },
        {},
        null,
      ],
    };
    const parsed = S.parseOrThrow(metadata, itemMetadataSchema) as any;
    assert.equal(parsed.columns.length, 4);
    assert.equal(parsed.values, undefined);
    // Envio's schemas read null as undefined, which the mapping handles.
    const nullValues = S.parseOrThrow({ ...metadata, values: null }, itemMetadataSchema) as any;
    assert.equal(nullValues.values, undefined);
    assert.throws(() => S.parseOrThrow({ values: {} }, itemMetadataSchema));
  });

  it("fetchItemData caches a success", async () => {
    const metadata = {
      columns: [{ label: "Name", description: "d", type: "text", isIdentifier: true }],
      values: { Name: "YES" },
    };
    axios.defaults.adapter = async (config) => ({
      config,
      data: metadata,
      headers: {},
      status: 200,
      statusText: "OK",
    });
    const context = { cache: true, log };
    const result = await (fetchItemData as any).handler({ input: { ipfsHash: "cid" }, context });
    assert.equal(result.values.Name, "YES");
    assert.equal(context.cache, true);
  });
});

describe("fallbackGateways", () => {
  const configured = process.env.ENVIO_IPFS_FALLBACK_GATEWAYS;
  afterEach(() => env("ENVIO_IPFS_FALLBACK_GATEWAYS", configured));

  it("defaults to a gateway that still serves server requests", () => {
    delete process.env.ENVIO_IPFS_FALLBACK_GATEWAYS;
    assert.deepEqual(fallbackGateways(), ["https://gateway.pinata.cloud/ipfs"]);
  });

  it("reads a comma-separated list, and an empty value turns fallbacks off", () => {
    process.env.ENVIO_IPFS_FALLBACK_GATEWAYS = " https://a.example/ipfs/ ,https://b.example/ipfs";
    assert.deepEqual(fallbackGateways(), ["https://a.example/ipfs", "https://b.example/ipfs"]);
    process.env.ENVIO_IPFS_FALLBACK_GATEWAYS = "";
    assert.deepEqual(fallbackGateways(), []);
  });
});
