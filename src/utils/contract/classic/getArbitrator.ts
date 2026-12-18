import { contractRegistrations } from "generated";
import { getGTCRContract } from "../contracts";
import { getClient } from "../../client";
import { ZERO_ADDRESS } from "../..";
import { readContractOr } from "../readContractOr";

export const getArbitratorClassic = async ({
  input,
  context,
}: {
  input: { contractAddress: string; chainId: number; blockNumber: number };
  context: contractRegistrations;
}) => {
  const { contractAddress, chainId, blockNumber } = input;
  const gtcr = getGTCRContract(contractAddress);
  const client = getClient(chainId);

  // arbitrator
  const result = await readContractOr<`0x${string}`>(
    ZERO_ADDRESS,
    () =>
      client.readContract({
        ...gtcr,
        functionName: "arbitrator",
        blockNumber: BigInt(blockNumber),
      }),
    (error) =>
      context.log.error(
        `Error fetching arbitrator classic info: ${contractAddress}, ${error}`
      )
  );

  return result;
};
