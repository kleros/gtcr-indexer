import { chain, resetChain } from "./helpers/chain";
import { expect } from "chai";
import { LRegistry, TestHelpers } from "generated";

const { MockDb, LightGTCRFactory, LightGeneralizedTCR, Addresses } =
  TestHelpers;

const list = Addresses.mockAddresses[0];
const registryID = list.toLowerCase();
const itemID = "0x" + "ab".repeat(32);
const otherItemID = "0x" + "cd".repeat(32);

const [ABSENT, REGISTERED, REGISTRATION_REQUESTED, CLEARING_REQUESTED] = [
  0, 1, 2, 3,
];

let block = 30_000_000;
let logIndex = 0;

const at = () => ({
  chainId: 100,
  srcAddress: list,
  logIndex: logIndex++,
  block: { number: block, timestamp: block },
});

const newItem = (_itemID = itemID) =>
  LightGeneralizedTCR.NewItem.createMockEvent({
    _itemID,
    _data: "/ipfs/item.json",
    mockEventData: at(),
  });

const statusChange = (_updatedDirectly: boolean, _itemID = itemID) =>
  LightGeneralizedTCR.ItemStatusChange.createMockEvent({
    _itemID,
    _updatedDirectly,
    mockEventData: at(),
  });

const requestSubmitted = (_itemID = itemID) =>
  LightGeneralizedTCR.RequestSubmitted.createMockEvent({
    _itemID,
    _evidenceGroupID: 1n,
    mockEventData: at(),
  });

describe("Light entries changed directly by the relayer", () => {
  type Db = ReturnType<typeof MockDb.createMockDb>;
  let db: Db;
  let onChain: Record<string, { status: number; requests: bigint }>;

  const inOneBlock = async (
    events: Parameters<Db["processEvents"]>[0],
    status: number,
    requests: bigint,
    id = itemID
  ) => {
    onChain[id] = { status, requests };
    db = await db.processEvents(events);
    block++;
  };

  const directAdd = (id = itemID) =>
    inOneBlock([newItem(id), statusChange(true, id)], REGISTERED, 0n, id);
  const directRemove = () => inOneBlock([statusChange(true)], ABSENT, 0n);

  const item = (id = itemID) => db.entities.LItem.get(`${id}@${registryID}`);

  const expectCounters = (counted: Partial<LRegistry>) => {
    const {
      numberOfAbsent,
      numberOfRegistered,
      numberOfRegistrationRequested,
      numberOfClearingRequested,
    } = db.entities.LRegistry.get(registryID)!;
    expect({
      numberOfAbsent,
      numberOfRegistered,
      numberOfRegistrationRequested,
      numberOfClearingRequested,
    }).to.deep.equal({
      numberOfAbsent: 0n,
      numberOfRegistered: 0n,
      numberOfRegistrationRequested: 0n,
      numberOfClearingRequested: 0n,
      ...counted,
    });
  };

  beforeEach(async () => {
    resetChain();
    onChain = {};
    chain.files["item.json"] = { columns: [], values: {} };
    chain.reads = {
      getItemInfo: ([id]) => {
        const { status, requests } = onChain[id as string];
        return [status, requests, 0n];
      },
      getRequestInfo: () => [
        false,
        0n,
        0n,
        false,
        [list, list, list],
        0n,
        0,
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
        mockEventData: { ...at(), srcAddress: Addresses.mockAddresses[1] },
      }),
    ]);
  });

  it("registers an entry that has no request", async () => {
    await directAdd();

    expect(item()?.status).to.equal("Registered");
    expectCounters({ numberOfRegistered: 1n });
  });

  it("moves a directly removed entry from registered to absent", async () => {
    await directAdd();
    await directAdd(otherItemID);
    await directRemove();

    expect(item()?.status).to.equal("Absent");
    expectCounters({ numberOfRegistered: 1n, numberOfAbsent: 1n });
  });

  it("stops counting a re-added entry as absent", async () => {
    await directAdd();
    await directRemove();
    await directAdd();

    expectCounters({ numberOfRegistered: 1n });
  });

  it("stops counting a resubmitted entry as absent", async () => {
    await directAdd();
    await directRemove();
    await inOneBlock(
      [newItem(), requestSubmitted()],
      REGISTRATION_REQUESTED,
      1n
    );

    expectCounters({ numberOfRegistrationRequested: 1n });
  });

  it("counts a removal request on a directly added entry", async () => {
    await directAdd();
    await inOneBlock([requestSubmitted()], CLEARING_REQUESTED, 1n);
    expectCounters({ numberOfClearingRequested: 1n });

    await inOneBlock([statusChange(false)], ABSENT, 1n);
    expect(item()?.status).to.equal("Absent");
    expectCounters({ numberOfAbsent: 1n });
  });

  it("handles a direct add and a removal request in one block", async () => {
    await inOneBlock(
      [newItem(), statusChange(true), requestSubmitted()],
      CLEARING_REQUESTED,
      1n
    );

    expect(item()?.status).to.equal("ClearingRequested");
    expectCounters({ numberOfClearingRequested: 1n });
  });

  it("still counts an entry added through a request", async () => {
    await inOneBlock(
      [newItem(), requestSubmitted()],
      REGISTRATION_REQUESTED,
      1n
    );
    expectCounters({ numberOfRegistrationRequested: 1n });

    await inOneBlock([statusChange(false)], REGISTERED, 1n);
    expect(item()?.status).to.equal("Registered");
    expectCounters({ numberOfRegistered: 1n });

    await directRemove();
    expectCounters({ numberOfAbsent: 1n });
  });
});
