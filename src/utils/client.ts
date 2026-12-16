import {
  Address,
  BaseError,
  CallExecutionError,
  CallParameters,
  Client,
  createClient,
  encodeFunctionData,
  fallback,
  http,
  multicall3Abi,
  parseAbi,
  publicActions,
  PublicClient,
  zeroAddress,
} from "viem";
import { call } from "viem/actions";
import { chains } from "../constants";
import {
  ContractTimeoutError,
  isFailedCall,
  isTimeout,
  mayComeFromAnotherRead,
  RpcFailure,
} from "./contract/isContractFailure";
import { limitConcurrency } from "./limitConcurrency";

const RPCS = {
  1: [
    process.env.ENVIO_MAINNET_RPC_URL,
    process.env.ENVIO_MAINNET_FALLBACK_RPC_URL,
  ],
  100: [
    process.env.ENVIO_GNOSIS_RPC_URL,
    process.env.ENVIO_GNOSIS_FALLBACK_RPC_URL,
  ],
  11155111: [process.env.ENVIO_SEPOLIA_RPC_URL],
};

const BALANCE_ABI = parseAbi([
  "function getEthBalance(address) view returns (uint256)",
]);

const balanceRead = (
  multicall3: Address,
  { to, blockNumber }: CallParameters
): CallParameters => ({
  to: multicall3,
  data: encodeFunctionData({
    abi: multicall3Abi,
    functionName: "aggregate3",
    args: [
      [
        {
          target: multicall3,
          allowFailure: true,
          callData: encodeFunctionData({
            abi: BALANCE_ABI,
            functionName: "getEthBalance",
            args: [to ?? zeroAddress],
          }),
        },
      ],
    ],
  }),
  blockNumber,
});

const batchSize = Number(process.env.ENVIO_RPC_BATCH_SIZE) || undefined;

const callOrThrow = async (client: Client, args: CallParameters) => {
  const answer = await call(client, args);
  if (answer.data === null) {
    throw new CallExecutionError(
      new BaseError("The RPC answered the call with null."),
      args
    );
  }
  return answer;
};

const SINGLE_READ_DELAYS_MS = [500, 1000, 2000, 4000];
const whenSingleReadIsFree = limitConcurrency(100);

const readAlone = async (
  client: Client,
  readTrustedState: CallParameters,
  args: CallParameters
) => {
  let timeouts = 0;
  for (let attempt = 0; ; attempt++) {
    try {
      return await whenSingleReadIsFree(() => callOrThrow(client, args));
    } catch (error) {
      if (isFailedCall(error)) throw error;
      if (isTimeout(error)) {
        await whenSingleReadIsFree(() => callOrThrow(client, readTrustedState));
        timeouts++;
        if (timeouts > SINGLE_READ_DELAYS_MS.length) {
          throw new ContractTimeoutError(error);
        }
      }
      if (attempt === SINGLE_READ_DELAYS_MS.length) throw error;
      await new Promise((resolve) =>
        setTimeout(resolve, SINGLE_READ_DELAYS_MS[attempt])
      );
    }
  }
};

const clients = chains.reduce<Record<number, PublicClient>>((acc, chain) => {
  const oneReadPerRequest = createClient({
    chain,
    transport: fallback(
      RPCS[chain.id].map((rpc) => http(rpc)),
      { retryCount: 0 }
    ),
    ccipRead: false,
    batch: { multicall: { batchSize: 1 } },
  });

  acc[chain.id] = createClient({
    chain,
    // TODO: provide more RPC's
    transport: fallback(
      RPCS[chain.id].map((rpc) => http(rpc, { batch: { batchSize } })),
      {
        retryCount: 7,
        retryDelay: 500,
      }
    ),
    ccipRead: false,
    batch: { multicall: true },
  })
    .extend((client) => ({
      call: async (args: CallParameters) => {
        try {
          return await callOrThrow(client, args).catch((error) => {
            if (!mayComeFromAnotherRead(error)) throw error;
            return readAlone(
              oneReadPerRequest,
              balanceRead(chain.contracts.multicall3.address, args),
              args
            );
          });
        } catch (error) {
          throw isFailedCall(error) ? error : new RpcFailure(error);
        }
      },
    }))
    .extend(publicActions);
  return acc;
}, {});

export const getClient = (chainId: number) => {
  return clients[chainId];
};
