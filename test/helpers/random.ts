export const seededRandom = (seed: number) => {
  let state = seed;
  const next = () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 2 ** 32;
  };
  const integer = (min: number, max: number) =>
    min + Math.floor(next() * (max - min + 1));
  const pick = <T>(choices: readonly T[]): T =>
    choices[integer(0, choices.length - 1)];
  const text = (length: number, alphabet: string) => {
    const characters = [...alphabet];
    return Array.from({ length }, () => pick(characters)).join("");
  };
  return { integer, pick, text, chance: (odds: number) => next() < odds };
};

export type Random = ReturnType<typeof seededRandom>;
