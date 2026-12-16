import { chain, resetChain } from "./helpers/chain";
import { expect } from "chai";
import { TestHelpers } from "generated";
import {
  CHALLENGER_WINS,
  Db,
  emptyList,
  indexedCounters,
  indexedItem,
  LightList,
  list as listAddress,
  registryID,
  REQUESTER_WINS,
} from "./helpers/lightList";

const { LightGeneralizedTCR } = TestHelpers;

const itemID = "0x" + "ab".repeat(32);

describe("Requests that are open or resolved at the end of a block", () => {
  let list: LightList;
  let db: Db;

  beforeEach(async () => {
    resetChain();
    chain.files["item.json"] = { columns: [], values: {} };
    list = new LightList();
    db = await emptyList();
  });

  const request = () =>
    db.entities.LRequest.get(`${itemID}@${registryID}-0`);

  it("stay open after a status event that resolves nothing", async () => {
    db = await db.processEvents(list.addItem(itemID).mine());
    const [submitted] = list.blocks[0];
    db = await db.processEvents([
      LightGeneralizedTCR.ItemStatusChange.createMockEvent({
        _itemID: itemID,
        _updatedDirectly: false,
        mockEventData: {
          chainId: 100,
          srcAddress: listAddress,
          logIndex: submitted.logIndex + 10,
          block: submitted.block,
        },
      }),
    ]);

    expect(request()?.resolved).to.equal(false);
    expect(indexedItem(db, itemID)?.status).to.equal("RegistrationRequested");
    expect(indexedCounters(db)).to.deep.equal(list.counters());
  });

  for (const [ruling, status] of [
    [REQUESTER_WINS, "Registered"],
    [CHALLENGER_WINS, "Absent"],
  ] as const) {
    it(`leave the entry ${status} when submitted and ruled in one block`, async () => {
      list.addItem(itemID).challenge(itemID).rule(itemID, ruling);
      db = await db.processEvents(list.mine());

      expect(indexedItem(db, itemID)).to.include({ status, disputed: false });
      expect(indexedCounters(db)).to.deep.equal(list.counters());
    });
  }

  it("leave the entry Absent when a removal is ruled in one block", async () => {
    db = await db.processEvents(list.addItemDirectly(itemID).mine());
    list.removeItem(itemID).challenge(itemID).rule(itemID, REQUESTER_WINS);
    db = await db.processEvents(list.mine());

    expect(indexedItem(db, itemID)).to.include({
      status: "Absent",
      disputed: false,
    });
    expect(indexedCounters(db)).to.deep.equal(list.counters());
  });
});
