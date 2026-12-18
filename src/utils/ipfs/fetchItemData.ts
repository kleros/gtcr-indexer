import { experimental_createEffect, S } from "envio";
import { fitsCacheKey } from "../fitsCacheKey";
import {
  isRecord,
  ITEM_REQUEST_TIMEOUT_MS,
  keepUsableFields,
  tryFetchIpfsFile,
  withStorableKeys,
} from ".";

// Any JSON value. An object or array is kept as {}: the mapping turns every
// non-scalar into "-" (JSONValueToMaybeString) or false (JSONValueToBool).
// (Envio's S has no unknown or json schema.)
const anyJsonValue = S.union([
  S.string,
  S.number,
  S.boolean,
  S.bigint,
  S.schema(null),
  S.object(() => ({})),
]);

// Only the shape is required: an array of columns. A column, field or value
// that is null, missing or of the wrong type must not leave the whole item
// without properties or search keys; the mapping turns such fields into "-".
export const itemMetadataSchema = S.schema({
  columns: S.array(
    S.nullable(
      S.schema({
        label: S.optional(anyJsonValue),
        description: S.optional(anyJsonValue),
        isIdentifier: S.optional(anyJsonValue),
        type: S.optional(anyJsonValue),
      })
    )
  ),
  values: S.optional(S.nullable(S.record(anyJsonValue))),
});

export type ItemMetadata = S.Infer<typeof itemMetadataSchema>;

const isObject = (value: unknown): value is Record<string, unknown> =>
  isRecord(value) && !Array.isArray(value);

const isJsonValue = (value: unknown) =>
  typeof value !== "number" || Number.isFinite(value);

const withStorableText = (fields: unknown) =>
  isObject(fields) ? keepUsableFields(fields, isJsonValue) : undefined;

const withStorableColumns = (item: unknown) => {
  const file = withStorableKeys(item);
  return isObject(file)
    ? {
        columns: Array.isArray(file.columns)
          ? file.columns.map((column) => withStorableText(column) ?? null)
          : file.columns,
        values: withStorableText(file.values),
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
    // Rejects null, so failures cached by older versions are fetched again.
    output: S.optional(itemMetadataSchema),
    cache: true,
  },
  async ({ input, context }) => {
    const { ipfsHash } = input;
    if (!fitsCacheKey(ipfsHash)) context.cache = false;

    try {
      return await tryFetchIpfsFile(ipfsHash, context, itemMetadataSchema, {
        timeoutMs: ITEM_REQUEST_TIMEOUT_MS,
        clean: withStorableColumns,
      });
    } catch (err) {
      if (err instanceof Error) {
        context.log.warn(`Unusable item file ${ipfsHash}: ${err.message}`);
      }
      // Don't cache failures, so a later run fetches again.
      context.cache = false;
      return undefined;
    }
  }
);
