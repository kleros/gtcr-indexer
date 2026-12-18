import { LightGeneralizedTCR, LItem, LRequest } from "generated";
import {
  CLEARING_REQUESTED,
  getExtendedStatus,
  NONE,
  ONE,
  REGISTERED,
  REGISTRATION_REQUESTED,
  ZERO,
  ZERO_ADDRESS,
} from "../../utils";
import { getItemInfo } from "../../utils/contract/getItemInfo";
import { getRequestInfo } from "../../utils/contract/getRequestInfo";
import { getRemovalBaseDeposit } from "../../utils/contract/getRemovalBaseDeposit";
import { getSubmissionBaseDeposit } from "../../utils/contract/getSubmissionBaseDeposit";
import { getCountedStatus, updateCounters } from "../helpers/updateCounters";
import { buildNewRound } from "../helpers/buildRound";

LightGeneralizedTCR.RequestSubmitted.handlerWithLoader({
  loader: async ({ event, context }) => {
    const graphItemID =
      event.params._itemID + "@" + event.srcAddress.toLowerCase();

    const itemInfo = await context.effect(getItemInfo, {
      contractAddress: event.srcAddress,
      chainId: event.chainId,
      blockNumber: event.block.number,
      itemID: event.params._itemID,
    });

    const evidenceGroupID =
      event.params._evidenceGroupID.toString() +
      "@" +
      event.srcAddress.toLowerCase();
    const [
      registry,
      item,
      evidenceGroup,
      requestInfo,
      submissionBaseDeposit,
      removalBaseDeposit,
    ] = await Promise.all([
      context.LRegistry.get(event.srcAddress.toLowerCase()),
      context.LItem.get(graphItemID),
      context.EvidenceGroup.getOrCreate({
        id: evidenceGroupID,
        numberOfEvidence: ZERO,
      }),
      context.effect(getRequestInfo, {
        contractAddress: event.srcAddress,
        chainId: event.chainId,
        blockNumber: event.block.number,
        itemID: event.params._itemID,
        // item.numberOfRequests is the count of requests, so we adjust for zero-based indexing
        requestIndex: itemInfo.numberOfRequests - ONE,
      }),
      context.effect(getSubmissionBaseDeposit, {
        contractAddress: event.srcAddress,
        chainId: event.chainId,
        blockNumber: event.block.number,
      }),
      context.effect(getRemovalBaseDeposit, {
        contractAddress: event.srcAddress,
        chainId: event.chainId,
        blockNumber: event.block.number,
      }),
    ]);

    if (!item) {
      context.log.error(`LItem for graphItemID ${graphItemID} not found.`);
      return;
    }

    if (!registry) {
      context.log.error(`LRegistry at address ${event.srcAddress} not found`);
      return;
    }

    const updatedItem: LItem = {
      ...item,
      numberOfRequests: item.numberOfRequests + ONE,
      status:
        item.status === REGISTERED
          ? CLEARING_REQUESTED
          : REGISTRATION_REQUESTED,
      latestRequester: event.transaction.from ?? ZERO_ADDRESS,
      latestRequestResolutionTime: ZERO,
      latestRequestSubmissionTime: BigInt(event.block.timestamp),
    };

    const newStatus = getExtendedStatus(
      updatedItem.disputed,
      updatedItem.status
    );

    const requestIndex = itemInfo.numberOfRequests - ONE;
    const requestID = graphItemID + "-" + requestIndex.toString();

    const request: LRequest = {
      id: requestID,
      chainId: event.chainId,
      disputed: false,
      arbitrator: requestInfo.requestArbitrator.toLowerCase(),
      arbitratorExtraData: requestInfo.requestArbitratorExtraData,
      challenger: ZERO_ADDRESS,
      requester: requestInfo.parties.requester.toLowerCase(),
      item_id: updatedItem.id,
      registry_id: registry.id,
      registryAddress: event.srcAddress.toLowerCase(),
      resolutionTime: ZERO,
      disputeOutcome: NONE,
      resolved: false,
      disputeID: ZERO,
      submissionTime: BigInt(event.block.timestamp),
      numberOfRounds: ONE,
      requestType: updatedItem.status,
      evidenceGroup_id: evidenceGroup.id,
      deposit:
        updatedItem.status === REGISTRATION_REQUESTED
          ? submissionBaseDeposit
          : removalBaseDeposit,
      metaEvidence_id:
        updatedItem.status === REGISTRATION_REQUESTED
          ? registry.registrationMetaEvidence_id
          : registry.clearingMetaEvidence_id,
      creationTx: event.transaction.hash,
      resolutionTx: undefined,
      finalRuling: undefined,
      txHashChallenge: undefined,
      challengeTime: undefined,
    };

    const roundID = requestID + "-0";

    // Note that everything related to the deposit (e.g. contribution creation)
    // is handled in handleContribution.
    const round = buildNewRound(roundID, requestID, event.block.timestamp);

    // Accounting.
    updateCounters(getCountedStatus(item), newStatus, registry, context);

    context.LRequest.set(request);
    context.LItem.set(updatedItem);
    context.LRound.set(round);
  },
  handler: async ({ event, context, loaderReturn }) => {},
});
