import { experimental_createEffect, S } from "envio";
import { tryFetchIpfsFile } from ".";

const itemMetadataSchema = S.schema({
  columns: S.array(
    S.schema({
      label: S.string,
      description: S.string,
      isIdentifier: S.optional(S.boolean),
      type: S.string,
    })
  ),
  values: S.record(
    S.union([S.string, S.number, S.boolean, S.bigint, S.array, S.object])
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
  ({ input, context }) =>
    tryFetchIpfsFile(input.ipfsHash, context, itemMetadataSchema)
);
