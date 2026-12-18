import assert from "node:assert/strict";
import axios from "axios";
import { TestHelpers, type LItem, type LRegistry, type LRequest } from "generated";
import { getClient } from "../src/utils/client";

const { MockDb, LightGeneralizedTCR } = TestHelpers;

// Runs the real ItemStatusChange handler on Envio's MockDb. Contract reads
// and IPFS are faked; everything else is the handler as deployed.

const registry = "0x66260c69d03837016d88c9877e61e08ef74c59f2";
const CID = "QmPBGniRwzYN9T1U88svXfgzUXBFPXWokZoLc8ajaXBpLN";
const itemID = (n: number) => `0x${n.toString(16).padStart(64, "0")}`;
const idOf = (n: number) => `${itemID(n)}@${registry}`;

const list: LRegistry = {
  id: registry,
  chainId: 100,
  registrationMetaEvidence_id: `${registry}-1`,
  clearingMetaEvidence_id: `${registry}-2`,
  metaEvidenceCount: 2n,
  numberOfAbsent: 0n,
  numberOfRegistered: 0n,
  numberOfRegistrationRequested: 2n,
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

const blankItem = (n: number): LItem => ({
  id: idOf(n),
  chainId: 100,
  itemID: itemID(n),
  data: `/ipfs/${CID}`,
  numberOfRequests: 1n,
  registry_id: registry,
  registryAddress: registry,
  disputed: false,
  status: "RegistrationRequested",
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

const request = (n: number): LRequest => ({
  id: `${idOf(n)}-0`,
  chainId: 100,
  disputed: false,
  disputeID: 0n,
  submissionTime: 0n,
  resolved: false,
  requester: "0x0",
  challenger: "0x0",
  arbitrator: "0x0",
  arbitratorExtraData: "0x",
  deposit: 0n,
  disputeOutcome: "None",
  evidenceGroup_id: "0",
  numberOfRounds: 1n,
  requestType: "RegistrationRequested",
  metaEvidence_id: `${registry}-1`,
  item_id: idOf(n),
  registry_id: registry,
  registryAddress: registry,
  resolutionTime: 0n,
  finalRuling: undefined,
  creationTx: "0x0",
  resolutionTx: undefined,
  txHashChallenge: undefined,
  challengeTime: undefined,
});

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

/** Item 1 is the event's item; item 2 only waits for a sweep. */
function seed(entries: number[]) {
  let db = MockDb.createMockDb().entities.LRegistry.set(list);
  for (const n of [1, 2]) {
    db = db.entities.LItem.set(blankItem(n));
    db = db.entities.LRequest.set(request(n));
  }
  for (const n of entries) {
    db = db.entities.MissingItemMetadata.set({
      id: idOf(n),
      item_id: idOf(n),
      sweepChainId: 100,
      attempts: 1,
      nextAttemptBlock: 0n,
    });
  }
  return db;
}

const statusChange = (mockDb: any, { direct = false, timestamp = Date.now() / 1000 } = {}) =>
  LightGeneralizedTCR.ItemStatusChange.processEvent({
    event: LightGeneralizedTCR.ItemStatusChange.createMockEvent({
      _itemID: itemID(1),
      _updatedDirectly: direct,
      mockEventData: {
        chainId: 100,
        srcAddress: registry,
        block: { number: 1_000, timestamp: Math.floor(timestamp) },
      },
    } as any),
    mockDb,
  });

describe("ItemStatusChange", () => {
  const client = getClient(100) as any;
  const readContract = client.readContract;
  const adapter = axios.defaults.adapter;
  const cdn = process.env.ENVIO_KLEROS_CDN_LINK;
  const fallbacks = process.env.ENVIO_IPFS_FALLBACK_GATEWAYS;

  beforeEach(() => {
    process.env.ENVIO_KLEROS_CDN_LINK = "https://cdn.example/ipfs";
    process.env.ENVIO_IPFS_FALLBACK_GATEWAYS = "";
    axios.defaults.adapter = async (config) => ({
      config,
      data: file,
      headers: {},
      status: 200,
      statusText: "OK",
    });
    // The item is now Registered, after one request that ended with no ruling.
    client.readContract = async ({ functionName }: { functionName: string }) => {
      if (functionName === "getItemInfo") return [1, 1n, 0n];
      if (functionName === "getRequestInfo")
        return [false, 0n, 0n, true, ["0x0", "0x0", "0x0"], 1n, 0, "0x0", "0x", 0n];
      throw new Error(`Unexpected contract read ${functionName}`);
    };
  });
  afterEach(() => {
    client.readContract = readContract;
    axios.defaults.adapter = adapter;
    for (const [name, value] of [
      ["ENVIO_KLEROS_CDN_LINK", cdn],
      ["ENVIO_IPFS_FALLBACK_GATEWAYS", fallbacks],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  it("fills in the item when its request resolves", async () => {
    // An old event: no sweep, so only the resolution's own retry runs.
    const db = await statusChange(seed([1]), { timestamp: 0 });
    const item = db.entities.LItem.get(idOf(1))!;
    assert.equal(item.status, "Registered");
    assert.equal(item.key1, "FeeDistributor V2");
    assert.equal(db.entities.MissingItemMetadata.get(idOf(1)), undefined);
    assert.equal(db.entities.LRequest.get(`${idOf(1)}-0`)!.resolved, true);
  });

  it("fills in the item when it is updated directly", async () => {
    const db = await statusChange(seed([1]), { direct: true, timestamp: 0 });
    const item = db.entities.LItem.get(idOf(1))!;
    assert.equal(item.status, "Registered");
    assert.equal(item.key1, "FeeDistributor V2");
    assert.equal(db.entities.MissingItemMetadata.get(idOf(1)), undefined);
  });

  it("adds an item with no requests directly and fills it in, without reading the contract", async () => {
    client.readContract = async ({ functionName }: { functionName: string }) => {
      throw new Error(`Unexpected contract read ${functionName}`);
    };
    const db = seed([1]).entities.LItem.set({
      ...blankItem(1),
      numberOfRequests: 0n,
      status: "Absent",
    });

    const indexed = await statusChange(db, { direct: true, timestamp: 0 });

    const item = indexed.entities.LItem.get(idOf(1))!;
    assert.equal(item.status, "Registered");
    assert.equal(item.key1, "FeeDistributor V2");
    assert.equal(indexed.entities.MissingItemMetadata.get(idOf(1)), undefined);
  });

  it("sweeps other items on a live event", async () => {
    const db = await statusChange(seed([2]));
    assert.equal(db.entities.LItem.get(idOf(2))!.key1, "FeeDistributor V2");
    assert.equal(db.entities.MissingItemMetadata.get(idOf(2)), undefined);
  });

  it("keeps the item on the list when the retry fails", async () => {
    axios.defaults.adapter = async () => {
      throw new axios.AxiosError("504", "ERR_BAD_RESPONSE");
    };
    const db = await statusChange(seed([1]), { timestamp: 0 });
    const item = db.entities.LItem.get(idOf(1))!;
    assert.equal(item.status, "Registered");
    assert.equal(item.key0, undefined);
    assert.equal(db.entities.MissingItemMetadata.get(idOf(1))?.attempts, 1);
  });
});
