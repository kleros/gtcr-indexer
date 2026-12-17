import { experimental_createEffect, S } from "envio";
import { tryFetchIpfsFile } from ".";

export const itemMetadataSchema = S.schema({
  columns: S.array(
    S.schema({
      label: S.string,
      description: S.string,
      isIdentifier: S.optional(S.boolean),
      type: S.string,
    })
  ),
  // Any JSON value. Items store objects (e.g. image lists), arrays and nulls
  // too; rejecting one would leave the whole item without properties or
  // search keys. An object or array is kept as {}: JSONValueToMaybeString
  // turns it into "-" either way. (Envio's S has no unknown or json schema.)
  values: S.record(
    S.union([
      S.string,
      S.number,
      S.boolean,
      S.bigint,
      S.schema(null),
      S.object(() => ({})),
    ])
  ),
});

export type ItemMetadata = S.Infer<typeof itemMetadataSchema>;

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

    try {
      return await tryFetchIpfsFile(ipfsHash, context, itemMetadataSchema);
    } catch (err) {
      if (err instanceof Error) {
        context.log.error(`Error fetching Item Metadata: ${err.message}`);
      }
      // Don't cache failures, so a later run fetches again.
      context.cache = false;
      return undefined;
    }
  }
);
