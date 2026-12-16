import { Effect, Logger } from "envio";

type Runnable<Input, Output> = {
  handler: (args: {
    input: Input;
    context: { log: Logger; cache: boolean };
  }) => Promise<Output>;
};

const ignore = () => {};
const log: Logger = {
  debug: ignore,
  info: ignore,
  warn: ignore,
  error: ignore,
};

export const runEffect = async <Input, Output>(
  effect: Effect<Input, Output>,
  input: Input
) => {
  const context = { log, cache: true };
  const output = await (
    effect as unknown as Runnable<Input, Output>
  ).handler({ input, context });
  return { output, cached: context.cache };
};
