import { getClient } from "../client";
import { getLGTCRContract } from "./contracts";
import { experimental_createEffect, S } from "envio";
import { readContractOr } from "./readContractOr";

export const getItemInfo = experimental_createEffect(
  {
    name: "getItemInfo",
    input: {
      contractAddress: S.string,
      chainId: S.number,
      blockNumber: S.number,
      itemID: S.string,
    },
    output: {
      status: S.number,
      numberOfRequests: S.bigint,
      sumDeposit: S.bigint,
    },
    cache: true,
  },
  async ({ input, context }) => {
    const { contractAddress, chainId, blockNumber, itemID } = input;
    const lgtcr = getLGTCRContract(contractAddress);
    const client = getClient(chainId);

    // status, numberOfRequests, sumDeposit
    const results = await readContractOr<readonly [number, bigint, bigint]>(
      [0, 0n, 0n],
      () =>
        client.readContract({
          ...lgtcr,
          functionName: "getItemInfo",
          blockNumber: BigInt(blockNumber),
          args: [itemID as `0x${string}`],
        }),
      (error) =>
        context.log.error(`Error fetching item info: ${itemID}, ${error}`)
    );

    const [status, numberOfRequests, sumDeposit] = results;

    return { status, numberOfRequests, sumDeposit } as const;
  }
);
