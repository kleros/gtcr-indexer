import { chain, resetChain } from "./helpers/chain";
import { expect } from "chai";
import {
  CHALLENGER_WINS,
  Db,
  emptyList,
  indexedCounters,
  indexedItem,
  LightList,
  registryID,
  REFUSED,
  REQUESTER_WINS,
  Ruling,
} from "./helpers/lightList";
import { Random, seededRandom } from "./helpers/random";

const itemID = "0x" + "ab".repeat(32);
const NO_ITEMS = {
  numberOfAbsent: 0n,
  numberOfRegistered: 0n,
  numberOfRegistrationRequested: 0n,
  numberOfClearingRequested: 0n,
  numberOfChallengedRegistrations: 0n,
  numberOfChallengedClearing: 0n,
};

const processingModes = {
  "as one batch": async (db: Db, list: LightList) =>
    db.processEvents(list.blocks.flat()),
  "block by block": async (db: Db, list: LightList) => {
    let updated = db;
    for (const events of list.blocks) {
      updated = await updated.processEvents(events);
    }
    return updated;
  },
};

const requestOf = (db: Db, index: number, id = itemID) =>
  db.entities.LRequest.get(`${id}@${registryID}-${index}`);

const expectToMatchChain = (db: Db, list: LightList, when: string) => {
  expect(indexedCounters(db), when).to.deep.equal(list.counters());
  for (const id of list.ids()) {
    expect(indexedItem(db, id), when).to.include({
      status: list.status(id),
      disputed: list.isDisputed(id),
    });
    for (const { id: requestID, ...request } of list.requests(id)) {
      expect(db.entities.LRequest.get(requestID), when).to.include(request);
    }
  }
};

for (const [mode, process] of Object.entries(processingModes)) {
  describe(`A request resolved and followed up in one block, processed ${mode}`, () => {
    let list: LightList;
    let db: Db;

    beforeEach(async () => {
      resetChain();
      chain.files["item.json"] = { columns: [], values: {} };
      list = new LightList();
      db = await emptyList();
    });

    const mine = (...blocks: ((list: LightList) => LightList)[]) => {
      for (const block of blocks) block(list).mine();
    };

    it("follows a submission, its execution and a removal request in the same block", async () => {
      mine((l) => l.addItem(itemID).executeRequest(itemID).removeItem(itemID));
      db = await process(db, list);

      expectToMatchChain(db, list, "after the block");
      expect(requestOf(db, 0)).to.include({
        resolved: true,
        requestType: "RegistrationRequested",
      });
      expect(requestOf(db, 1)).to.include({
        resolved: false,
        requestType: "ClearingRequested",
      });
    });

    describe("A1: by a direct change", () => {
      it("makes an executed entry absent after a direct removal", async () => {
        mine(
          (l) => l.addItem(itemID),
          (l) => l.executeRequest(itemID).removeItemDirectly(itemID)
        );
        db = await process(db, list);

        expect(indexedItem(db, itemID)?.status).to.equal("Absent");
        expect(indexedCounters(db)).to.deep.equal({
          ...NO_ITEMS,
          numberOfAbsent: 1n,
        });
        expect(requestOf(db, 0)?.resolved).to.equal(true);
      });

      it("registers that entry again after a later direct add", async () => {
        mine(
          (l) => l.addItem(itemID),
          (l) => l.executeRequest(itemID).removeItemDirectly(itemID),
          (l) => l.addItemDirectly(itemID)
        );
        db = await process(db, list);

        expect(indexedItem(db, itemID)?.status).to.equal("Registered");
        expect(indexedCounters(db)).to.deep.equal({
          ...NO_ITEMS,
          numberOfRegistered: 1n,
        });
      });

      it("keeps a removed entry registered after a direct add", async () => {
        mine(
          (l) => l.addItemDirectly(itemID),
          (l) => l.removeItem(itemID),
          (l) => l.executeRequest(itemID).addItemDirectly(itemID)
        );
        db = await process(db, list);

        expect(indexedItem(db, itemID)?.status).to.equal("Registered");
        expect(indexedCounters(db)).to.deep.equal({
          ...NO_ITEMS,
          numberOfRegistered: 1n,
        });
      });

      it("makes an entry that won its dispute absent after a direct removal", async () => {
        mine(
          (l) => l.addItem(itemID),
          (l) => l.challenge(itemID),
          (l) => l.rule(itemID, REQUESTER_WINS).removeItemDirectly(itemID)
        );
        db = await process(db, list);

        expect(indexedItem(db, itemID)).to.include({
          status: "Absent",
          disputed: false,
        });
        expect(indexedCounters(db)).to.deep.equal({
          ...NO_ITEMS,
          numberOfAbsent: 1n,
        });
      });
    });

    describe("A2: by a new request", () => {
      it("closes a lost registration and counts the resubmission", async () => {
        mine(
          (l) => l.addItem(itemID),
          (l) => l.challenge(itemID),
          (l) => l.rule(itemID, CHALLENGER_WINS).addItem(itemID)
        );
        db = await process(db, list);

        expect(requestOf(db, 0)).to.include({
          resolved: true,
          disputeOutcome: "Reject",
        });
        expect(requestOf(db, 1)?.resolved).to.equal(false);
        expect(indexedItem(db, itemID)?.disputed).to.equal(false);
        expect(indexedCounters(db)).to.deep.equal({
          ...NO_ITEMS,
          numberOfRegistrationRequested: 1n,
        });
      });

      it("registers the resubmitted entry when its request runs", async () => {
        mine(
          (l) => l.addItem(itemID),
          (l) => l.challenge(itemID),
          (l) => l.rule(itemID, CHALLENGER_WINS).addItem(itemID),
          (l) => l.executeRequest(itemID)
        );
        db = await process(db, list);

        expect(indexedItem(db, itemID)?.status).to.equal("Registered");
        expect(indexedCounters(db)).to.deep.equal({
          ...NO_ITEMS,
          numberOfRegistered: 1n,
        });
      });

      it("counts a removal request after a won dispute as not challenged", async () => {
        mine(
          (l) => l.addItem(itemID),
          (l) => l.challenge(itemID),
          (l) => l.rule(itemID, REQUESTER_WINS).removeItem(itemID)
        );
        db = await process(db, list);

        expect(indexedCounters(db)).to.deep.equal({
          ...NO_ITEMS,
          numberOfClearingRequested: 1n,
        });
        expect(requestOf(db, 0)).to.include({
          resolved: true,
          disputeOutcome: "Accept",
        });
      });

      it("closes an executed registration before a removal request", async () => {
        mine(
          (l) => l.addItem(itemID),
          (l) => l.executeRequest(itemID).removeItem(itemID)
        );
        db = await process(db, list);

        expect(requestOf(db, 0)?.resolved).to.equal(true);
        expect(requestOf(db, 1)?.resolved).to.equal(false);
        expect(indexedCounters(db)).to.deep.equal({
          ...NO_ITEMS,
          numberOfClearingRequested: 1n,
        });
      });

      it("counts a repeated removal request after a refused ruling", async () => {
        mine(
          (l) => l.addItemDirectly(itemID),
          (l) => l.removeItem(itemID),
          (l) => l.challenge(itemID),
          (l) => l.rule(itemID, REFUSED).removeItem(itemID)
        );
        db = await process(db, list);

        expect(requestOf(db, 0)?.resolved).to.equal(true);
        expect(indexedCounters(db)).to.deep.equal({
          ...NO_ITEMS,
          numberOfClearingRequested: 1n,
        });
      });

      for (const [winner, ruling, followUp] of [
        ["challenger", CHALLENGER_WINS, "addItem"],
        ["requester", REQUESTER_WINS, "removeItem"],
      ] as const) {
        it(`lets the ${winner} side withdraw its appeal funding when a new request follows`, async () => {
          const withdrawable = async (followed: boolean) => {
            const appealed = new LightList();
            appealed.addItem(itemID).mine();
            appealed.challenge(itemID).mine();
            appealed.fundAppeal(itemID).mine();
            appealed.rule(itemID, ruling);
            if (followed) appealed[followUp](itemID);
            appealed.mine();
            const indexed = await process(await emptyList(), appealed);
            return indexed.entities.LContribution.getAll()
              .filter(
                ({ round_id }) => round_id === `${itemID}@${registryID}-0-1`
              )
              .map(({ side, withdrawable }) => ({
                side: Number(side),
                withdrawable,
              }));
          };

          const contributions = await withdrawable(true);

          expect(contributions).to.deep.include({
            side: ruling,
            withdrawable: true,
          });
          expect(contributions).to.have.deep.members(await withdrawable(false));
        });
      }
    });
  });
}

const nextBlock = (list: LightList, ids: string[], random: Random) => {
  for (const id of ids) {
    if (random.chance(0.3)) continue;
    const status = list.status(id);
    if (status === "Absent") {
      if (random.chance(0.5)) list.addItem(id);
      else list.addItemDirectly(id);
      continue;
    }
    if (status === "Registered") {
      if (random.chance(0.5)) list.removeItem(id);
      else list.removeItemDirectly(id);
      continue;
    }
    if (list.isDisputed(id)) {
      const rulings: Ruling[] = [REFUSED, REQUESTER_WINS, CHALLENGER_WINS];
      list.rule(id, random.pick(rulings));
    } else if (random.chance(0.5)) {
      list.challenge(id);
      continue;
    } else {
      list.executeRequest(id);
    }
    const followUp = random.pick(["none", "direct change", "request"]);
    if (followUp === "none") continue;
    const direct = followUp === "direct change";
    if (list.status(id) === "Registered") {
      if (direct) list.removeItemDirectly(id);
      else list.removeItem(id);
    } else if (direct) list.addItemDirectly(id);
    else list.addItem(id);
  }
  list.mine();
};

describe("Any sequence of requests, rulings and same-block follow-ups", () => {
  const ids = ["ab", "cd", "ef"].map((byte) => "0x" + byte.repeat(32));

  it("A1, A2: matches the chain in both processing modes", async () => {
    for (let seed = 1; seed <= 40; seed++) {
      resetChain();
      chain.files["item.json"] = { columns: [], values: {} };
      const random = seededRandom(seed);
      const list = new LightList();
      let db = await emptyList();

      for (let i = 0; i < 12; i++) {
        nextBlock(list, ids, random);
        db = await db.processEvents(list.blocks[i]);
        expectToMatchChain(db, list, `seed ${seed}, block ${i}`);
      }

      const batched = await processingModes["as one batch"](
        await emptyList(),
        list
      );
      expectToMatchChain(batched, list, `seed ${seed}, one batch`);
    }
  });
});
