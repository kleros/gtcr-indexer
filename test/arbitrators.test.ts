import { expect } from "chai";
import { dirname, join } from "path";
import { TestHelpers } from "generated";
import { chain, resetChain } from "./helpers/chain";
import { restoreWaits, speedUpRetryWaits } from "./helpers/waits";

const {
  MockDb,
  GTCRFactory,
  GeneralizedTCR,
  LightGTCRFactory,
  LightGeneralizedTCR,
  Addresses,
} = TestHelpers;

const [list, factory, otherArbitrator] = Addresses.mockAddresses;

const COURTS = {
  1: "0x988b3A538b618C7A603e1c11Ab82Cd16dbE28069",
  100: "0x9C1dA9A04925bDfDedf0f6421bC7EEa8305F9002",
  11155111: "0x90992fb4E15ce0C59aEFfb376460Fda4Ee19C879",
};

const LISTED = 30_000_000;

const KINDS = [
  { kind: "Classic", Factory: GTCRFactory, List: GeneralizedTCR },
  { kind: "Light", Factory: LightGTCRFactory, List: LightGeneralizedTCR },
];

const generated = dirname(require.resolve("generated"));
const { configWithoutRegistrations: config } = require(
  join(generated, "src/Generated.res.js")
);
const ChainMap = require(
  require.resolve("envio/src/ChainMap.res.js", { paths: [generated] })
);

type Registration = {
  contract_address: string;
  registering_event_block_number: number;
};

describe("Arbitrators", () => {
  beforeEach(() => {
    resetChain();
    speedUpRetryWaits();
    chain.reads = {
      arbitratorDisputeIDToItemID: () => `0x${"0".repeat(64)}`,
      arbitratorDisputeIDToItem: () => `0x${"0".repeat(64)}`,
    };
  });

  afterEach(restoreWaits);

  // It would apply to the arbitrators that disputes register, too.
  it("have no start block of their own", () => {
    const chains: { contracts: { name: string; startBlock?: number }[] }[] =
      ChainMap.values(config.chainMap);
    const startBlocks = chains.map(
      ({ contracts }) =>
        contracts.find(({ name }) => name === "IArbitrator")?.startBlock
    );
    expect(startBlocks).to.deep.equal([undefined, undefined, undefined]);
  });

  for (const { kind, Factory, List } of KINDS) {
    /** The block each address is registered at. Disputes come 10 and 20 blocks after it. */
    const registrations = async (chainId: number, arbitrator: string) => {
      const at = (number: number, srcAddress = list) => ({
        chainId,
        srcAddress,
        block: { number, timestamp: number },
      });
      const dispute = (id: bigint, block: number) =>
        List.Dispute.createMockEvent({
          _arbitrator: arbitrator,
          _disputeID: id,
          mockEventData: at(block),
        });
      const db = await MockDb.createMockDb().processEvents([
        Factory.NewGTCR.createMockEvent({
          _address: list,
          mockEventData: at(LISTED, factory),
        }),
        dispute(1n, LISTED + 10),
        dispute(2n, LISTED + 20),
      ]);
      const { dynamicContractRegistry } = db as unknown as {
        dynamicContractRegistry: { getAll(): Registration[] };
      };
      return Object.fromEntries(
        dynamicContractRegistry
          .getAll()
          .map((row) => [
            row.contract_address,
            row.registering_event_block_number,
          ])
      );
    };

    // Registered by an event, a court would start at that event's block.
    for (const [chainId, court] of Object.entries(COURTS)) {
      it(`${kind} disputes do not register the court on ${chainId}`, async () => {
        expect(await registrations(Number(chainId), court)).to.deep.equal({
          [list]: LISTED,
        });
      });
    }

    it(`${kind} disputes register other arbitrators at the first one`, async () => {
      expect(await registrations(100, otherArbitrator)).to.deep.equal({
        [list]: LISTED,
        [otherArbitrator]: LISTED + 10,
      });
    });
  }
});
