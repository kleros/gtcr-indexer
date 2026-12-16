import {
  answer,
  chain,
  failsWholeCall,
  resetChain,
  revertsWith,
} from "./helpers/chain";
import { expect } from "chai";
import {
  encodeFunctionData,
  Hex,
  multicall3Abi,
  parseAbi,
  toFunctionSelector,
} from "viem";
import { getClient } from "../src/utils/client";
import { readContractOr } from "../src/utils/contract/readContractOr";
import { currentRuling } from "../src/utils/contract/currentRuling";
import { getArbitrationCost } from "../src/utils/contract/getArbitrationCost";
import { getSubmissionBaseDeposit } from "../src/utils/contract/getSubmissionBaseDeposit";
import { runEffect } from "./helpers/effects";
import { arbitrator, FIRST_BLOCK, list } from "./helpers/lightList";
import { restoreWaits, speedUpRetryWaits } from "./helpers/waits";

const BLOCK_BEFORE_MULTICALL = 20_000_000;
const DEPOSIT = 5n;
const RPC_URLS = 2;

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

  const stopReason = (read: Promise<unknown>) =>
    read.then((stored) => `stored ${stored}`, String);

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

  describe("for a -32603 error", () => {
    const answersWith = (message: string, data?: string) => {
      chain.reads.submissionBaseDeposit = () => DEPOSIT;
      chain.outage = (batch) => ({
        answers: batch.map(({ id }) => ({
          jsonrpc: "2.0",
          id,
          error: { code: -32603, message, data },
        })),
      });
    };

    for (const block of [BLOCK_BEFORE_MULTICALL, FIRST_BLOCK]) {
      for (const data of ["0x", "0x1234"]) {
        it(`stops for "Internal error" with data ${data} at block ${block}`, async () => {
          answersWith("Internal error", data);

          expect(await stops(() => readDeposit(block))).to.equal(true);
        });
      }

      it(`stops when every call times out at block ${block}`, async () => {
        answersWith("request timed out");

        expect(await stops(() => readDeposit(block))).to.equal(true);
      });

      for (const data of [undefined, "0x"]) {
        it(`uses it for "execution reverted" with data ${data} at block ${block}`, async () => {
          answersWith("execution reverted", data);

          expect(await readDeposit(block)).to.equal(0n);
        });
      }
    }
  });

  describe("for an answer that is too large", () => {
    const readRulingAndDeposit = () =>
      Promise.all([
        runEffect(currentRuling, {
          contractAddress: arbitrator,
          chainId: 100,
          blockNumber: FIRST_BLOCK,
          disputeID: 1n,
        }).then(({ output }) => output),
        readDeposit(FIRST_BLOCK),
      ]);

    beforeEach(() => {
      chain.reads.submissionBaseDeposit = () => DEPOSIT;
      chain.reads.currentRuling = () => 2n;
    });

    for (const [code, message] of [
      [
        -32000,
        "call returned result on length 120352 exceeding --rpc.returndata.limit 100000",
      ],
      [-32003, "response too large"],
      [-32008, "Response is too big"],
    ] as const) {
      it(`uses it for that read only when the RPC says "${message}"`, async () => {
        chain.reads.currentRuling = () => failsWholeCall(code, message);

        expect(await readRulingAndDeposit()).to.deep.equal([0n, DEPOSIT]);
      });
    }

    const readAtTwoBlocks = () =>
      Promise.all([readDeposit(FIRST_BLOCK), readDeposit(FIRST_BLOCK + 1)]);

    for (const [code, message] of [
      [-32003, "response too large"],
      [-32005, "MaxBatchResponseBodySize of 32768KB exceeded"],
    ] as const) {
      it(`stores the true values when a batch gets "${message}"`, async () => {
        chain.outage = (batch) =>
          batch.length > 1
            ? {
                answers: batch.map(({ id }) => ({
                  jsonrpc: "2.0",
                  id,
                  error: { code, message },
                })),
              }
            : undefined;

        expect(await readAtTwoBlocks()).to.deep.equal([DEPOSIT, DEPOSIT]);
      });
    }

    it("stores the true values when a batch gets one error for all calls", async () => {
      chain.outage = (batch) =>
        batch.length > 1
          ? {
              status: 200,
              body: JSON.stringify({
                jsonrpc: "2.0",
                id: null,
                error: {
                  code: -32011,
                  message: "The batch response was too large",
                },
              }),
            }
          : undefined;

      expect(await readAtTwoBlocks()).to.deep.equal([DEPOSIT, DEPOSIT]);
    });
  });

  describe("for a read that takes too long", () => {
    const realFetch = globalThis.fetch;
    const realSetTimeout = globalThis.setTimeout;

    afterEach(() => {
      globalThis.fetch = realFetch;
    });

    const readCost = async () => {
      const { output } = await runEffect(getArbitrationCost, {
        contractAddress: arbitrator,
        chainId: 100,
        blockNumber: FIRST_BLOCK,
        extraData: "0x",
      });
      return output;
    };

    const readDepositAndCost = () =>
      Promise.all([readDeposit(FIRST_BLOCK), readCost()]);

    const timesOut = (message = "execution aborted (timeout = 5s)") =>
      failsWholeCall(-32000, message);

    const hangWhen = (isSlow: (body: string) => boolean) => {
      globalThis.setTimeout = Object.assign(
        (run: () => void, ms = 0, ...args: []) =>
          realSetTimeout(run, ms / 100, ...args),
        { __promisify__: realSetTimeout.__promisify__ }
      );
      globalThis.fetch = (url, init) =>
        isSlow(String(init?.body))
          ? new Promise((_, reject) =>
              init?.signal?.addEventListener("abort", () =>
                reject(Object.assign(new Error(), { name: "AbortError" }))
              )
            )
          : realFetch(url, init);
    };

    beforeEach(() => {
      chain.reads.submissionBaseDeposit = () => DEPOSIT;
      chain.reads.arbitrationCost = () => 7n;
    });

    for (const message of [
      "execution aborted (timeout = 5s)",
      "execution timeout",
      "request timed out",
      "context deadline exceeded",
    ]) {
      it(`uses it for that read only when the RPC says "${message}"`, async () => {
        chain.reads.arbitrationCost = () => timesOut(message);

        expect(await readDepositAndCost()).to.deep.equal([DEPOSIT, 0n]);
      });
    }

    it("uses it for that read only when a -32603 error reports the timeout", async () => {
      chain.reads.arbitrationCost = () =>
        failsWholeCall(-32603, "request timed out");

      expect(await readDepositAndCost()).to.deep.equal([DEPOSIT, 0n]);
    });

    it("uses it for that read only when the RPC does not answer it", async () => {
      const selector = toFunctionSelector("arbitrationCost(bytes)").slice(2);
      hangWhen((body) => body.includes(selector));

      expect(await readDepositAndCost()).to.deep.equal([DEPOSIT, 0n]);
    });

    it("stops when the RPC answers no call in time", async () => {
      hangWhen(() => true);

      expect(await stops(() => readDeposit(FIRST_BLOCK))).to.equal(true);
    });

    it("stops when the RPC reports a timeout for every call", async () => {
      chain.outage = (batch) => ({
        answers: batch.map(({ id }) => ({
          jsonrpc: "2.0",
          id,
          error: { code: -32000, message: "execution aborted (timeout = 5s)" },
        })),
      });

      expect(await stops(() => readDeposit(FIRST_BLOCK))).to.equal(true);
    });

    for (const code of [-32000, -32603]) {
      it(`stops when only the read from the list takes too long, with code ${code}`, async () => {
        chain.reads.submissionBaseDeposit = () =>
          failsWholeCall(code, "request timed out");

        expect(await stopReason(readDeposit(FIRST_BLOCK))).to.include(
          "request timed out"
        );
      });
    }

    for (const status of [504, 524]) {
      it(`uses it for a slow arbitrator when the gateway answers ${status}`, async () => {
        const selector = toFunctionSelector("arbitrationCost(bytes)").slice(2);
        chain.outage = (batch) =>
          JSON.stringify(batch).includes(selector)
            ? { status, body: '{"message":"upstream"}' }
            : undefined;

        expect(await readDepositAndCost()).to.deep.equal([DEPOSIT, 0n]);
      });

      it(`stops when the gateway answers ${status} to every call`, async () => {
        chain.outage = () => ({ status, body: '{"message":"upstream"}' });

        expect(await stopReason(readCost())).to.include(`Status: ${status}`);
      });
    }

    it("stops when the RPC is slow for every call that reads state", async () => {
      const callsNothing = encodeFunctionData({
        abi: multicall3Abi,
        functionName: "aggregate3",
        args: [[]],
      });
      chain.outage = (batch) => ({
        answers: batch.map((call) =>
          call.params[0].data === callsNothing
            ? answer(call)
            : {
                jsonrpc: "2.0",
                id: call.id,
                error: {
                  code: -32000,
                  message: "execution aborted (timeout = 5s)",
                },
              }
        ),
      });

      expect(await stopReason(readCost())).to.include(
        "execution aborted (timeout = 5s)"
      );
    });

    it("stops when only the first and the last attempt take too long", async () => {
      const limited = () => failsWholeCall(-32005, "limit exceeded");
      const attempts = [timesOut, limited, limited, limited, limited, timesOut];
      let reads = 0;
      chain.reads.submissionBaseDeposit = () =>
        attempts[Math.floor(reads++ / RPC_URLS) % attempts.length]();

      expect(await stops(() => readDeposit(FIRST_BLOCK))).to.equal(true);
    });

    it("stores the true value when a later attempt is fast enough", async () => {
      let reads = 0;
      chain.reads.submissionBaseDeposit = () =>
        reads++ < 5 ? timesOut() : DEPOSIT;

      expect(await readDeposit(FIRST_BLOCK)).to.equal(DEPOSIT);
    });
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
