import { getClient } from "../client";
import { getLGTCRContract } from "./contracts";
import { experimental_createEffect, S } from "envio";
import { readContractOr } from "./readContractOr";

export const getSubmissionBaseDeposit = experimental_createEffect(
  {
    name: "submissionBaseDeposit",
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
    const lgtcr = getLGTCRContract(contractAddress);
    const client = getClient(chainId);

    const result = await readContractOr<bigint>(
      0n,
      () =>
        client.readContract({
          ...lgtcr,
          functionName: "submissionBaseDeposit",
          blockNumber: BigInt(blockNumber),
        }),
      (error) =>
        context.log.error(
          `Error fetching submissionBaseDeposit info:, ${error}`
        )
    );

    return result;
  }
);
