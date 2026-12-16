import { isContractFailure } from "./isContractFailure";

const RETRY_DELAYS_MS = [1000, 2000, 4000];

export async function readContractOr<T>(
  fallback: T,
  read: () => Promise<T>,
  onRejection: (error: unknown) => void
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await read();
    } catch (error) {
      if (isContractFailure(error)) {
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
