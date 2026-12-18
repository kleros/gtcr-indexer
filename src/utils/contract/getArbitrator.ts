import { contractRegistrations } from "generated";
import { ZERO_ADDRESS } from "..";
import { getClient } from "../client";
import { getLGTCRContract } from "./contracts";
import { readContractOr } from "./readContractOr";

export const getArbitrator = async ({
  input,
  context,
}: {
  input: { contractAddress: string; chainId: number; blockNumber: number };
  context: contractRegistrations;
}) => {
  const { contractAddress, chainId, blockNumber } = input;
  const lgtcr = getLGTCRContract(contractAddress);
  const client = getClient(chainId);

  // arbitrator
  const result = await readContractOr<`0x${string}`>(
    ZERO_ADDRESS,
    () =>
      client.readContract({
        ...lgtcr,
        functionName: "arbitrator",
        blockNumber: BigInt(blockNumber),
      }),
    (error) =>
      context.log.error(
        `Error fetching arbitrator info: ${contractAddress}, ${error}`
      )
  );

  return result;
};
