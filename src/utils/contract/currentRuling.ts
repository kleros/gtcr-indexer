import { ZERO } from "..";
import { getUnbatchedClient } from "../client";
import { getArbitratorContract } from "./contracts";
import { experimental_createEffect, S } from "envio";
import { readUntrustedContractOr } from "./readContractOr";

export const currentRuling = experimental_createEffect(
  {
    name: "currentRuling",
    input: {
      contractAddress: S.string,
      chainId: S.number,
      blockNumber: S.number,
      disputeID: S.bigint,
    },
    output: S.bigint,
    cache: true,
  },
  async ({ input, context }) => {
    const { contractAddress, chainId, blockNumber, disputeID } = input;
    const arbitrator = getArbitratorContract(contractAddress);
    const client = getUnbatchedClient(chainId);

    // ruling
    const result = await readUntrustedContractOr<bigint>(
      ZERO,
      () =>
        client.readContract({
          ...arbitrator,
          functionName: "currentRuling",
          blockNumber: BigInt(blockNumber),
          args: [disputeID],
        }),
      (error) => {
        context.cache = false;
        context.log.error(
          `Error fetching currentRuling details from arbitrator : ${contractAddress}, disputeID: ${disputeID}, ${error}`
        );
      }
    );

    return result;
  }
);
