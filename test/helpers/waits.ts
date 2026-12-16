const realSetTimeout = globalThis.setTimeout;
const SPEED_UP = 1000;

const limitsRequest = (ms: number) =>
  (ms > 8_000 && ms <= 10_000) || (ms > 20_000 && ms <= 30_000);

export const speedUpRetryWaits = () => {
  const fast = (run: () => void, ms = 0, ...args: []) =>
    realSetTimeout(run, limitsRequest(ms) ? ms : ms / SPEED_UP, ...args);
  globalThis.setTimeout = Object.assign(fast, {
    __promisify__: realSetTimeout.__promisify__,
  });
};

export const restoreWaits = () => {
  globalThis.setTimeout = realSetTimeout;
};

export const realWait = (ms: number) =>
  new Promise<void>((resolve) => realSetTimeout(resolve, ms));
