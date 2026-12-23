import http, { IncomingMessage, RequestOptions, ServerResponse } from "http";
import https from "https";
import { AddressInfo } from "net";
import {
  Abi,
  AbiFunction,
  decodeFunctionData,
  encodeFunctionResult,
  Hex,
  multicall3Abi,
  toFunctionSelector,
} from "viem";
import { abi as arbitratorAbi } from "../../abis/IArbitrator";
import { abi as classicAbi } from "../../abis/GeneralizedTCR";
import { abi as lightAbi } from "../../abis/LightGeneralizedTCR";

export type RpcError = { code: number; message: string };
export type Gateway = "first" | "backup";
export type Serve = (res: ServerResponse, gateway: Gateway) => void;

type Reads = Record<
  string,
  (args: readonly unknown[], block: bigint) => unknown
>;
export type RpcCall = {
  id: number;
  method: string;
  params: [{ to: Hex; data: Hex }, string?];
};
type Outage = (
  batch: RpcCall[]
) => { status: number; body: string } | { answers: unknown[] } | undefined;

type CallResult = { success: boolean; returnData: Hex } | { error: RpcError };

class ReadFailure {
  constructor(readonly result: CallResult) {}
}

export const revertsWith = (returnData: Hex) =>
  new ReadFailure({ success: false, returnData });
export const returnsNothing = () =>
  new ReadFailure({ success: true, returnData: "0x" });
export const failsWholeCall = (code: number, message: string) =>
  new ReadFailure({ error: { code, message } });

export const chain = {
  reads: {} as Reads,
  outage: (() => undefined) as Outage,
  batchSizes: [] as number[],
  files: {} as Record<string, unknown>,
  lookups: [] as string[],
};

export const resetChain = () => {
  chain.reads = {};
  chain.outage = () => undefined;
  chain.batchSizes = [];
  chain.files = {};
  chain.lookups = [];
};

const abi: Abi = [
  ...(lightAbi as Abi),
  ...(arbitratorAbi as Abi),
  // Last, so the Light version answers for a function that both lists have.
  ...(classicAbi as Abi),
];
const selectors = new Set(
  abi
    .filter((entry): entry is AbiFunction => entry.type === "function")
    .map((entry) => toFunctionSelector(entry))
);
const aggregate3 = toFunctionSelector(
  multicall3Abi.find((entry) => entry.name === "aggregate3") as AbiFunction
);

const runRead = (data: Hex, block: bigint): CallResult => {
  if (!selectors.has(data.slice(0, 10) as Hex)) {
    return { success: false, returnData: "0x" };
  }
  const { functionName, args } = decodeFunctionData({ abi, data });
  const read = chain.reads[functionName];
  if (!read) return { success: false, returnData: "0x" };
  const result = read(args ?? [], block);
  if (result instanceof ReadFailure) return result.result;
  return {
    success: true,
    returnData: encodeFunctionResult({ abi, functionName, result }),
  };
};

const runMulticall = (data: Hex, block: bigint): CallResult => {
  const { args } = decodeFunctionData({ abi: multicall3Abi, data });
  const calls = args[0] as readonly { callData: Hex }[];
  const result: { success: boolean; returnData: Hex }[] = [];
  for (const { callData } of calls) {
    const answered = runRead(callData, block);
    if ("error" in answered) return answered;
    result.push(answered);
  }
  return {
    success: true,
    returnData: encodeFunctionResult({
      abi: multicall3Abi,
      functionName: "aggregate3",
      result,
    }),
  };
};

const toBlock = (blockNumber: string | undefined) =>
  blockNumber?.startsWith("0x")
    ? BigInt(blockNumber)
    : BigInt(Number.MAX_SAFE_INTEGER);

export const answer = ({ id, method, params }: RpcCall) => {
  if (method !== "eth_call") {
    const error = { code: -32601, message: `${method} is not supported` };
    return { jsonrpc: "2.0", id, error };
  }
  const [{ data }, blockNumber] = params;
  const run = data.startsWith(aggregate3) ? runMulticall : runRead;
  const called = run(data, toBlock(blockNumber));
  if ("error" in called) return { jsonrpc: "2.0", id, error: called.error };
  if (!called.success) {
    const error = {
      code: 3,
      message: "execution reverted",
      data: called.returnData,
    };
    return { jsonrpc: "2.0", id, error };
  }
  return { jsonrpc: "2.0", id, result: called.returnData };
};

const serveFile = (req: IncomingMessage, res: ServerResponse) => {
  const path = req.url ?? "";
  const gateway = path.startsWith("/backup/") ? "backup" : "first";
  const file = chain.files[path.replace(/^(\/backup)?\/ipfs\//, "")];
  if (typeof file === "function") {
    (file as Serve)(res, gateway);
    return;
  }
  res.statusCode = file ? 200 : 404;
  res.setHeader("content-type", "application/json");
  res.end(JSON.stringify(file ?? {}));
};

const serveRpc = (req: IncomingMessage, res: ServerResponse) => {
  let body = "";
  req.on("data", (chunk) => (body += chunk));
  req.on("end", () => {
    const sent: RpcCall | RpcCall[] = JSON.parse(body);
    const batch = Array.isArray(sent) ? sent : [sent];
    chain.batchSizes.push(batch.length);
    const outage = chain.outage(batch);
    res.setHeader("content-type", "application/json");
    if (outage && "status" in outage) {
      res.statusCode = outage.status;
      res.end(outage.body);
      return;
    }
    const answers = outage?.answers ?? batch.map(answer);
    res.end(JSON.stringify(Array.isArray(sent) ? answers : answers[0]));
  });
};

const server = http.createServer((req, res) => {
  if (req.url?.startsWith("/lookup")) {
    chain.lookups.push(req.url);
    res.setHeader("content-type", "application/json");
    res.end(JSON.stringify({ data: "0x" }));
  } else if (req.method === "GET") {
    serveFile(req, res);
  } else {
    serveRpc(req, res);
  }
});

server.listen(0);
server.unref();
const { port } = server.address() as AddressInfo;
const url = `http://127.0.0.1:${port}`;

export const lookupUrl = `${url}/lookup/{sender}/{data}`;

Object.assign(https, {
  request: (
    options: RequestOptions,
    onResponse?: (res: IncomingMessage) => void
  ) => {
    const host = options.hostname ?? options.host;
    if (host !== "backup.example") {
      throw new Error(`Tests must not call ${host}`);
    }
    return http.request(
      {
        ...options,
        protocol: "http:",
        host: "127.0.0.1",
        hostname: "127.0.0.1",
        port,
        path: `/backup${options.path}`,
        agent: undefined,
      },
      onResponse
    );
  },
});

for (const name of [
  "GNOSIS",
  "GNOSIS_FALLBACK",
  "MAINNET",
  "MAINNET_FALLBACK",
  "SEPOLIA",
]) {
  process.env[`ENVIO_${name}_RPC_URL`] = url;
}
process.env.ENVIO_RPC_BATCH_SIZE = "3";
process.env.ENVIO_KLEROS_CDN_LINK = `${url}/ipfs`;
process.env.ENVIO_IPFS_FALLBACK_GATEWAYS = "https://backup.example/ipfs";
process.env.LOG_LEVEL ??= "fatal";
