import type { ItemProp, LItem, loaderContext } from "generated";
import {
  extractPath,
  JSONValueToBool,
  JSONValueToMaybeString,
} from "../../utils";
import type { ItemMetadata } from "../../utils/ipfs/fetchItemData";
import { refetchItemData } from "../../utils/ipfs/refetchItemData";

/**
 * Saves the item's properties and returns the item with its search keys
 * (key0–key4 and keywords) filled in. Used by NewItem and by the refetch at
 * resolution, so both write the same properties and keys.
 */
export function withItemMetadata(
  item: LItem,
  metadata: ItemMetadata,
  context: Pick<loaderContext, "ItemProp">
): LItem {
  const { columns, values } = metadata;

  let identifier = 0;
  let keywords = item.keywords;
  let key0, key1, key2, key3, key4;

  for (let i = 0; i < columns.length; i++) {
    const col = columns[i];
    const label = col.label;

    // We must account for items with missing fields.
    const checkedLabel = label
      ? label.toString()
      : "missing-label".concat(i.toString());

    const itemProp: ItemProp = {
      id: item.id + "@" + checkedLabel,
      label: JSONValueToMaybeString(label),
      value: JSONValueToMaybeString(values?.[checkedLabel]),
      itemType: JSONValueToMaybeString(col.type),
      description: JSONValueToMaybeString(col.description),
      isIdentifier: JSONValueToBool(col.isIdentifier),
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

    if (itemProp.isIdentifier && itemProp.value != null && item.keywords) {
      keywords = (keywords as string) + " | " + (itemProp.value as string);
    }

    context.ItemProp.set(itemProp);
  }

  return { ...item, key0, key1, key2, key3, key4, keywords };
}

/**
 * NewItem fetches an item's metadata once, as the item is submitted. If that
 * fetch fails, the item is saved without properties or search keys, and
 * searches by name or address miss it. This fetches the metadata again for
 * such an item and fills them in. It returns the item unchanged when the item
 * already has properties or the fetch fails again.
 */
export async function refetchMissingItemMetadata(
  item: LItem,
  context: Pick<loaderContext, "ItemProp" | "effect" | "log">
): Promise<LItem> {
  // An item with an identifier value already has its metadata. Only items
  // whose keywords are still just the list address need a closer look.
  if (item.keywords !== item.registryAddress) return item;

  try {
    // Lists without identifier columns have bare keywords too, but they do
    // have properties.
    const props = await context.ItemProp.getWhere.item_id.eq(item.id);
    if (props.length > 0) return item;

    const metadata = await context.effect(refetchItemData, {
      ipfsHash: extractPath(item.data),
    });
    if (!metadata) return item;

    context.log.info(`Recovered missing metadata for item ${item.id}`);
    return withItemMetadata(item, metadata, context);
  } catch (error) {
    // Missing metadata must never stop the item's status from updating.
    context.log.warn(
      `Unable to recover metadata for item ${item.id}: ${
        error instanceof Error ? error.message : error
      }`
    );
    return item;
  }
}
