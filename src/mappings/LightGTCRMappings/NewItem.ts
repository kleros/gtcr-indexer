import { LightGeneralizedTCR, LItem } from "generated";
import { extractPath, ZERO, ZERO_ADDRESS } from "../../utils";
import { fetchItemData } from "../../utils/ipfs/fetchItemData";
import {
  recordMissingItemMetadata,
  withItemMetadata,
} from "../helpers/itemMetadata";

// We assume this is an item added via addItemDirectly and care
// only about saving the item json data.
// If it was emitted via addItem, all the missing/wrong data regarding
// things like submission time, arbitrator and deposit will be set in
// handleRequestSubmitted.
//
// Accounting for items added or removed directly is done
// inside handleStatusUpdated.
LightGeneralizedTCR.NewItem.handlerWithLoader({
  loader: async ({ event, context }) => {
    const ipfsHash = extractPath(event.params._data);

    const [registry, itemMetadata] = await Promise.all([
      context.LRegistry.get(event.srcAddress.toLowerCase()),
      context.effect(fetchItemData, { ipfsHash }),
    ]);

    if (!registry) {
      context.log.error(`LRegistry ${event.srcAddress} not found`);
      return;
    }

    const graphItemID =
      event.params._itemID + "@" + event.srcAddress.toLowerCase();

    const item: LItem = {
      id: graphItemID,
      chainId: event.chainId,
      itemID: event.params._itemID,
      data: event.params._data,
      numberOfRequests: ZERO,
      registry_id: registry.id,
      registryAddress: event.srcAddress.toLowerCase(),
      disputed: false,
      status: "Absent",
      latestRequester: ZERO_ADDRESS,
      latestChallenger: ZERO_ADDRESS,
      latestRequestSubmissionTime: ZERO,
      latestRequestResolutionTime: ZERO,
      key0: undefined,
      key1: undefined,
      key2: undefined,
      key3: undefined,
      key4: undefined,
      keywords: event.srcAddress.toLowerCase(),
    };

    if (!itemMetadata) {
      context.LItem.set(item);
      // Fetched again later, so search can find the item.
      await recordMissingItemMetadata(item, event.block.number, context);
      return;
    }

    context.LItem.set(withItemMetadata(item, itemMetadata, context));
    // The contract emits NewItem again when an item added directly is added
    // again. An entry left from a failed first fetch must not be retried.
    if (await context.MissingItemMetadata.get(graphItemID)) {
      context.MissingItemMetadata.deleteUnsafe(graphItemID);
    }
  },
  handler: async ({ event, context, loaderReturn }) => {},
});
