import { experimental_createEffect, S } from "envio";
import { fitsCacheKey } from "../fitsCacheKey";
import {
  isRecord,
  keepUsableFields,
  tryFetchIpfsFile,
  withStorableKeys,
} from ".";

const itemMetadataSchema = S.schema({
  columns: S.array(
    S.schema({
      label: S.optional(S.string),
      description: S.optional(S.string),
      isIdentifier: S.optional(S.boolean),
      type: S.optional(S.string),
    })
  ),
  values: S.record(S.union([S.string, S.number, S.boolean, S.bigint])),
});

const isUsableInColumn = (value: unknown, key: string) =>
  typeof value === (key === "isIdentifier" ? "boolean" : "string");

const isUsableValue = (value: unknown) =>
  ["string", "boolean"].includes(typeof value) || Number.isFinite(value);

const withUsableFields = (item: unknown) => {
  const file = withStorableKeys(item);
  return isRecord(file)
    ? {
        columns: Array.isArray(file.columns)
          ? file.columns
              .filter(isRecord)
              .map((column) => keepUsableFields(column, isUsableInColumn))
          : undefined,
        values: keepUsableFields(file.values, isUsableValue),
      }
    : file;
};

/**
 * Fetches Item's data from ipfs uri provided
 * @param ipfsHash CID of the ipfs file
 * @example uri https://ipfs.io/ipfs/QmS6iwbxLzCUZuMiRxjpbeAuZUU4BkfXaf6knvXVKJtMK4/item.json
 */
export const fetchItemData = experimental_createEffect(
  {
    name: "fetchItemData",
    input: {
      ipfsHash: S.string,
    },
    output: S.optional(itemMetadataSchema),
    cache: true,
  },
  async ({ input, context }) => {
    const { ipfsHash } = input;
    if (!fitsCacheKey(ipfsHash)) context.cache = false;

    try {
      const metadata = await tryFetchIpfsFile(ipfsHash, context);

      const parsed = S.parseOrThrow(
        withUsableFields(metadata),
        itemMetadataSchema
      );

      return parsed;
    } catch (err) {
      if (err instanceof Error) {
        context.log.warn(`Unusable item file ${ipfsHash}: ${err.message}`);
      }
      context.cache = false;
      return undefined;
    }
  }
);
