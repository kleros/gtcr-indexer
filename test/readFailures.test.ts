import {
  chain,
  failsWholeCall,
  resetChain,
  revertsWith,
} from "./helpers/chain";
import { expect } from "chai";
import { Hex, parseAbi } from "viem";
import { getClient } from "../src/utils/client";
import { readContractOr } from "../src/utils/contract/readContractOr";
import { getSubmissionBaseDeposit } from "../src/utils/contract/getSubmissionBaseDeposit";
import { runEffect } from "./helpers/effects";
import { FIRST_BLOCK, list } from "./helpers/lightList";
import { restoreWaits, speedUpRetryWaits } from "./helpers/waits";

const BLOCK_BEFORE_MULTICALL = 20_000_000;
const DEPOSIT = 5n;

describe("Which failed reads use the fallback", () => {
  beforeEach(() => {
    resetChain();
    speedUpRetryWaits();
  });

  afterEach(restoreWaits);

  const readDeposit = async (blockNumber: number) => {
    const { output } = await runEffect(getSubmissionBaseDeposit, {
      contractAddress: list,
      chainId: 100,
      blockNumber,
    });
    return output;
  };

  const stops = async (read: () => Promise<unknown>) => {
    try {
      await read();
      return false;
    } catch {
      return true;
    }
  };

  it("repeats a read on its own after it fails in a shared multicall", async () => {
    let reads = 0;
    chain.reads.submissionBaseDeposit = () =>
      reads++ === 0 ? revertsWith("0x") : DEPOSIT;

    expect(await readDeposit(FIRST_BLOCK)).to.equal(DEPOSIT);
  });

  for (const message of [
    "out of gas: gas required exceeds allowance (50000000)",
    "OutOfGas",
    "invalid opcode: opcode 0xfe not defined",
    "EVM error: InvalidFEOpcode",
    "OpcodeNotFound",
    "BadInstruction",
    "VM execution error.",
    "invalid jump destination",
    "stack underflow (0 <=> 1)",
    "stack limit reached 1024 (1023)",
    "gas uint64 overflow",
    "return data out of bounds",
    "write protection",
    "StateChangeDuringStaticCall",
    "max call depth exceeded",
  ]) {
    it(`uses it for "${message}"`, async () => {
      chain.reads.submissionBaseDeposit = () => failsWholeCall(-32000, message);

      expect(await readDeposit(BLOCK_BEFORE_MULTICALL)).to.equal(0n);
      expect(await readDeposit(FIRST_BLOCK)).to.equal(0n);
    });
  }

  for (const message of [
    "header not found",
    "missing trie node",
    "project ID request rate exceeded",
  ]) {
    it(`stops for "${message}"`, async () => {
      chain.reads.submissionBaseDeposit = () => failsWholeCall(-32000, message);

      for (const block of [BLOCK_BEFORE_MULTICALL, FIRST_BLOCK]) {
        expect(await stops(() => readDeposit(block))).to.equal(true);
      }
    });
  }

  it("repeats a single read that the RPC answers with null, then stops", async () => {
    chain.reads.submissionBaseDeposit = () => DEPOSIT;
    const nulls = { left: 1 };
    chain.outage = (batch) =>
      nulls.left-- > 0
        ? { answers: batch.map(({ id }) => ({ jsonrpc: "2.0", id, result: null })) }
        : undefined;

    expect(await readDeposit(BLOCK_BEFORE_MULTICALL)).to.equal(DEPOSIT);

    nulls.left = Infinity;
    expect(await stops(() => readDeposit(BLOCK_BEFORE_MULTICALL))).to.equal(
      true
    );
  });

  for (const [name, args] of [
    ["an index below zero", ["0x" + "ab".repeat(32), -1n]],
    ["an entry id of 20 bytes", ["0x" + "00".repeat(20), 0n]],
  ] as const) {
    it(`uses it for ${name}, which an earlier fallback can cause`, async () => {
      const result = await readContractOr<unknown>(
        "fallback",
        () =>
          getClient(100).readContract({
            address: list as Hex,
            abi: parseAbi([
              "function request(bytes32, uint256) view returns (uint256)",
            ]),
            functionName: "request",
            args: [args[0] as Hex, args[1]],
          }),
        () => {}
      );

      expect(result).to.equal("fallback");
    });
  }
});
