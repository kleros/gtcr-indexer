import { createPublicClient, fallback, http, PublicClient } from "viem";
import { chains } from "../constants";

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

const createClients = (batched: boolean) =>
  chains.reduce<Record<number, PublicClient>>((acc, chain) => {
    acc[chain.id] = createPublicClient({
      chain,
      // TODO: provide more RPC's
      transport: fallback(
        RPCS[chain.id].map((rpc) =>
          http(rpc, { batch: batched && { batchSize } })
        ),
        {
          retryCount: 7,
          retryDelay: 500,
        }
      ),
      ccipRead: false,
      batch: {
        multicall: batched,
      },
    });
    return acc;
  }, {});

const clients = createClients(true);
const unbatchedClients = createClients(false);

export const getClient = (chainId: number) => {
  return clients[chainId];
};

/** For contracts that lists do not control, such as arbitrators: none of their reads shares a request with another read. */
export const getUnbatchedClient = (chainId: number) => {
  return unbatchedClients[chainId];
};
