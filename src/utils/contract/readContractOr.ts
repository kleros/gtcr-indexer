import {
  BaseError,
  ContractFunctionRevertedError,
  ExecutionRevertedError,
} from "viem";

const isRevert = (error: unknown) =>
  error instanceof BaseError &&
  error.walk(
    (cause) =>
      cause instanceof ContractFunctionRevertedError ||
      cause instanceof ExecutionRevertedError
  ) !== null;

/** Returns the fallback when the contract reverts; any other error stops the indexer. */
export const readContractOr = async <T>(
  fallback: T,
  read: () => Promise<T>,
  onRevert: (error: unknown) => void
): Promise<T> => {
  try {
    return await read();
  } catch (error) {
    if (!isRevert(error)) throw error;
    onRevert(error);
    return fallback;
  }
};

/** Returns the fallback on any error. For contracts that lists do not control, read through getUnbatchedClient. */
export const readUntrustedContractOr = async <T>(
  fallback: T,
  read: () => Promise<T>,
  onError: (error: unknown) => void
): Promise<T> => {
  try {
    return await read();
  } catch (error) {
    onError(error);
    return fallback;
  }
};
