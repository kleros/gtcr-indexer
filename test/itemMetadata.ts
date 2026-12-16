import assert from "node:assert/strict";
import type { ItemProp, LItem, loaderContext } from "generated";
import {
  retryMissingItemMetadata,
  withItemMetadata,
} from "../src/mappings/helpers/itemMetadata";
import { fetchItemData } from "../src/utils/ipfs/fetchItemData";

const registered: LItem = {
  id: "item@registry",
  itemID: "item",
  data: "/ipfs/cid/item.json",
  chainId: 100,
  registry_id: "registry",
  registryAddress: "registry",
  keywords: "registry",
  key0: undefined,
  key1: undefined,
  key2: undefined,
  key3: undefined,
  key4: undefined,
  status: "Registered",
  disputed: false,
  numberOfRequests: 2n,
  latestRequester: "requester",
  latestChallenger: "challenger",
  latestRequestSubmissionTime: 1n,
  latestRequestResolutionTime: 2n,
};

const metadata = {
  columns: [
    {
      label: "Symbol",
      description: "Ticker",
      type: "text",
      isIdentifier: true,
    },
    {
      label: "Decimals",
      description: "Precision",
      type: "number",
      isIdentifier: false,
    },
  ],
  values: { Symbol: "USD1", Decimals: 6 },
};

describe("item metadata at registration", () => {
  const props = new Map<string, ItemProp>();
  let calls: unknown[];
  const context = {
    ItemProp: {
      getWhere: { item_id: { eq: async () => [...props.values()] } },
      set: (prop: ItemProp) => props.set(prop.id, prop),
    },
    effect: async (effect: unknown, input: unknown) => {
      calls.push([effect, input]);
      return metadata;
    },
    log: { warn() {} },
  } as unknown as loaderContext;

  beforeEach(() => {
    calls = [];
    props.clear();
  });

  it("restores the original search fields without changing request state", async () => {
    const result = await retryMissingItemMetadata(registered, context);
    assert.deepEqual(calls, [[fetchItemData, { ipfsHash: "cid/item.json" }]]);
    assert.deepEqual(result, {
      ...registered,
      key0: "USD1",
      keywords: "registry | USD1",
    });
    assert.equal(props.get("item@registry@Decimals")?.value, "6");
    assert.equal(props.size, 2);
    assert.deepEqual(result, withItemMetadata(registered, metadata, context));
    assert.equal(await retryMissingItemMetadata(result, context), result);
    assert.equal(calls.length, 1);
  });

  it("leaves items with non-identifier properties alone", async () => {
    const item = withItemMetadata(
      registered,
      { ...metadata, columns: [metadata.columns[1]] },
      context
    );
    assert.equal(await retryMissingItemMetadata(item, context), item);
    assert.equal(calls.length, 0);
  });

  it("preserves registration if metadata is still unavailable", async () => {
    for (const effect of [
      async () => undefined,
      async () => {
        throw new Error("timeout");
      },
    ]) {
      const failed = { ...context, effect } as loaderContext;
      assert.equal(
        await retryMissingItemMetadata(registered, failed),
        registered
      );
      assert.equal(props.size, 0);
    }
  });
});
