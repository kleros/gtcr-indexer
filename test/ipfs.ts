import assert from "node:assert/strict";
import axios from "axios";
import { EffectContext, S } from "envio";
import { tryFetchIpfsFile } from "../src/utils/ipfs";

describe("IPFS gateways", () => {
  const adapter = axios.defaults.adapter;
  const cdn = process.env.ENVIO_KLEROS_CDN_LINK;
  const schema = S.schema({ title: S.optional(S.string) });
  const context: EffectContext = {
    log: { warn() {}, error() {}, info() {}, debug() {} },
    cache: true,
    effect: async () => assert.fail("Unexpected nested effect"),
  };

  afterEach(() => {
    axios.defaults.adapter = adapter;
    if (cdn === undefined) delete process.env.ENVIO_KLEROS_CDN_LINK;
    else process.env.ENVIO_KLEROS_CDN_LINK = cdn;
  });

  const errors = { HTML: "<html/>", JSON: { error: "bad gateway" } };
  for (const [kind, invalid] of Object.entries(errors)) {
    it(`falls back with a fresh deadline on HTTP 200 ${kind} errors`, async () => {
      process.env.ENVIO_KLEROS_CDN_LINK = "https://cdn.example/ipfs";
      const signals: unknown[] = [];
      axios.defaults.adapter = async (config) => {
        signals.push(config.signal);
        const data = config.url === "https://ipfs.io/ipfs/cid" ? { title: "OK" } : invalid;
        return { config, data, headers: {}, status: 200, statusText: "OK" };
      };
      const result = await tryFetchIpfsFile("cid", context, schema);
      assert.deepEqual(result, { title: "OK" });
      assert.equal(signals.length, 2);
      assert.ok(signals.every((signal) => signal instanceof AbortSignal));
      assert.notEqual(signals[0], signals[1]);
    });
  }
});
