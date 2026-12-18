import assert from "node:assert/strict";
import type { ItemProp, LItem, MissingItemMetadata } from "generated";
import {
  isIpfsPath,
  MAX_FETCHES_PER_SWEEP,
  MAX_SWEEP_ATTEMPTS,
  nextAttemptBlock,
  recordMissingItemMetadata,
  refetchMissingItemMetadata,
  sweepMissingItemMetadata,
  withItemMetadata,
} from "../src/mappings/helpers/itemMetadata";
import { extractPath } from "../src/utils";
import type { ItemMetadata } from "../src/utils/ipfs/fetchItemData";

const registry = "0x66260c69d03837016d88c9877e61e08ef74c59f2";
const CID = "QmPBGniRwzYN9T1U88svXfgzUXBFPXWokZoLc8ajaXBpLN";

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

const blankItem = (n = 0, data = `/ipfs/${CID}`): LItem => ({
  id: `0x${n.toString(16).padStart(4, "0")}@${registry}`,
  chainId: 100,
  itemID: `0x${n}`,
  data,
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

const entryFor = (item: LItem, attempts = 1, next = 0n): MissingItemMetadata => ({
  id: item.id,
  item_id: item.id,
  sweepChainId: item.chainId,
  attempts,
  nextAttemptBlock: next,
});

function table<T extends { id: string }>(rows: T[] = []) {
  const map = new Map(rows.map((row) => [row.id, row]));
  return {
    map,
    get: async (id: string) => map.get(id),
    set: (row: T) => void map.set(row.id, row),
    deleteUnsafe: (id: string) => void map.delete(id),
  };
}

function fakeContext(
  options: {
    items?: LItem[];
    missing?: MissingItemMetadata[];
    lastSweepBlock?: number;
    fetched?: ItemMetadata | undefined | Error;
  } = {}
) {
  // An explicit `fetched: undefined` is a failed fetch, not the default.
  const fetched = "fetched" in options ? options.fetched : metadata;
  const ItemProp = table<ItemProp>();
  const LItem = table<LItem>(options.items);
  const missing = table<MissingItemMetadata>(options.missing);
  const sweeps = table<{ id: string; lastSweepBlock: number }>(
    options.lastSweepBlock === undefined
      ? []
      : [{ id: "100", lastSweepBlock: options.lastSweepBlock }]
  );
  const fetches: unknown[] = [];
  const context = {
    ItemProp,
    LItem,
    MissingItemMetadata: {
      ...missing,
      getWhere: {
        sweepChainId: {
          eq: async (chainId: number) =>
            [...missing.map.values()].filter((entry) => entry.sweepChainId === chainId),
        },
      },
    },
    MissingItemMetadataSweep: sweeps,
    effect: async (_effect: unknown, input: unknown) => {
      fetches.push(input);
      if (fetched instanceof Error) throw fetched;
      return fetched;
    },
    log: { debug() {}, info() {}, warn() {}, error() {} },
  };
  return {
    context: context as any,
    props: ItemProp.map,
    items: LItem.map,
    missing: missing.map,
    sweeps: sweeps.map,
    fetches,
  };
}

describe("withItemMetadata", () => {
  it("builds properties and search keys the way NewItem always has", () => {
    const { context, props } = fakeContext();
    const item = withItemMetadata(blankItem(), metadata, context);

    assert.equal(item.key0, "eip155:1:0xD3cf852898b21fc233251427c2DC93d3d604F3BB");
    assert.equal(item.key1, "FeeDistributor V2");
    assert.equal(item.key2, undefined);
    assert.equal(
      item.keywords,
      `${registry} | eip155:1:0xD3cf852898b21fc233251427c2DC93d3d604F3BB | FeeDistributor V2`
    );
    assert.deepEqual(
      [...props.values()].map((prop) => [prop.id, prop.value, prop.isIdentifier]),
      [
        [`${item.id}@Contract Address`, "eip155:1:0xD3cf852898b21fc233251427c2DC93d3d604F3BB", true],
        [`${item.id}@Public Name Tag`, "FeeDistributor V2", true],
        [`${item.id}@Public Note`, "The official FeeDistributor V2 contract.", false],
      ]
    );
  });
});

describe("withItemMetadata, applied again", () => {
  it("doesn't repeat the search values", () => {
    const { context } = fakeContext();
    const once = withItemMetadata(blankItem(), metadata, context);
    const twice = withItemMetadata(once, metadata, context);
    assert.equal(twice.keywords, once.keywords);
  });

  it("saves odd labels and missing values as -, as NewItem always has", () => {
    const { context, props } = fakeContext();
    const odd = {
      columns: [{ label: 7, isIdentifier: true }, {}, null, { label: {} }, { label: {} }],
      values: null,
    } as unknown as ItemMetadata;
    const item = withItemMetadata(blankItem(), odd, context);
    assert.deepEqual(
      [...props.values()].map((prop) => [prop.id, prop.label, prop.value]),
      [
        [`${item.id}@7`, "7", "-"],
        [`${item.id}@missing-label1`, "-", "-"],
        [`${item.id}@missing-label2`, "-", "-"],
        // Object labels don't collide as "[object Object]".
        [`${item.id}@missing-label3`, "-", "-"],
        [`${item.id}@missing-label4`, "-", "-"],
      ]
    );
    assert.equal(item.key0, "-");
    assert.equal(item.keywords, `${registry} | -`);
  });
});

describe("IPFS paths", () => {
  it("strips the ipfs:// prefix, like the other prefixes", () => {
    assert.equal(extractPath(`ipfs://${CID}/item.json`), `${CID}/item.json`);
    assert.equal(extractPath(`/ipfs/${CID}`), CID);
  });

  it("tells IPFS files from inline test data", () => {
    assert.ok(isIpfsPath(CID));
    assert.ok(isIpfsPath(`${CID}/item.json`));
    // One CIDv1 in base32, base36 and base58btc.
    assert.ok(isIpfsPath("bafybeiamoswixpx2qbaby2aw2tos5qxhyat2bcopm6fryywiuxsakbpxb4"));
    assert.ok(isIpfsPath("k2jmtxroabged4zanb5q626tp2nlnfrrmoepq53vll554zpqpn3kcbv3"));
    assert.ok(isIpfsPath("zdj7WWGXA9VoU1y2AKPrsqYQ3XZ6jNh74vwctCsGvyQPxkiWJ"));
    assert.ok(!isIpfsPath('{"repo":"x","commit":"main"}'));
    assert.ok(!isIpfsPath("dev-fe37899c2cbc2868/item.json"));
  });
});

describe("recordMissingItemMetadata", () => {
  it("records an item on IPFS for a retry about ten minutes later", async () => {
    const { context, missing } = fakeContext();
    const item = blankItem();
    await recordMissingItemMetadata(item, 1000, context);
    assert.deepEqual(missing.get(item.id), entryFor(item, 1, 1120n));
  });

  it("keeps the retries an item already has", async () => {
    // A re-emitted NewItem (removed, then added again directly) fails again.
    const item = blankItem();
    const given = { ...entryFor(item, MAX_SWEEP_ATTEMPTS, 500n), sweepChainId: 0 };
    const { context, missing } = fakeContext({ missing: [given] });
    await recordMissingItemMetadata(item, 1000, context);
    assert.deepEqual(missing.get(item.id), given);
  });

  it("skips inline test data, which will never be on IPFS", async () => {
    const { context, missing } = fakeContext();
    await recordMissingItemMetadata(blankItem(0, '{"repo":"x"}'), 1000, context);
    assert.equal(missing.size, 0);
  });
});

describe("nextAttemptBlock", () => {
  it("doubles the delay after each failure, up to about a day", () => {
    assert.equal(nextAttemptBlock(100, 0, 1), 120n);
    assert.equal(nextAttemptBlock(100, 0, 2), 240n);
    assert.equal(nextAttemptBlock(100, 0, 5), 1920n);
    assert.equal(nextAttemptBlock(100, 0, 30), 17280n);
    assert.equal(nextAttemptBlock(1, 0, 1), 50n);
  });
});

describe("refetchMissingItemMetadata", () => {
  it("fills in the item and forgets the entry when the fetch succeeds", async () => {
    const item = blankItem();
    const { context, missing, props, fetches } = fakeContext({ missing: [entryFor(item)] });
    const updated = await refetchMissingItemMetadata(item, 5000, context);

    assert.deepEqual(fetches, [{ ipfsHash: CID }]);
    assert.equal(updated.key1, "FeeDistributor V2");
    assert.equal(updated.status, "Registered", "keeps the caller's lifecycle fields");
    assert.equal(props.size, 3);
    assert.equal(missing.size, 0);
  });

  it("doesn't fetch items that are not missing their metadata", async () => {
    const { context, fetches } = fakeContext();
    const item = blankItem();
    assert.equal(await refetchMissingItemMetadata(item, 5000, context), item);
    assert.equal(fetches.length, 0);
  });

  for (const [name, fetched] of [
    ["fails again", undefined],
    ["throws", new Error("gateway down")],
  ] as const) {
    it(`leaves the schedule alone when a resolution's fetch ${name}`, async () => {
      // Within a batch, a second call returns the first call's failure
      // without fetching: it must not count as an attempt.
      const item = blankItem();
      const entry = entryFor(item, 3, 7000n);
      const { context, missing } = fakeContext({ missing: [entry], fetched });
      assert.equal(await refetchMissingItemMetadata(item, 5000, context), item);
      assert.deepEqual(missing.get(item.id), entry);
    });
  }

  it("backs off when a sweep's fetch fails again", async () => {
    const item = blankItem();
    const { context, missing, props } = fakeContext({
      missing: [entryFor(item, 3)],
      fetched: undefined,
    });
    const updated = await refetchMissingItemMetadata(item, 5000, context, {
      scheduleNextAttempt: true,
    });
    assert.equal(updated, item);
    assert.deepEqual(missing.get(item.id), entryFor(item, 4, 5000n + 120n * 8n));
    assert.equal(props.size, 0);
  });

  it("doesn't count an Envio error from the effect as an attempt", async () => {
    // fetchItemData handles IPFS errors itself; a throw comes from Envio.
    const item = blankItem();
    const entry = entryFor(item, 3, 7000n);
    const { context, missing } = fakeContext({ missing: [entry], fetched: new Error("internal") });
    const updated = await refetchMissingItemMetadata(item, 5000, context, {
      scheduleNextAttempt: true,
    });
    assert.equal(updated, item);
    assert.deepEqual(missing.get(item.id), entry);
  });
});

describe("sweepMissingItemMetadata", () => {
  const now = 1_800_000_000;

  it("fetches the due items, oldest first, and saves the ones it recovers", async () => {
    const items = Array.from({ length: MAX_FETCHES_PER_SWEEP + 3 }, (_, n) => blankItem(n));
    const missing = items.map((item, n) => entryFor(item, 1, BigInt(9000 - n)));
    const notDue = blankItem(99);
    missing.push(entryFor(notDue, 1, 20_000n));
    // Due, but on another chain.
    const mainnet = { ...blankItem(98), chainId: 1 };
    missing.push({ ...entryFor(mainnet), nextAttemptBlock: 0n });
    const { context, fetches, items: saved, sweeps } = fakeContext({
      items: [...items, notDue, mainnet],
      missing,
    });

    await sweepMissingItemMetadata(100, 10_000, now - 5, context, now);

    assert.equal(fetches.length, MAX_FETCHES_PER_SWEEP);
    // The three with the latest nextAttemptBlock wait for the next sweep.
    assert.equal(saved.get(items[0].id)!.key0, items[0].key0);
    assert.equal(saved.get(items[12].id)!.key1, "FeeDistributor V2");
    assert.equal(saved.get(notDue.id)!.key0, undefined);
    assert.equal(saved.get(mainnet.id)!.key0, undefined);
    assert.deepEqual(sweeps.get("100"), { id: "100", lastSweepBlock: 10_000 });
  });

  it("runs at most once every interval", async () => {
    const item = blankItem();
    const { context, fetches } = fakeContext({
      items: [item],
      missing: [entryFor(item)],
      lastSweepBlock: 9_950,
    });
    await sweepMissingItemMetadata(100, 10_000, now, context, now);
    assert.equal(fetches.length, 0);
    await sweepMissingItemMetadata(100, 10_070, now, context, now);
    assert.equal(fetches.length, 1);
  });

  it("doesn't run while a resync is catching up", async () => {
    const item = blankItem();
    const { context, fetches, sweeps } = fakeContext({ items: [item], missing: [entryFor(item)] });
    await sweepMissingItemMetadata(100, 10_000, now - 2 * 60 * 60, context, now);
    assert.equal(fetches.length, 0);
    assert.equal(sweeps.size, 0);
  });

  it("stops sweeping an item after MAX_SWEEP_ATTEMPTS failures", async () => {
    const item = blankItem();
    const { context, missing, fetches } = fakeContext({
      items: [item],
      missing: [entryFor(item, MAX_SWEEP_ATTEMPTS - 1, 0n)],
      fetched: undefined,
    });
    await sweepMissingItemMetadata(100, 10_000, now, context, now);
    // The last attempt fails: the entry leaves the sweep's query.
    assert.equal(fetches.length, 1);
    assert.equal(missing.get(item.id)?.attempts, MAX_SWEEP_ATTEMPTS);
    assert.equal(missing.get(item.id)?.sweepChainId, 0);
    await sweepMissingItemMetadata(100, 1_000_000, now, context, now);
    assert.equal(fetches.length, 1);
  });

  it("still retries an item past the cap when it resolves", async () => {
    const item = blankItem();
    const { context, missing } = fakeContext({
      items: [item],
      missing: [{ ...entryFor(item, MAX_SWEEP_ATTEMPTS), sweepChainId: 0 }],
    });
    const updated = await refetchMissingItemMetadata(item, 10_000, context);
    assert.equal(updated.key1, "FeeDistributor V2");
    assert.equal(missing.size, 0);
  });

  it("lets storage errors through, but not failed fetches", async () => {
    // Storage errors must stop the batch; a failed fetch is just one attempt.
    const item = blankItem();
    const failing = fakeContext({ items: [item], missing: [entryFor(item)], fetched: undefined });
    await sweepMissingItemMetadata(100, 10_000, now, failing.context, now);
    assert.equal(failing.missing.get(item.id)?.attempts, 2);

    const { context } = fakeContext({ items: [item], missing: [entryFor(item)] });
    context.MissingItemMetadata.getWhere.sweepChainId.eq = async () => {
      throw new Error("storage down");
    };
    await assert.rejects(
      sweepMissingItemMetadata(100, 10_000, now, context, now),
      /storage down/
    );
  });

  it("forgets entries whose item no longer exists", async () => {
    const { context, missing, fetches } = fakeContext({
      missing: [entryFor(blankItem())],
    });
    await sweepMissingItemMetadata(100, 10_000, now, context, now);
    assert.equal(missing.size, 0);
    assert.equal(fetches.length, 0);
  });
});
