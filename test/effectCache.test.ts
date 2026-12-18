import { chain, resetChain } from "./helpers/chain";
import { expect } from "chai";
import { getAppealCost } from "../src/utils/contract/classic/getAppealCost";
import { getArbitrationCost } from "../src/utils/contract/getArbitrationCost";
import { fetchEvidenceData } from "../src/utils/ipfs/fetchEvidenceData";
import { fetchItemData } from "../src/utils/ipfs/fetchItemData";
import { fetchRegistryMetadata } from "../src/utils/ipfs/fetchRegistryMetadata";
import { runEffect } from "./helpers/effects";
import { arbitrator, FIRST_BLOCK } from "./helpers/lightList";

const FILE = {
  columns: [],
  values: {},
  title: "X",
  metadata: { tcrTitle: "X" },
};

const effects = {
  fetchItemData,
  fetchEvidenceData,
  fetchRegistryMetadata,
};

const costArguments = {
  contractAddress: arbitrator,
  chainId: 100,
  blockNumber: FIRST_BLOCK,
};

const costs = {
  arbitrationCost: (extraData: string) =>
    runEffect(getArbitrationCost, { ...costArguments, extraData }),
  appealCost: (arbitratorExtraData: string) =>
    runEffect(getAppealCost, {
      ...costArguments,
      disputeID: 2n ** 256n - 1n,
      arbitratorExtraData,
    }),
};

describe("The effect cache", () => {
  beforeEach(() => {
    resetChain();
    chain.reads.arbitrationCost = () => 7n;
    chain.reads.appealCost = () => 7n;
  });

  for (const [name, effect] of Object.entries(effects)) {
    const load = (path: string) => {
      chain.files[encodeURI(path)] = FILE;
      return runEffect<{ ipfsHash: string }, unknown>(effect, {
        ipfsHash: path,
      });
    };

    it(`holds ${name} for a path that fits in a database key`, async () => {
      const { output, cached } = await load("cid/file.json?" + "a".repeat(500));

      expect(output).to.not.equal(undefined);
      expect(cached).to.equal(true);
    });

    for (const [path, query] of [
      ["a long path", "a".repeat(3_000)],
      ["a long path of three-byte characters", "漢".repeat(900)],
      ["a path with a NUL character", "a\u0000b"],
    ]) {
      it(`leaves out ${name} for ${path}, and the file still loads`, async () => {
        const { output, cached } = await load(`cid/file.json?${query}`);

        expect(output).to.not.equal(undefined);
        expect(cached).to.equal(false);
      });
    }
  }

  for (const [name, read] of Object.entries(costs)) {
    it(`holds ${name} only for extra data that fits in a database key`, async () => {
      expect(await read("0x" + "ab".repeat(64))).to.deep.equal({
        output: 7n,
        cached: true,
      });
      expect(await read("0x" + "ab".repeat(4_000))).to.deep.equal({
        output: 7n,
        cached: false,
      });
    });
  }
});
