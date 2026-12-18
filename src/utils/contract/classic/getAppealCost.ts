import { experimental_createEffect, S } from "envio";
import { getArbitratorContract } from "../contracts";
import { getUnbatchedClient } from "../../client";
import { fitsCacheKey } from "../../fitsCacheKey";
import { ZERO } from "../..";
import { readUntrustedContractOr } from "../readContractOr";

export const getAppealCost = experimental_createEffect(
  {
    name: "Classic-appealCost",
    input: {
      contractAddress: S.string,
      chainId: S.number,
      blockNumber: S.number,
      disputeID: S.bigint,
      arbitratorExtraData: S.string,
    },
    output: S.bigint,
    cache: true,
  },
  async ({ input, context }) => {
    const {
      contractAddress,
      chainId,
      blockNumber,
      arbitratorExtraData,
      disputeID,
    } = input;
    if (!fitsCacheKey(arbitratorExtraData)) context.cache = false;
    const contract = getArbitratorContract(contractAddress);
    const client = getUnbatchedClient(chainId);

    // appealCost
    const result = await readUntrustedContractOr<bigint>(
      ZERO,
      () =>
        client.readContract({
          ...contract,
          functionName: "appealCost",
          blockNumber: BigInt(blockNumber),
          args: [disputeID, arbitratorExtraData as `0x${string}`],
        }),
      (error) => {
        context.cache = false;
        context.log.error(
          `Error fetching Classic appealCost: ${arbitratorExtraData}-${disputeID}, ${error}`
        );
      }
    );

    return result;
  }
);
