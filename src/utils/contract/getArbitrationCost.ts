import { ZERO } from "..";
import { getUnbatchedClient } from "../client";
import { fitsCacheKey } from "../fitsCacheKey";
import { getArbitratorContract } from "./contracts";
import { experimental_createEffect, S } from "envio";
import { readUntrustedContractOr } from "./readContractOr";

export const getArbitrationCost = experimental_createEffect(
  {
    name: "arbitrationCost",
    input: {
      contractAddress: S.string,
      chainId: S.number,
      blockNumber: S.number,
      extraData: S.string,
    },
    output: S.bigint,
    cache: true,
  },
  async ({ input, context }) => {
    const { contractAddress, chainId, blockNumber, extraData } = input;
    if (!fitsCacheKey(extraData)) context.cache = false;
    const arbitrator = getArbitratorContract(contractAddress);
    const client = getUnbatchedClient(chainId);

    // arbitrationCost
    const result = await readUntrustedContractOr<bigint>(
      ZERO,
      () =>
        client.readContract({
          ...arbitrator,
          functionName: "arbitrationCost",
          blockNumber: BigInt(blockNumber),
          args: [extraData as `0x${string}`],
        }),
      (error) => {
        context.cache = false;
        context.log.error(
          `Error fetching arbitration cost details from arbitrator : ${contractAddress}, ${error}`
        );
      }
    );

    return result;
  }
);
