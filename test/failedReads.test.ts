import {
  answer,
  chain,
  failsWholeCall,
  lookupUrl,
  resetChain,
  returnsNothing,
  revertsWith,
  RpcCall,
} from "./helpers/chain";
import { expect } from "chai";
import { encodeErrorResult, Hex, parseAbi } from "viem";
import { getClient } from "../src/utils/client";
import { readContractOr } from "../src/utils/contract/readContractOr";
import {
  arbitrator,
  Db,
  emptyList,
  FIRST_BLOCK,
  LightList,
  registryID,
  requester,
} from "./helpers/lightList";
import { Random, seededRandom } from "./helpers/random";
import { restoreWaits, speedUpRetryWaits } from "./helpers/waits";

const itemID = "0x" + "ab".repeat(32);
const BLOCK_BEFORE_MULTICALL = 20_000_000;
const DEPOSIT = 5n;

const answerBatch =
  (reply: (call: RpcCall) => object) => (batch: RpcCall[]) => ({
    answers: batch.map((call) => ({
      jsonrpc: "2.0",
      id: call.id,
      ...reply(call),
    })),
  });

const rpcError = (code: number, message: string) =>
  answerBatch(() => ({ error: { code, message } }));

const httpError = (status: number) => () => ({ status, body: "{}" });

const result = (value: Hex | null) => answerBatch(() => ({ result: value }));

const cutOff = (keepBytes: (bytes: number) => number) =>
  answerBatch((call) => {
    const full = (answer(call) as { result: Hex }).result;
    const bytes = (full.length - 2) / 2;
    return { result: full.slice(0, 2 + 2 * keepBytes(bytes)) };
  });

const offchainLookup = () =>
  revertsWith(
    encodeErrorResult({
      abi: parseAbi([
        "error OffchainLookup(address sender, string[] urls, bytes callData, bytes4 callbackFunction, bytes extraData)",
      ]),
      args: [arbitrator as Hex, [lookupUrl], "0x1234", "0x12345678", "0x"],
    })
  );

const causesOf = (error: unknown) => {
  const causes: Record<string, unknown>[] = [];
  let cause = error;
  while (typeof cause === "object" && cause !== null) {
    causes.push(cause as Record<string, unknown>);
    cause = (cause as { cause?: unknown }).cause;
  }
  return causes;
};

const failure = async (run: () => Promise<unknown>): Promise<unknown> => {
  try {
    await run();
  } catch (error) {
    return error;
  }
  throw new Error("Expected the indexer to stop");
};

describe("Failed contract reads", () => {
  let list: LightList;
  let db: Db;

  const startAt = async (block: number) => {
    resetChain();
    chain.files["item.json"] = { columns: [], values: {} };
    list = new LightList(block);
    db = await emptyList();
  };

  const submit = () => db.processEvents(list.addItem(itemID).mine());

  const request = (indexed: Db) =>
    indexed.entities.LRequest.get(`${itemID}@${registryID}-0`);

  const appealRound = async () => {
    db = await submit();
    db = await db.processEvents(list.challenge(itemID).mine());
    db = await db.processEvents(list.appealPossible(itemID).mine());
    const round = db.entities.LRound.get(`${itemID}@${registryID}-0-1`);
    if (!round) throw new Error("The appeal round is not indexed");
    const { appealPeriodStart, appealPeriodEnd, ruling } = round;
    return { appealPeriodStart, appealPeriodEnd, ruling };
  };

  beforeEach(async () => {
    speedUpRetryWaits();
    await startAt(FIRST_BLOCK);
  });

  afterEach(restoreWaits);

  describe("A3: caused by the called contract", () => {
    for (const [name, block] of [
      ["in a multicall", FIRST_BLOCK],
      ["read on its own", BLOCK_BEFORE_MULTICALL],
    ] as const) {
      it(`uses the fallback and requests no URL for an OffchainLookup revert ${name}`, async () => {
        await startAt(block);
        chain.reads.appealPeriod = offchainLookup;

        expect(await appealRound()).to.deep.equal({
          appealPeriodStart: 0n,
          appealPeriodEnd: 0n,
          ruling: "Accept",
        });
        expect(chain.lookups).to.deep.equal([]);
      });
    }

    it("keeps the other reads when one runs the multicall out of gas", async () => {
      chain.reads.appealPeriod = () => failsWholeCall(-32003, "out of gas");

      expect(await appealRound()).to.deep.equal({
        appealPeriodStart: 0n,
        appealPeriodEnd: 0n,
        ruling: "Accept",
      });
    });

    for (const [code, message] of [
      [-32000, "invalid opcode"],
      [-32003, "InvalidFEOpcode"],
    ] as const) {
      it(`uses the fallback for a single read answered with ${code} ${message}`, async () => {
        await startAt(BLOCK_BEFORE_MULTICALL);
        chain.reads.appealPeriod = () => failsWholeCall(code, message);

        expect(await appealRound()).to.deep.equal({
          appealPeriodStart: 0n,
          appealPeriodEnd: 0n,
          ruling: "Accept",
        });
      });
    }

    it("falls back for exactly the reads that the arbitrator fails", async () => {
      const inMulticall = [
        () => revertsWith("0x"),
        () => failsWholeCall(-32003, "out of gas"),
        offchainLookup,
        returnsNothing,
      ];
      const onItsOwn = [
        ...inMulticall,
        () => failsWholeCall(-32000, "invalid opcode"),
      ];
      const random: Random = seededRandom(3);

      for (let i = 0; i < 30; i++) {
        const batched = random.chance(0.5);
        await startAt(batched ? FIRST_BLOCK : BLOCK_BEFORE_MULTICALL);
        const fail = () => random.pick(batched ? inMulticall : onItsOwn);
        const start = BigInt(random.integer(1, 1_000_000));
        const end = start + BigInt(random.integer(1, 1_000_000));
        const ruling = random.pick([1n, 2n]);
        const failsPeriod = random.chance(0.5);
        const failsRuling = random.chance(0.5);
        chain.reads.appealPeriod = failsPeriod ? fail() : () => [start, end];
        chain.reads.currentRuling = failsRuling ? fail() : () => ruling;

        expect(await appealRound(), `case ${i}`).to.deep.equal({
          appealPeriodStart: failsPeriod ? 0n : start,
          appealPeriodEnd: failsPeriod ? 0n : end,
          ruling: failsRuling ? "None" : ruling === 1n ? "Accept" : "Reject",
        });
        expect(chain.lookups, `case ${i}`).to.deep.equal([]);
      }
    });
  });

  describe("A4: caused by the RPC", () => {
    const isInternalError = (error: unknown) =>
      causesOf(error).some(
        ({ code, message }) =>
          code === -32603 || String(message).includes("Internal error")
      );

    const hasCause = (key: string, value: number) => (error: unknown) =>
      causesOf(error).some((cause) => cause[key] === value);

    for (const [name, outage, isExpected] of [
      ["HTTP 429", httpError(429), hasCause("status", 429)],
      ["HTTP 500", httpError(500), hasCause("status", 500)],
      ["-32005", rpcError(-32005, "limit exceeded"), hasCause("code", -32005)],
      [
        "-32603 Internal error",
        rpcError(-32603, "Internal error"),
        isInternalError,
      ],
    ] as const) {
      for (const [target, block] of [
        ["a multicall", FIRST_BLOCK],
        ["a single read", BLOCK_BEFORE_MULTICALL],
      ] as const) {
        it(`stops on ${name} when every attempt of ${target} gets it`, async () => {
          await startAt(block);
          chain.outage = outage;

          const error = await failure(submit);

          expect(isExpected(error), String(error)).to.equal(true);
        });

        it(`stores the true values when ${target} gets ${name} only at first`, async () => {
          await startAt(block);
          let failures = 2;
          chain.outage = (batch) =>
            failures-- > 0 ? outage(batch) : undefined;

          expect(request(await submit())).to.include({
            deposit: DEPOSIT,
            requester: requester.toLowerCase(),
          });
        });
      }
    }
  });

  describe("A5: an incomplete answer for a whole multicall", () => {
    const halved = cutOff((bytes) => Math.floor(bytes / 2));

    for (const [name, incomplete] of [
      ["null", result(null)],
      ['"0x"', result("0x")],
      ["a truncated result", halved],
    ] as const) {
      for (const position of [0, 1]) {
        it(`stores the true values when batch ${position} first gets ${name}`, async () => {
          let batches = 0;
          chain.outage = (batch) =>
            batches++ === position ? incomplete(batch) : undefined;

          const indexed = await submit();

          expect(request(indexed)).to.include({
            deposit: DEPOSIT,
            requester: requester.toLowerCase(),
            requestType: "RegistrationRequested",
          });
        });
      }

      it(`stops when every attempt gets ${name}`, async () => {
        chain.outage = incomplete;

        await failure(submit);
      });
    }

    it("stores the true values wherever the first answer is cut off", async () => {
      const random = seededRandom(5);
      for (let i = 0; i < 40; i++) {
        await startAt(FIRST_BLOCK);
        const position = random.integer(0, 1);
        let batches = 0;
        const cut = cutOff((bytes) => random.integer(0, bytes - 1));
        chain.outage = (batch) =>
          batches++ === position ? cut(batch) : undefined;

        expect(request(await submit()), `case ${i}`).to.include({
          deposit: DEPOSIT,
          requester: requester.toLowerCase(),
          requestType: "RegistrationRequested",
        });
      }
    });

    it("uses the fallback for one read that returns no data", async () => {
      chain.reads.submissionBaseDeposit = returnsNothing;

      expect(request(await submit())).to.include({
        deposit: 0n,
        requester: requester.toLowerCase(),
      });
    });
  });

  it("A10: stops on a function name that the ABI does not have", async () => {
    let fellBack = false;
    const error = await failure(() =>
      readContractOr<unknown>(
        0n,
        () =>
          getClient(100).readContract({
            address: registryID as Hex,
            abi: parseAbi(["function deposit() view returns (uint256)"]),
            functionName: "missing" as "deposit",
            blockNumber: BigInt(FIRST_BLOCK),
          }),
        () => {
          fellBack = true;
        }
      )
    );

    expect(causesOf(error).map(({ name }) => name)).to.include(
      "AbiFunctionNotFoundError"
    );
    expect(fellBack).to.equal(false);
  });
});
