import { experimental_createEffect, S } from "envio";
import { getGTCRContract } from "../contracts";
import { getClient } from "../../client";
import { readContractOr } from "../readContractOr";

export const getRemovalChallengeBaseDeposit = experimental_createEffect(
  {
    name: "Classic-removalChallengeBaseDeposit",
    input: {
      contractAddress: S.string,
      chainId: S.number,
      blockNumber: S.number,
    },
    output: S.bigint,
    cache: true,
  },
  async ({ input, context }) => {
    const { contractAddress, chainId, blockNumber } = input;
    const gtcr = getGTCRContract(contractAddress);
    const client = getClient(chainId);

    const result = await readContractOr<bigint>(
      0n,
      () =>
        client.readContract({
          ...gtcr,
          functionName: "removalChallengeBaseDeposit",
          blockNumber: BigInt(blockNumber),
        }),
      (error) =>
        context.log.error(
          `Error fetching Classic removalChallengeBaseDeposit info:, ${error}`
        )
    );

    return result;
  }
);
