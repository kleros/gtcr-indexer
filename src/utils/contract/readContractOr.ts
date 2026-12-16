import {
  BaseError,
  ContractFunctionRevertedError,
  ContractFunctionZeroDataError,
  ExecutionRevertedError,
} from "viem";

const RETRY_DELAYS_MS = [1000, 2000, 4000];

const INVALID_DATA_ERROR =
  /^(Abi|InvalidAddress|IntegerOutOfRange|PositionOutOfBounds|SizeOverflow)/;

const isContractRejection = (error: unknown): boolean =>
  error instanceof BaseError &&
  error.walk((cause) => {
    if (cause instanceof ContractFunctionRevertedError) {
      // viem also wraps JSON-RPC internal errors (-32603) in this class:
      // https://github.com/wevm/viem/blob/viem%402.33.0/src/utils/errors/getContractError.ts
      return /^0x|revert/i.test(cause.raw ?? cause.reason ?? "");
    }
    return (
      cause instanceof ContractFunctionZeroDataError ||
      cause instanceof ExecutionRevertedError ||
      INVALID_DATA_ERROR.test((cause as Error).name)
    );
  }) !== null;

export async function readContractOr<T>(
  fallback: T,
  read: () => Promise<T>,
  onRejection: (error: unknown) => void
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await read();
    } catch (error) {
      if (isContractRejection(error)) {
        onRejection(error);
        return fallback;
      }
      if (attempt === RETRY_DELAYS_MS.length) throw error;
      await new Promise((resolve) =>
        setTimeout(resolve, RETRY_DELAYS_MS[attempt])
      );
    }
  }
}
