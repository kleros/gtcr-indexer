import http from "http";
import { AddressInfo } from "net";
import {
  Abi,
  decodeFunctionData,
  encodeFunctionResult,
  Hex,
  multicall3Abi,
} from "viem";
import { abi as lightAbi } from "../../abis/LightGeneralizedTCR";

type Reads = Record<string, (args: readonly unknown[]) => unknown>;
type RpcCall = { id: number; method: string; params: [{ data: Hex }] };
type Outage = (
  batch: RpcCall[]
) => { status: number; body: string } | undefined;

export const chain = {
  reads: {} as Reads,
  outage: (() => undefined) as Outage,
  batchSizes: [] as number[],
  files: {} as Record<string, unknown>,
};

export const resetChain = () => {
  chain.reads = {};
  chain.outage = () => undefined;
  chain.batchSizes = [];
  chain.files = {};
};

const runRead = (data: Hex): { success: boolean; returnData: Hex } => {
  const abi = lightAbi as Abi;
  const { functionName, args } = decodeFunctionData({ abi, data });
  const read = chain.reads[functionName];
  if (!read) return { success: false, returnData: "0x" };
  const result = read(args ?? []);
  return {
    success: true,
    returnData: encodeFunctionResult({ abi, functionName, result }),
  };
};

const answer = ({ id, params }: RpcCall) => {
  const { args } = decodeFunctionData({
    abi: multicall3Abi,
    data: params[0].data,
  });
  const result = encodeFunctionResult({
    abi: multicall3Abi,
    functionName: "aggregate3",
    result: args[0].map(({ callData }) => runRead(callData)),
  });
  return { jsonrpc: "2.0", id, result };
};

const server = http.createServer((req, res) => {
  if (req.method === "GET") {
    const file = chain.files[(req.url ?? "").replace("/ipfs/", "")];
    res.statusCode = file ? 200 : 404;
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify(file ?? {}));
    return;
  }
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => {
    const batch: RpcCall[] = JSON.parse(body);
    chain.batchSizes.push(batch.length);
    const outage = chain.outage(batch);
    res.statusCode = outage?.status ?? 200;
    res.setHeader("content-type", "application/json");
    res.end(outage?.body ?? JSON.stringify(batch.map(answer)));
  });
});

server.listen(0);
server.unref();
const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

process.env.ENVIO_GNOSIS_RPC_URL = url;
process.env.ENVIO_GNOSIS_FALLBACK_RPC_URL = url;
process.env.ENVIO_RPC_BATCH_SIZE = "3";
process.env.ENVIO_KLEROS_CDN_LINK = `${url}/ipfs`;
