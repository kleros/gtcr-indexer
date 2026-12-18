const MAX_TEXT_BYTES = 2_000;

export const fitsCacheKey = (text: string) =>
  !text.includes("\u0000") && Buffer.byteLength(text) <= MAX_TEXT_BYTES;
