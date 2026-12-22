import { LightGeneralizedTCR, LItem } from "generated";
import { extractPath, ONE, ZERO, ZERO_ADDRESS } from "../../utils";
import { fetchItemData } from "../../utils/ipfs/fetchItemData";
import {
  recordMissingItemMetadata,
  sweepMissingItemMetadata,
  withItemMetadata,
} from "../helpers/itemMetadata";

// We assume this is an item added via addItemDirectly and care
// only about saving the item json data.
// If it was emitted via addItem, all the missing/wrong data regarding
// things like submission time, arbitrator and deposit will be set in
// handleRequestSubmitted.
LightGeneralizedTCR.NewItem.handlerWithLoader({
  loader: async ({ event, context }) => {
    const ipfsHash = extractPath(event.params._data);

    const graphItemID =
      event.params._itemID + "@" + event.srcAddress.toLowerCase();

    const [registry, removedItem, itemMetadata] = await Promise.all([
      context.LRegistry.get(event.srcAddress.toLowerCase()),
      context.LItem.get(graphItemID),
      context.effect(fetchItemData, { ipfsHash }),
      // Alongside, so this item's file doesn't wait for the sweep's. If the
      // sweep retries this same item, what is saved below replaces its result.
      sweepMissingItemMetadata(
        event.chainId,
        event.block.number,
        event.block.timestamp,
        context
      ),
    ]);

    if (!registry) {
      context.log.error(`LRegistry ${event.srcAddress} not found`);
      return;
    }

    if (removedItem) {
      context.LRegistry.set({
        ...registry,
        numberOfAbsent: registry.numberOfAbsent - ONE,
      });
    }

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
