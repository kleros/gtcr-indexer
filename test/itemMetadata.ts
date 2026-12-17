import assert from "node:assert/strict";
import axios from "axios";
import type { ItemProp, LItem } from "generated";
import {
  refetchMissingItemMetadata,
  withItemMetadata,
} from "../src/mappings/helpers/itemMetadata";
import { fallbackGateways } from "../src/utils/ipfs";
import type { ItemMetadata } from "../src/utils/ipfs/fetchItemData";
import { refetchItemData } from "../src/utils/ipfs/refetchItemData";

const registry = "0x66260c69d03837016d88c9877e61e08ef74c59f2";

// The Address Tags entry that was registered without metadata (Balancer v2 —
// FeeDistributor V2), trimmed to two identifiers and one plain column.
const metadata: ItemMetadata = {
  columns: [
    { label: "Contract Address", description: "d", type: "rich address", isIdentifier: true },
    { label: "Public Name Tag", description: "d", type: "text", isIdentifier: true },
    { label: "Public Note", description: "d", type: "text", isIdentifier: undefined },
  ],
  values: {
    "Contract Address": "eip155:1:0xD3cf852898b21fc233251427c2DC93d3d604F3BB",
    "Public Name Tag": "FeeDistributor V2",
    "Public Note": "The official FeeDistributor V2 contract.",
  },
};

const blankItem = (): LItem => ({
  id: `0x27c5@${registry}`,
  chainId: 100,
  itemID: "0x27c5",
  data: "/ipfs/QmPBGniRwzYN9T1U88svXfgzUXBFPXWokZoLc8ajaXBpLN",
  numberOfRequests: 1n,
  registry_id: registry,
  registryAddress: registry,
  disputed: false,
  status: "Registered",
  latestRequester: "0x0",
  latestChallenger: "0x0",
  latestRequestSubmissionTime: 0n,
  latestRequestResolutionTime: 0n,
  key0: undefined,
  key1: undefined,
  key2: undefined,
  key3: undefined,
  key4: undefined,
  keywords: registry,
});

function fakeContext(
  options: {
    existingProps?: ItemProp[];
    fetched?: ItemMetadata | undefined | Error;
  } = {}
) {
  const existingProps = options.existingProps ?? [];
  // An explicit `fetched: undefined` is a failed fetch, not the default.
  const fetched = "fetched" in options ? options.fetched : metadata;
  const saved: ItemProp[] = [];
  const fetches: unknown[] = [];
  const context = {
    ItemProp: {
      set: (prop: ItemProp) => void saved.push(prop),
      getWhere: { item_id: { eq: async () => existingProps } },
    },
    effect: async (_effect: unknown, input: unknown) => {
      fetches.push(input);
      if (fetched instanceof Error) throw fetched;
      return fetched;
    },
    log: { debug() {}, info() {}, warn() {}, error() {} },
  };
  return { context: context as any, saved, fetches };
}

describe("item metadata", () => {
  it("builds properties and search keys the way NewItem always has", () => {
    const { context, saved } = fakeContext();
    const item = withItemMetadata(blankItem(), metadata, context);

    assert.equal(item.key0, "eip155:1:0xD3cf852898b21fc233251427c2DC93d3d604F3BB");
    assert.equal(item.key1, "FeeDistributor V2");
    assert.equal(item.key2, undefined);
    assert.equal(
      item.keywords,
      `${registry} | eip155:1:0xD3cf852898b21fc233251427c2DC93d3d604F3BB | FeeDistributor V2`
    );
    assert.deepEqual(
      saved.map((prop) => [prop.id, prop.value, prop.isIdentifier]),
      [
        [`${item.id}@Contract Address`, "eip155:1:0xD3cf852898b21fc233251427c2DC93d3d604F3BB", true],
        [`${item.id}@Public Name Tag`, "FeeDistributor V2", true],
        [`${item.id}@Public Note`, "The official FeeDistributor V2 contract.", false],
      ]
    );
  });

  it("fetches the metadata again for an item that has none", async () => {
    const { context, saved, fetches } = fakeContext();
    const item = await refetchMissingItemMetadata(blankItem(), context);

    assert.deepEqual(fetches, [{ ipfsHash: "QmPBGniRwzYN9T1U88svXfgzUXBFPXWokZoLc8ajaXBpLN" }]);
    assert.equal(item.key1, "FeeDistributor V2");
    assert.equal(saved.length, 3);
    // Lifecycle fields set by the caller are kept.
    assert.equal(item.status, "Registered");
  });

  it("leaves items that already have search keys alone, without a lookup", async () => {
    const { context, fetches } = fakeContext();
    const indexed = { ...blankItem(), key0: "x", keywords: `${registry} | x` };
    assert.equal(await refetchMissingItemMetadata(indexed, context), indexed);
    assert.equal(fetches.length, 0);
  });

  it("leaves items of lists without identifiers alone when they have properties", async () => {
    const prop = { id: "p" } as ItemProp;
    const { context, fetches } = fakeContext({ existingProps: [prop] });
    const item = blankItem();
    assert.equal(await refetchMissingItemMetadata(item, context), item);
    assert.equal(fetches.length, 0);
  });

  for (const [name, fetched] of [
    ["fails again", undefined],
    ["throws", new Error("gateway down")],
  ] as const) {
    it(`returns the item unchanged when the fetch ${name}`, async () => {
      const { context, saved } = fakeContext({ fetched });
      const item = blankItem();
      assert.equal(await refetchMissingItemMetadata(item, context), item);
      assert.equal(saved.length, 0);
    });
  }
});

describe("refetchItemData", () => {
  const adapter = axios.defaults.adapter;
  const cdn = process.env.ENVIO_KLEROS_CDN_LINK;
  const fallbacks = process.env.ENVIO_IPFS_FALLBACK_GATEWAYS;
  // The effect's handler, as Envio calls it.
  const run = (refetchItemData as any).handler as (args: {
    input: { ipfsHash: string };
    context: { cache: boolean; log: object };
  }) => Promise<ItemMetadata | undefined>;
  const log = { debug() {}, info() {}, warn() {}, error() {} };

  beforeEach(() => {
    process.env.ENVIO_KLEROS_CDN_LINK = "https://cdn.example/ipfs";
    process.env.ENVIO_IPFS_FALLBACK_GATEWAYS = "https://fallback.example/ipfs";
  });
  afterEach(() => {
    axios.defaults.adapter = adapter;
    const restore = (name: string, value: string | undefined) => {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    };
    restore("ENVIO_KLEROS_CDN_LINK", cdn);
    restore("ENVIO_IPFS_FALLBACK_GATEWAYS", fallbacks);
  });

  it("caches a success, falling back when the CDN fails", async () => {
    const urls: string[] = [];
    axios.defaults.adapter = async (config) => {
      urls.push(config.url!);
      if (config.url!.startsWith("https://cdn.example")) {
        throw new axios.AxiosError("504", "ERR_BAD_RESPONSE");
      }
      return { config, data: metadata, headers: {}, status: 200, statusText: "OK" };
    };
    const context = { cache: true, log };
    assert.deepEqual(await run({ input: { ipfsHash: "cid" }, context }), metadata);
    assert.deepEqual(urls, ["https://cdn.example/ipfs/cid", "https://fallback.example/ipfs/cid"]);
    assert.equal(context.cache, true);
  });

  it("does not cache a failure, so the next attempt fetches again", async () => {
    axios.defaults.adapter = async () => {
      throw new axios.AxiosError("504", "ERR_BAD_RESPONSE");
    };
    const context = { cache: true, log };
    assert.equal(await run({ input: { ipfsHash: "cid" }, context }), undefined);
    assert.equal(context.cache, false);
  });
});

describe("fallbackGateways", () => {
  const configured = process.env.ENVIO_IPFS_FALLBACK_GATEWAYS;
  afterEach(() => {
    if (configured === undefined) delete process.env.ENVIO_IPFS_FALLBACK_GATEWAYS;
    else process.env.ENVIO_IPFS_FALLBACK_GATEWAYS = configured;
  });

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
