import assert from "node:assert/strict";
import axios from "axios";
import { TestHelpers, type LRegistry } from "generated";

const { MockDb, LightGeneralizedTCR } = TestHelpers;

const registry = "0x66260c69d03837016d88c9877e61e08ef74c59f2";
const itemID = "0x6c0a8c4d0d4e1f4c3d0c2b8ad1e5f6a7b8c9d0e1f2a3b4c5d6e7f8091a2b3c4d";
const CID = "QmPBGniRwzYN9T1U88svXfgzUXBFPXWokZoLc8ajaXBpLN";
const id = `${itemID}@${registry}`;

const list: LRegistry = {
  id: registry,
  chainId: 100,
  registrationMetaEvidence_id: `${registry}-1`,
  clearingMetaEvidence_id: `${registry}-2`,
  metaEvidenceCount: 2n,
  numberOfAbsent: 0n,
  numberOfRegistered: 0n,
  numberOfRegistrationRequested: 0n,
  numberOfClearingRequested: 0n,
  numberOfChallengedRegistrations: 0n,
  numberOfChallengedClearing: 0n,
  connectedTCR: undefined,
  title: undefined,
  description: undefined,
  itemName: undefined,
  itemNamePlural: undefined,
  isConnectedTCR: undefined,
  requireRemovalEvidence: undefined,
  isTCRofTcrs: undefined,
  parentTCRAddress: undefined,
  relTcrDisabled: undefined,
};

// The Balancer FeeDistributor V2 entry of Address Tags, which was registered
// without metadata, trimmed to its two identifiers.
const file = {
  columns: [
    { label: "Contract Address", description: "d", type: "rich address", isIdentifier: true },
    { label: "Public Name Tag", description: "d", type: "text", isIdentifier: true },
  ],
  values: {
    "Contract Address": "eip155:1:0xD3cf852898b21fc233251427c2DC93d3d604F3BB",
    "Public Name Tag": "FeeDistributor V2",
  },
};
const keywords = `${registry} | ${file.values["Contract Address"]} | FeeDistributor V2`;

const newItem = (mockDb: any, block: number, timestamp = 0) =>
  LightGeneralizedTCR.NewItem.processEvent({
    event: LightGeneralizedTCR.NewItem.createMockEvent({
      _itemID: itemID,
      _data: `/ipfs/${CID}`,
      _addedDirectly: true,
      mockEventData: { chainId: 100, srcAddress: registry, block: { number: block, timestamp } },
    } as any),
    mockDb,
  });

describe("NewItem", () => {
  const adapter = axios.defaults.adapter;
  const cdn = process.env.ENVIO_KLEROS_CDN_LINK;
  const fallbacks = process.env.ENVIO_IPFS_FALLBACK_GATEWAYS;
  let online = true;

  beforeEach(() => {
    process.env.ENVIO_KLEROS_CDN_LINK = "https://cdn.example/ipfs";
    process.env.ENVIO_IPFS_FALLBACK_GATEWAYS = "";
    axios.defaults.adapter = async (config) => {
      if (!online) throw new axios.AxiosError("504", "ERR_BAD_RESPONSE");
      return { config, data: file, headers: {}, status: 200, statusText: "OK" };
    };
  });
  afterEach(() => {
    axios.defaults.adapter = adapter;
    online = true;
    for (const [name, value] of [
      ["ENVIO_KLEROS_CDN_LINK", cdn],
      ["ENVIO_IPFS_FALLBACK_GATEWAYS", fallbacks],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  it("saves the properties and search keys when the file loads", async () => {
    const db = await newItem(MockDb.createMockDb().entities.LRegistry.set(list), 100);
    const item = db.entities.LItem.get(id)!;
    assert.equal(item.key1, "FeeDistributor V2");
    assert.equal(item.keywords, keywords);
    assert.equal(db.entities.ItemProp.getAll().length, 2);
    assert.equal(db.entities.MissingItemMetadata.get(id), undefined);
  });

  it("records the item for a retry when the file doesn't load", async () => {
    online = false;
    const db = await newItem(MockDb.createMockDb().entities.LRegistry.set(list), 100);
    const item = db.entities.LItem.get(id)!;
    assert.equal(item.key0, undefined);
    assert.equal(item.keywords, registry);
    assert.equal(db.entities.MissingItemMetadata.get(id)?.attempts, 1);
  });

  it("forgets the retry when the item is added again and its file loads", async () => {
    // Removed and added again directly: the contract emits NewItem again.
    online = false;
    let db = await newItem(MockDb.createMockDb().entities.LRegistry.set(list), 100);
    online = true;
    db = await newItem(db, 200);
    assert.equal(db.entities.MissingItemMetadata.get(id), undefined);
    assert.equal(db.entities.LItem.get(id)!.keywords, keywords);
  });

  it("sweeps other items when a live submission arrives", async () => {
    const other = `0x${"1".repeat(64)}@${registry}`;
    const waiting = (db: any) =>
      db.entities.MissingItemMetadata.set({
        id: other,
        item_id: other,
        sweepChainId: 100,
        attempts: 1,
        nextAttemptBlock: 0n,
      });
    // Any saved item will do: reuse one the handler wrote without its file.
    online = false;
    const seeded = await newItem(MockDb.createMockDb().entities.LRegistry.set(list), 1_000);
    const blank = seeded.entities.LItem.get(id)!;
    const db = waiting(
      MockDb.createMockDb()
        .entities.LRegistry.set(list)
        .entities.LItem.set({ ...blank, id: other, itemID: other.split("@")[0] })
    );
    online = true;

    // An event from a resync catching up doesn't sweep.
    const old = await newItem(db, 2_000);
    assert.equal(old.entities.LItem.get(other)!.key1, undefined);
    assert.equal(old.entities.LItem.get(id)!.key1, "FeeDistributor V2");

    const live = await newItem(db, 2_000, Math.floor(Date.now() / 1000));
    assert.equal(live.entities.LItem.get(other)!.key1, "FeeDistributor V2");
    assert.equal(live.entities.MissingItemMetadata.get(other), undefined);
    assert.equal(live.entities.LItem.get(id)!.key1, "FeeDistributor V2");
  });

  it("requests the new item's file without waiting for the sweep's", async () => {
    const other = `0x${"1".repeat(64)}@${registry}`;
    const otherCID = `Qm${"a".repeat(44)}`;
    online = false;
    const seeded = await newItem(MockDb.createMockDb().entities.LRegistry.set(list), 1_000);
    const blank = seeded.entities.LItem.get(id)!;
    const db = MockDb.createMockDb()
      .entities.LRegistry.set(list)
      .entities.LItem.set({
        ...blank,
        id: other,
        itemID: other.split("@")[0],
        data: `/ipfs/${otherCID}`,
      })
      .entities.MissingItemMetadata.set({
        id: other,
        item_id: other,
        sweepChainId: 100,
        attempts: 1,
        nextAttemptBlock: 0n,
      });

    // The sweep's file answers only once the new item's has been requested.
    let requested = () => {};
    const newItemRequested = new Promise<void>((resolve) => (requested = resolve));
    axios.defaults.adapter = async (config) => {
      if (config.url!.endsWith(otherCID)) {
        await Promise.race([
          newItemRequested,
          new Promise((_, reject) => setTimeout(() => reject(new Error("blocked")), 1_000)),
        ]);
      } else requested();
      return { config, data: file, headers: {}, status: 200, statusText: "OK" };
    };

    const live = await newItem(db, 2_000, Math.floor(Date.now() / 1000));
    assert.equal(live.entities.LItem.get(id)!.key1, "FeeDistributor V2");
    assert.equal(live.entities.LItem.get(other)!.key1, "FeeDistributor V2");
  });
});
