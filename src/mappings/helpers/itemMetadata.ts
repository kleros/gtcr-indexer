import type {
  ItemProp,
  LItem,
  MissingItemMetadata,
  loaderContext,
} from "generated";
import { keccak256, toBytes } from "viem";
import {
  extractPath,
  JSONValueToBool,
  JSONValueToMaybeString,
} from "../../utils";
import { fetchItemData, ItemMetadata } from "../../utils/ipfs/fetchItemData";

// NewItem fetches an item's metadata once, seconds after submission. When that
// fetch fails, the item is saved without properties or search keys, and
// searches by name or address miss it. Such items are recorded as
// MissingItemMetadata and fetched again: when one of their requests resolves,
// and by a sweep that runs with live NewItem and ItemStatusChange events, with
// a growing delay between attempts.

type Context = Pick<
  loaderContext,
  | "ItemProp"
  | "LItem"
  | "MissingItemMetadata"
  | "MissingItemMetadataSweep"
  | "effect"
  | "log"
>;

/** Blocks per chain between sweeps, and before the first retry: about ten minutes. */
export const SWEEP_INTERVAL_BLOCKS: Record<number, number> = {
  1: 50,
  100: 120,
  11155111: 50,
};

/** The longest delay between sweep attempts: about a day. */
const MAX_DELAY_SWEEPS = 144;

/**
 * The most items one sweep fetches. Events wait for a sweep, so it stays under
 * MAX_PARALLEL_FETCHES: it then takes about as long as one fetch, and leaves
 * places for the files of new items.
 */
export const MAX_FETCHES_PER_SWEEP = 80;

/**
 * After this many failed attempts (about 13 days of retries), sweeps give up:
 * the file is most likely gone from IPFS. The entry stays, out of the sweep's
 * query, so a later resolution of the item still retries it.
 */
export const MAX_SWEEP_ATTEMPTS = 20;

/**
 * Item data that names a file on IPFS, unlike test data written inline:
 * a CIDv0 (Qm…), or a CIDv1 in base32 (b…), base36 (k…) or base58btc (z…).
 */
export function isIpfsPath(path: string): boolean {
  return /^(Qm[1-9A-HJ-NP-Za-km-z]{44}|b[a-z2-7]{58,}|k[0-9a-z]{48,}|z[1-9A-HJ-NP-Za-km-z]{46,})(\/|$)/.test(
    path
  );
}

const MAX_ID_BYTES = 2_600;

const getItemPropID = (itemID: string, label: string) => {
  const id = `${itemID}@${label}`;
  return Buffer.byteLength(id) <= MAX_ID_BYTES
    ? id
    : `${itemID}#${keccak256(toBytes(label))}`;
};

export function nextAttemptBlock(
  chainId: number,
  blockNumber: number,
  attempts: number
): bigint {
  const interval = SWEEP_INTERVAL_BLOCKS[chainId] ?? 120;
  const sweeps = Math.min(2 ** (attempts - 1), MAX_DELAY_SWEEPS);
  return BigInt(blockNumber + interval * sweeps);
}

/**
 * Saves the item's properties and returns the item with its search keys
 * (key0–key4 and keywords) filled in. NewItem and every later fetch use it,
 * so they write the same properties and keys.
 */
export function withItemMetadata(
  item: LItem,
  metadata: ItemMetadata,
  context: Pick<loaderContext, "ItemProp">
): LItem {
  const { columns, values } = metadata;

  let identifier = 0;
  // From the list address, as NewItem starts it, so applying the metadata
  // again never repeats the values.
  let keywords = item.registryAddress;
  let key0, key1, key2, key3, key4;

  for (let i = 0; i < columns.length; i++) {
    const col = columns[i];
    const label = col?.label;

    // We must account for items with missing fields. An object label would
    // read "[object Object]" and collide with the next one.
    const checkedLabel =
      label && typeof label !== "object"
        ? String(label)
        : "missing-label".concat(i.toString());

    const itemProp: ItemProp = {
      id: getItemPropID(item.id, checkedLabel),
      label: JSONValueToMaybeString(label),
      value: JSONValueToMaybeString(values?.[checkedLabel]),
      itemType: JSONValueToMaybeString(col?.type),
      description: JSONValueToMaybeString(col?.description),
      isIdentifier: JSONValueToBool(col?.isIdentifier),
      item_id: item.id,
    };

    if (itemProp.isIdentifier) {
      if (identifier == 0) key0 = itemProp.value;
      else if (identifier == 1) key1 = itemProp.value;
      else if (identifier == 2) key2 = itemProp.value;
      else if (identifier == 3) key3 = itemProp.value;
      else if (identifier == 4) key4 = itemProp.value;
      identifier += 1;
    }

    if (itemProp.isIdentifier) {
      keywords = keywords + " | " + itemProp.value;
    }

    context.ItemProp.set(itemProp);
  }

  return { ...item, key0, key1, key2, key3, key4, keywords };
}

/** Called by NewItem when the first fetch fails. */
export async function recordMissingItemMetadata(
  item: LItem,
  blockNumber: number,
  context: Pick<loaderContext, "MissingItemMetadata" | "log">
): Promise<void> {
  // Inline test data will never be on IPFS.
  if (!isIpfsPath(extractPath(item.data))) {
    context.log.warn(`Item ${item.id} data is not an IPFS path; not retried`);
    return;
  }
  // The contract emits NewItem again when an item removed directly is added
  // again directly. Keep the retries it already has: same data, same file.
  if (await context.MissingItemMetadata.get(item.id)) return;
  context.MissingItemMetadata.set({
    id: item.id,
    item_id: item.id,
    sweepChainId: item.chainId,
    attempts: 1,
    nextAttemptBlock: nextAttemptBlock(item.chainId, blockNumber, 1),
  });
}

/**
 * Fetches the metadata again for an item recorded as missing it. Returns the
 * item with its properties and search keys filled in, or unchanged if it was
 * not missing anything or the fetch failed again. The caller saves the item.
 */
export async function refetchMissingItemMetadata(
  item: LItem,
  blockNumber: number,
  context: Context,
  {
    entry,
    scheduleNextAttempt = false,
  }: {
    /** The item's entry, if the caller has it already. */
    entry?: MissingItemMetadata;
    /**
     * Count a failure and push the next sweep back. Only the sweep does:
     * within one batch, a second call for the same file returns the first
     * call's failure without fetching, and must not count as an attempt.
     */
    scheduleNextAttempt?: boolean;
  } = {}
): Promise<LItem> {
  const missing = entry ?? (await context.MissingItemMetadata.get(item.id));
  if (!missing) return item;

  let metadata: ItemMetadata | undefined;
  let threw = false;
  try {
    metadata = await context.effect(fetchItemData, {
      ipfsHash: extractPath(item.data),
    });
  } catch (error) {
    // fetchItemData handles IPFS errors itself, so this is an Envio error.
    // It must never stop the item's status from updating, and it isn't a
    // failed IPFS attempt.
    threw = true;
    context.log.error(`Refetching metadata for item ${item.id} failed: ${error}`);
  }

  if (!metadata) {
    if (!scheduleNextAttempt || threw) return item;
    const attempts = missing.attempts + 1;
    const givingUp = attempts >= MAX_SWEEP_ATTEMPTS;
    if (givingUp) {
      context.log.warn(
        `Stopped sweeping for the metadata of item ${item.id} after ${attempts} failed attempts`
      );
    }
    context.MissingItemMetadata.set({
      ...missing,
      sweepChainId: givingUp ? 0 : missing.sweepChainId,
      attempts,
      nextAttemptBlock: nextAttemptBlock(item.chainId, blockNumber, attempts),
    });
    return item;
  }

  context.MissingItemMetadata.deleteUnsafe(missing.id);
  context.log.info(
    `Recovered metadata for item ${item.id} after ${missing.attempts} failed ${
      missing.attempts === 1 ? "attempt" : "attempts"
    }`
  );
  return withItemMetadata(item, metadata, context);
}

/**
 * Events older than this are from a resync or restart catching up; they don't
 * sweep. About one sweep interval: a batch spanning several would count one
 * failed fetch once per sweep, because Envio repeats a failure within a batch.
 */
const LIVE_EVENT_MAX_AGE_SECONDS = 10 * 60;

/**
 * Fetches again the items whose next attempt is due, at most once every
 * SWEEP_INTERVAL_BLOCKS. Runs only on live events, so a full resync doesn't
 * retry files that are gone for every past interval. Items that failed during
 * a resync are swept from the first live NewItem or ItemStatusChange on their
 * chain.
 */
export async function sweepMissingItemMetadata(
  chainId: number,
  blockNumber: number,
  blockTimestamp: number,
  context: Context,
  now = Date.now() / 1000
): Promise<void> {
  if (now - blockTimestamp > LIVE_EVENT_MAX_AGE_SECONDS) return;

  const interval = SWEEP_INTERVAL_BLOCKS[chainId] ?? 120;
  const sweepId = chainId.toString();
  const lastSweep = await context.MissingItemMetadataSweep.get(sweepId);
  if (lastSweep && blockNumber < lastSweep.lastSweepBlock + interval) return;
  context.MissingItemMetadataSweep.set({ id: sweepId, lastSweepBlock: blockNumber });

  const entries = await context.MissingItemMetadata.getWhere.sweepChainId.eq(chainId);
  const due = entries
    .filter((entry) => entry.nextAttemptBlock <= BigInt(blockNumber))
    .sort((a, b) => (a.nextAttemptBlock < b.nextAttemptBlock ? -1 : 1))
    .slice(0, MAX_FETCHES_PER_SWEEP);

  await Promise.all(
    due.map(async (entry) => {
      const item = await context.LItem.get(entry.item_id);
      if (!item) {
        // Shouldn't happen: NewItem saves the item before recording it.
        context.log.error(`Retry entry ${entry.id} has no item; deleting it`);
        context.MissingItemMetadata.deleteUnsafe(entry.id);
        return;
      }
      const updated = await refetchMissingItemMetadata(item, blockNumber, context, {
        entry,
        scheduleNextAttempt: true,
      });
      if (updated !== item) context.LItem.set(updated);
    })
  );
}
