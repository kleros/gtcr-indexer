import {
  BaseError,
  CallExecutionError,
  CallParameters,
  Client,
  createClient,
  fallback,
  http,
  publicActions,
  PublicClient,
} from "viem";
import { call } from "viem/actions";
import { chains } from "../constants";
import { isContractFailure } from "./contract/isContractFailure";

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

const clients = chains.reduce<Record<number, PublicClient>>((acc, chain) => {
  const options = {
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
  } as const;
  const oneReadPerMulticall = createClient({
    ...options,
    batch: { multicall: { batchSize: 1 } },
  });

  acc[chain.id] = createClient({ ...options, batch: { multicall: true } })
    .extend((client) => ({
      call: async (args: CallParameters) => {
        try {
          return await callOrThrow(client, args);
        } catch (error) {
          if (!isContractFailure(error)) throw error;
          return callOrThrow(oneReadPerMulticall, args);
        }
      },
    }))
    .extend(publicActions);
  return acc;
}, {});

export const getClient = (chainId: number) => {
  return clients[chainId];
};
