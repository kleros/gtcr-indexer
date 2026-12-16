import { chain, resetChain } from "./helpers/chain";
import { expect } from "chai";
import { TestHelpers } from "generated";
import { parseAbi } from "viem";
import { getClient } from "../src/utils/client";
import { readContractOr } from "../src/utils/contract/readContractOr";
import { restoreWaits, speedUpRetryWaits } from "./helpers/waits";

const { MockDb, LightGTCRFactory, LightGeneralizedTCR, Addresses } =
  TestHelpers;

const list = Addresses.mockAddresses[0];
const registryID = list.toLowerCase();
const itemID = "0x" + "ab".repeat(32);

type Db = ReturnType<typeof MockDb.createMockDb>;
type Events = Parameters<Db["processEvents"]>[0];

const REGISTERED = 1;
const REGISTRATION_REQUESTED = 2;

describe("Contract reads", () => {
  let block = 30_000_000;
  let status: number;
  let db: Db;

  const at = (logIndex: number, srcAddress = list) => ({
    chainId: 100,
    srcAddress,
    logIndex,
    block: { number: block, timestamp: block },
  });

  const submit = (id = itemID, logIndex = 1): Events => [
    LightGeneralizedTCR.NewItem.createMockEvent({
      _itemID: id,
      _data: "/ipfs/item.json",
      mockEventData: at(logIndex),
    }),
    LightGeneralizedTCR.RequestSubmitted.createMockEvent({
      _itemID: id,
      _evidenceGroupID: 1n,
      mockEventData: at(logIndex + 1),
    }),
  ];

  const resolve = (): Events => [
    LightGeneralizedTCR.ItemStatusChange.createMockEvent({
      _itemID: itemID,
      _updatedDirectly: false,
      mockEventData: at(1),
    }),
  ];

  const ruling = (): Events => [
    LightGeneralizedTCR.Ruling.createMockEvent({
      _arbitrator: list,
      _disputeID: 1n,
      _ruling: 1n,
      mockEventData: at(1),
    }),
  ];

  const metaEvidence = (): Events => [
    LightGeneralizedTCR.MetaEvidence.createMockEvent({
      _metaEvidenceID: 0n,
      _evidence: "/ipfs/registry.json",
      mockEventData: at(1),
    }),
  ];

  const failure = async (events: Events): Promise<unknown> => {
    try {
      await db.processEvents(events);
      return undefined;
    } catch (error) {
      return error;
    }
  };

  const refuse = () => ({ status: 400, body: '{"error":"batch too large"}' });

  beforeEach(async () => {
    resetChain();
    block++;
    status = REGISTRATION_REQUESTED;
    chain.files["item.json"] = { columns: [], values: {} };
    chain.files["registry.json"] = { metadata: {} };
    chain.reads = {
      arbitrator: () => list,
      arbitratorDisputeIDToItemID: () => itemID,
      getItemInfo: () => [status, 1n, 0n],
      getRequestInfo: () => [
        false,
        0n,
        0n,
        false,
        [list, list, list],
        0n,
        1,
        list,
        "0x",
        0n,
      ],
      submissionBaseDeposit: () => 5n,
      removalBaseDeposit: () => 7n,
    };
    db = await MockDb.createMockDb().processEvents([
      LightGTCRFactory.NewGTCR.createMockEvent({
        _address: list,
        mockEventData: at(0, Addresses.mockAddresses[1]),
      }),
    ]);
  });

  const deposit = () =>
    db.entities.LRequest.get(`${itemID}@${registryID}-0`)?.deposit;

  it("recovers when both RPC URLs refuse a read once", async () => {
    let refusals = 2;
    chain.outage = () => (refusals-- > 0 ? refuse() : undefined);

    db = await db.processEvents(submit());

    expect(deposit()).to.equal(5n);
  });

  for (const [name, events] of [
    ["ItemStatusChange", resolve],
    ["Ruling", ruling],
    ["MetaEvidence arbitrator", metaEvidence],
  ] as const) {
    it(`stops when the RPC keeps refusing the ${name} read`, async () => {
      db = await db.processEvents(submit());
      block++;
      status = REGISTERED;
      chain.outage = refuse;

      expect(await failure(events())).to.not.equal(undefined);
    });
  }

  it("stops when the RPC does not have the block yet", async () => {
    chain.outage = (batch) => ({
      status: 200,
      body: JSON.stringify(
        batch.map(({ id }) => ({
          jsonrpc: "2.0",
          id,
          error: { code: -32000, message: "header not found" },
        }))
      ),
    });

    expect(await failure(submit())).to.not.equal(undefined);
  });

  it("keeps indexing when the contract rejects a read", async () => {
    delete chain.reads.submissionBaseDeposit;

    db = await db.processEvents(submit());

    expect(deposit()).to.equal(0n);
  });

  it("never sends more calls per batch than ENVIO_RPC_BATCH_SIZE", async () => {
    const events: Events = [];
    for (let i = 0; i < 10; i++) {
      block++;
      events.push(...submit("0x" + `${i}`.repeat(64)));
    }

    db = await db.processEvents(events);

    expect(chain.batchSizes.length).to.be.greaterThan(1);
    expect(Math.max(...chain.batchSizes)).to.equal(3);
  });
});

describe("readContractOr", () => {
  const REQUESTS_PER_READ = 16;

  beforeEach(() => {
    resetChain();
    chain.reads.submissionBaseDeposit = () => 5n;
    speedUpRetryWaits();
  });

  afterEach(restoreWaits);

  const readAfter = async (error: { code: number; message: string }) => {
    let failures = REQUESTS_PER_READ;
    chain.outage = (batch) =>
      failures-- > 0
        ? { answers: batch.map(({ id }) => ({ jsonrpc: "2.0", id, error })) }
        : undefined;
    let reads = 0;
    const result = await readContractOr(
      0n,
      () => {
        reads++;
        return getClient(100).readContract({
          address: registryID as `0x${string}`,
          abi: parseAbi([
            "function submissionBaseDeposit() view returns (uint256)",
          ]),
          functionName: "submissionBaseDeposit",
          blockNumber: 20_000_000n,
        });
      },
      () => {}
    );
    return { result, reads };
  };

  it("retries an RPC internal error, which viem reports as a revert", async () => {
    expect(
      await readAfter({ code: -32603, message: "Internal error" })
    ).to.deep.equal({ result: 5n, reads: 2 });
  });

  it("uses the fallback for a revert outside multicall", async () => {
    expect(
      await readAfter({ code: -32000, message: "execution reverted" })
    ).to.deep.equal({ result: 0n, reads: 1 });
  });
});
