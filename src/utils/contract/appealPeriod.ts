import { ZERO } from "..";
import { getUnbatchedClient } from "../client";
import { getArbitratorContract } from "./contracts";
import { experimental_createEffect, S } from "envio";
import { readUntrustedContractOr } from "./readContractOr";

export const appealPeriod = experimental_createEffect(
  {
    name: "appealPeriod",
    input: {
      contractAddress: S.string,
      chainId: S.number,
      blockNumber: S.number,
      disputeID: S.bigint,
    },
    output: {
      appealPeriodStart: S.bigint,
      appealPeriodEnd: S.bigint,
    },
    cache: true,
  },
  async ({ input, context }) => {
    const { contractAddress, chainId, blockNumber, disputeID } = input;
    const arbitrator = getArbitratorContract(contractAddress);
    const client = getUnbatchedClient(chainId);

    // appealPeriodStart, appealPeriodEnd
    const result = await readUntrustedContractOr<readonly [bigint, bigint]>(
      [ZERO, ZERO],
      () =>
        client.readContract({
          ...arbitrator,
          functionName: "appealPeriod",
          blockNumber: BigInt(blockNumber),
          args: [disputeID],
        }),
      (error) => {
        context.cache = false;
        context.log.error(
          `Error fetching appealPeriod details from arbitrator : ${contractAddress} disputeID: ${disputeID}, ${error}`
        );
      }
    );
    const [appealPeriodStart, appealPeriodEnd] = result;

    return {
      appealPeriodStart,
      appealPeriodEnd,
    };
  }
);
