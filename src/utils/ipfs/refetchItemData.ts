import { experimental_createEffect, S } from "envio";
import { tryFetchIpfsFile } from ".";
import { itemMetadataSchema } from "./fetchItemData";

/**
 * Fetches an item's metadata again for an item whose first fetch, at NewItem,
 * failed. It is a separate effect because fetchItemData caches its failures:
 * calling it again with the same CID would return the cached null.
 *
 * Successes are cached, so a resync with a saved cache reuses them. Failures
 * are not, so the next attempt goes back to the gateways.
 */
export const refetchItemData = experimental_createEffect(
  {
    name: "refetchItemData",
    input: {
      ipfsHash: S.string,
    },
    output: S.optional(itemMetadataSchema),
    cache: true,
  },
  async ({ input, context }) => {
    try {
      const metadata = await tryFetchIpfsFile(input.ipfsHash, context);
      return S.parseOrThrow(metadata, itemMetadataSchema);
    } catch (err) {
      if (err instanceof Error) {
        context.log.error(`Error refetching Item Metadata: ${err.message}`);
      }
      context.cache = false;
      return undefined;
    }
  }
);
