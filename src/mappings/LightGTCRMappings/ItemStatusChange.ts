import { LightGeneralizedTCR, LItem, LRequest } from "generated";
import {
  CHALLENGER_CODE,
  CLEARING_REQUESTED_CODE,
  getExtendedStatus,
  getFinalRuling,
  getStatus,
  NO_RULING_CODE,
  ONE,
  REGISTRATION_REQUESTED_CODE,
  REQUESTER_CODE,
} from "../../utils";
import { getItemInfo } from "../../utils/contract/getItemInfo";
import {
  refetchMissingItemMetadata,
  sweepMissingItemMetadata,
} from "../helpers/itemMetadata";
import { updateCounters } from "../helpers/updateCounters";
import { getRequestInfo } from "../../utils/contract/getRequestInfo";

LightGeneralizedTCR.ItemStatusChange.handlerWithLoader({
  loader: async ({ event, context }) => {
    // Light Curate's most frequent event drives the retries of items
    // registered without metadata. A failed fetch is handled inside; outside
    // the try below, a storage error stops the batch instead of being logged
    // and losing this interval's sweep.
    await sweepMissingItemMetadata(
      event.chainId,
      event.block.number,
      event.block.timestamp,
      context
    );

    try {
      const graphItemID =
        event.params._itemID + "@" + event.srcAddress.toLowerCase();

      // This handler is used to handle transactions to item statuses 0 and 1.
      // All other status updates are handled elsewhere.
      const itemInfo = await context.effect(getItemInfo, {
        contractAddress: event.srcAddress,
        chainId: event.chainId,
        blockNumber: event.block.number,
        itemID: event.params._itemID,
      });

      if (
        itemInfo.status === REGISTRATION_REQUESTED_CODE ||
        itemInfo.status === CLEARING_REQUESTED_CODE
      ) {
        // LRequest not yet resolved. No-op as changes are handled
        // elsewhere.
        return;
      }

      const requestIndex = itemInfo.numberOfRequests - ONE;
      const requestID = graphItemID + "-" + requestIndex.toString();

      const [item, registry, request, requestInfo] = await Promise.all([
        context.LItem.get(graphItemID),
        context.LRegistry.get(event.srcAddress.toLowerCase()),
        context.LRequest.get(requestID),
        context.effect(getRequestInfo, {
          contractAddress: event.srcAddress,
          chainId: event.chainId,
          blockNumber: event.block.number,
          itemID: event.params._itemID,
          requestIndex,
        }),
      ]);

      if (!item) {
        context.log.error(`LItem at graphItemID ${graphItemID} not found`);
        return;
      }
      if (!registry) {
        context.log.error(`LRegistry at ${event.srcAddress} not found`);
        return;
      }
      if (!request) {
        context.log.error(`LRequest at requestID ${requestID} not found`);
        return;
      }

      // We take the previous and new extended statuses for accounting purposes.
      const previousStatus = getExtendedStatus(item.disputed, item.status);
      const newStatus = getExtendedStatus(false, getStatus(itemInfo.status));
      if (previousStatus !== newStatus) {
        updateCounters(
          previousStatus,
          newStatus,
          registry,
          context,
          event.params._updatedDirectly
        );
      }

      if (event.params._updatedDirectly) {
        // Direct actions (e.g. addItemDirectly and removeItemDirectly)
        // don't involve any requests. Only the item is updated.
        context.LItem.set(
          await refetchMissingItemMetadata(
            { ...item, disputed: false, status: getStatus(itemInfo.status) },
            event.block.number,
            context
          )
        );
        return;
      }

      const updatedItem: LItem = {
        ...item,
        disputed: false,
        status: getStatus(itemInfo.status),
        latestRequestResolutionTime: BigInt(event.block.timestamp),
      };

      const updatedRequest: LRequest = {
        ...request,
        resolved: true,
        resolutionTime: BigInt(event.block.timestamp),
        resolutionTx: event.transaction.hash,
        disputeOutcome: getFinalRuling(requestInfo.ruling),
      };

      // Iterate over every contribution and mark it as withdrawable if it is.
      // Start from the second round as the first is automatically withdrawn
      // when the request resolves.
      for (let i = 1; i < Number(request.numberOfRounds); i++) {
        // Iterate over every round of the request.
        const roundID = requestID + "-" + i.toString();
        const round = await context.LRound.get(roundID);
        if (!round) continue;
        for (let j = 0; j < Number(round.numberOfContributions); j++) {
          // Iterate over every contribution of the round.
          const contributionID = roundID + "-" + j.toString();
          const contribution = await context.LContribution.get(contributionID);
          if (!contribution) continue;
          let withdrawable = false;
          if (requestInfo.ruling == NO_RULING_CODE) {
            // The final ruling is refuse to rule. There is no winner
            // or loser so every contribution is withdrawable.
            withdrawable = true;
          } else if (requestInfo.ruling == REQUESTER_CODE) {
            // The requester won so only contributions to the requester
            // are withdrawable.
            // The only exception is in the case the last round the loser
            // (challenger in this case) raised some funds but not enough
            // to be fully funded before the deadline. In this case
            // the contributors get to withdraw.
            if (contribution.side == BigInt(REQUESTER_CODE)) {
              withdrawable = true;
            } else if (BigInt(i) == request.numberOfRounds - ONE) {
              // Contribution was made to the challenger (loser) and this
              // is the last round.
              withdrawable = true;
            }
          } else {
            // The challenger won so only contributions to the challenger
            // are withdrawable.
            // The only exception is in the case the last round the loser
            // (requester in this case) raised some funds but not enough
            // to be fully funded before the deadline. In this case
            // the contributors get to withdraw.
            if (contribution.side == BigInt(CHALLENGER_CODE)) {
              withdrawable = true;
            } else if (BigInt(i) == request.numberOfRounds - ONE) {
              // Contribution was made to the requester (loser) and this
              // is the last round.
              withdrawable = true;
            }
          }
          context.LContribution.set({
            ...contribution,
            withdrawable,
          });
        }
      }

      // If the metadata fetch at NewItem failed, try again now, without
      // waiting for the next sweep. Last, so nothing after it can fail
      // between forgetting the entry and saving the item.
      context.LItem.set(
        await refetchMissingItemMetadata(updatedItem, event.block.number, context)
      );
      context.LRequest.set(updatedRequest);
    } catch (error) {
      if (error instanceof Error) {
        context.log.error(`ItemStatusChange Error: ${error.message}`);
      }
      context.log.error(`${error}`);
    }
  },

  handler: async ({ event, context, loaderReturn }) => {},
});
