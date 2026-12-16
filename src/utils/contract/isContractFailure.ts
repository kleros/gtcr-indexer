import {
  AbiEncodingBytesSizeMismatchError,
  BaseError,
  CallExecutionError,
  ContractFunctionExecutionError,
  ContractFunctionRevertedError,
  ExecutionRevertedError,
  IntegerOutOfRangeError,
  InvalidAddressError,
  RpcRequestError,
  TimeoutError,
} from "viem";

const EVM_FAILURE =
  /revert|vm execution error|out ?of ?gas|opcode|bad ?instruction|invalid ?jump|stack ?(underflow|overflow|limit)|gas uint64 overflow|return ?data out ?of ?bounds|out ?of ?offset|write protection|static ?call|call ?(depth|too ?deep)|precompile/i;

const EXECUTION_TIMEOUT = /time(d|-|\s)*out|deadline exceeded/i;

export class ContractTimeoutError extends BaseError {
  constructor(cause: BaseError) {
    super("The contract is too slow: the RPC answered other calls in time.", {
      cause,
    });
  }
}

export const isTimeout = (error: unknown): error is BaseError =>
  error instanceof BaseError &&
  error.walk(
    (cause) =>
      cause instanceof TimeoutError ||
      (cause instanceof RpcRequestError &&
        EXECUTION_TIMEOUT.test(cause.details))
  ) !== null;

const isUnreadableAnswer = (error: BaseError) =>
  error instanceof ContractFunctionExecutionError &&
  !(error.cause instanceof CallExecutionError) &&
  !(error.cause instanceof ContractFunctionRevertedError);

const isFailedExecution = (cause: unknown) => {
  if (cause instanceof ContractFunctionRevertedError) {
    // viem also wraps JSON-RPC internal errors (-32603) in this class:
    // https://github.com/wevm/viem/blob/viem%402.33.0/src/utils/errors/getContractError.ts
    return (
      cause.raw?.startsWith("0x") || EVM_FAILURE.test(cause.reason ?? "")
    );
  }
  if (cause instanceof RpcRequestError) return EVM_FAILURE.test(cause.details);
  return (
    cause instanceof ExecutionRevertedError ||
    cause instanceof ContractTimeoutError
  );
};

const isUnusableArgument = (cause: unknown) =>
  cause instanceof AbiEncodingBytesSizeMismatchError ||
  cause instanceof IntegerOutOfRangeError ||
  cause instanceof InvalidAddressError;

export const isContractFailure = (error: unknown): boolean =>
  error instanceof BaseError &&
  (isUnreadableAnswer(error) ||
    error.walk(
      (cause) => isFailedExecution(cause) || isUnusableArgument(cause)
    ) !== null);
