import { isContractFailure, isSlowContract } from "./isContractFailure";

const RETRY_DELAYS_MS = [1000, 2000, 4000];

async function readOr<T>(
  fallback: T,
  read: () => Promise<T>,
  onRejection: (error: unknown) => void,
  isRejection: (error: unknown) => boolean
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await read();
    } catch (error) {
      if (isRejection(error)) {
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

export const readContractOr = <T>(
  fallback: T,
  read: () => Promise<T>,
  onRejection: (error: unknown) => void
) =>
  readOr(
    fallback,
    read,
    onRejection,
    (error) => isContractFailure(error) && !isSlowContract(error)
  );

export const readUntrustedContractOr = <T>(
  fallback: T,
  read: () => Promise<T>,
  onRejection: (error: unknown) => void
) => readOr(fallback, read, onRejection, isContractFailure);
