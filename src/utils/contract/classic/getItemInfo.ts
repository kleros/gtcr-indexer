import { experimental_createEffect, S } from "envio";
import { getGTCRContract } from "../contracts";
import { getClient } from "../../client";
import { ZERO_ADDRESS } from "../..";
import { readContractOr } from "../readContractOr";

export const getItemInfo = experimental_createEffect(
  {
    name: "Classic-getItemInfo",
    input: {
      contractAddress: S.string,
      chainId: S.number,
      blockNumber: S.number,
      itemID: S.string,
    },
    output: {
      data: S.string,
      status: S.number,
      numberOfRequests: S.bigint,
    },
    cache: true,
  },
  async ({ input, context }) => {
    const { contractAddress, chainId, blockNumber, itemID } = input;
    const gtcr = getGTCRContract(contractAddress);
    const client = getClient(chainId);

    // data, status, numberOfRequests
    const results = await readContractOr<
      readonly [`0x${string}`, number, bigint]
    >(
      [ZERO_ADDRESS, 0, 0n],
      () =>
        client.readContract({
          ...gtcr,
          functionName: "getItemInfo",
          blockNumber: BigInt(blockNumber),
          args: [itemID as `0x${string}`],
        }),
      (error) =>
        context.log.error(
          `Error fetching Classic item info: ${itemID}, ${error}`
        )
    );

    const [data, status, numberOfRequests] = results;

    return { data, status, numberOfRequests } as const;
  }
);
