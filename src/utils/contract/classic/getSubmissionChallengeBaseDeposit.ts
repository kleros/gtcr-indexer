import { experimental_createEffect, S } from "envio";
import { getGTCRContract } from "../contracts";
import { getClient } from "../../client";
import { readContractOr } from "../readContractOr";

export const getSubmissionChallengeBaseDeposit = experimental_createEffect(
  {
    name: "Classic-submissionChallengeBaseDeposit",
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
          functionName: "submissionChallengeBaseDeposit",
          blockNumber: BigInt(blockNumber),
        }),
      (error) =>
        context.log.error(
          `Error fetching Classic submissionChallengeBaseDeposit info:, ${error}`
        )
    );

    return result;
  }
);
