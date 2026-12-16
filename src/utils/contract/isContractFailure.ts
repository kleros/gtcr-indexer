import {
  AbiEncodingBytesSizeMismatchError,
  BaseError,
  ContractFunctionExecutionError,
  ExecutionRevertedError,
  HttpRequestError,
  IntegerOutOfRangeError,
  InvalidAddressError,
  RpcRequestError,
  TimeoutError,
  UnknownRpcError,
} from "viem";

const EVM_FAILURE =
  /revert|vm execution error|out ?of ?gas|opcode|bad ?instruction|invalid ?jump|stack ?(underflow|overflow|limit)|gas uint64 overflow|return ?data out ?of ?bounds|out ?of ?offset|write protection|static ?call|call ?(depth|too ?deep)|precompile/i;

const ANSWER_TOO_LARGE =
  /returndata\.limit|response (is |was )?too (big|large)|MaxBatchResponseBodySize/i;

const GATEWAY_TIMEOUT_STATUSES = [504, 524];

const EXECUTION_TIMEOUT = /time(d|-|\s)*out|deadline exceeded/i;

export class ContractTimeoutError extends BaseError {
  constructor(cause: BaseError) {
    super("The contract is too slow: the RPC answered other calls in time.", {
      details: cause.details || cause.shortMessage,
    });
  }
}

export class RpcFailure extends Error {
  constructor(readonly cause: unknown) {
    super(String(cause));
  }
}

export const isSlowContract = (error: unknown): boolean =>
  error instanceof BaseError &&
  error.walk((cause) => cause instanceof ContractTimeoutError) !== null;

export const isTimeout = (error: unknown): error is BaseError =>
  error instanceof BaseError &&
  error.walk(
    (cause) =>
      cause instanceof TimeoutError ||
      (cause instanceof HttpRequestError &&
        GATEWAY_TIMEOUT_STATUSES.includes(cause.status ?? 0)) ||
      (cause instanceof RpcRequestError &&
        EXECUTION_TIMEOUT.test(cause.details))
  ) !== null;

const isFailedExecution = (cause: unknown) =>
  cause instanceof ExecutionRevertedError ||
  cause instanceof ContractTimeoutError ||
  (cause instanceof RpcRequestError &&
    (EVM_FAILURE.test(cause.details) || ANSWER_TOO_LARGE.test(cause.details)));

const isUnusableArgument = (cause: unknown) =>
  cause instanceof AbiEncodingBytesSizeMismatchError ||
  cause instanceof IntegerOutOfRangeError ||
  cause instanceof InvalidAddressError;

export const isFailedCall = (error: unknown): boolean =>
  error instanceof BaseError &&
  error.walk(
    (cause) => isFailedExecution(cause) || isUnusableArgument(cause)
  ) !== null;

const isBatchWithoutAnswers = (error: unknown) =>
  error instanceof BaseError &&
  error.walk((cause) => cause instanceof UnknownRpcError) !== null;

export const mayComeFromAnotherRead = (error: unknown): boolean =>
  isFailedCall(error) || isTimeout(error) || isBatchWithoutAnswers(error);

export const isContractFailure = (error: unknown): boolean =>
  error instanceof ContractFunctionExecutionError
    ? !(error.cause instanceof RpcFailure)
    : isFailedCall(error);
