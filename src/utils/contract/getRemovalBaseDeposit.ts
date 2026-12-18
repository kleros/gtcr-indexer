import { getClient } from "../client";
import { getGTCRContract, getLGTCRContract } from "./contracts";
import { experimental_createEffect, S } from "envio";
import { readContractOr } from "./readContractOr";

export const getRemovalBaseDeposit = experimental_createEffect(
  {
    name: "removalBaseDeposit",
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
          functionName: "removalBaseDeposit",
          blockNumber: BigInt(blockNumber),
        }),
      (error) =>
        context.log.error(`Error fetching removalBaseDeposit info:, ${error}`)
    );

    return result;
  }
);
