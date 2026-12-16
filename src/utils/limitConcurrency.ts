export const limitConcurrency = (limit: number) => {
  let free = limit;
  const waiting: (() => void)[] = [];

  return async <T>(run: () => Promise<T>): Promise<T> => {
    if (free > 0) free--;
    else await new Promise<void>((resolve) => waiting.push(resolve));
    try {
      return await run();
    } finally {
      const startNext = waiting.shift();
      if (startNext) startNext();
      else free++;
    }
  };
};
