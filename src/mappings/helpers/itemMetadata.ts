import type { ItemProp, LItem, loaderContext } from "generated";
import {
  extractPath,
  JSONValueToBool,
  JSONValueToMaybeString,
} from "../../utils";
import { fetchItemData, ItemMetadata } from "../../utils/ipfs/fetchItemData";

// Both paths must derive the same properties and search keys without resetting
// the request history or lifecycle fields already attached to the item.
export function withItemMetadata(
  item: LItem,
  metadata: ItemMetadata | undefined,
  context: Pick<loaderContext, "ItemProp">
): LItem {
  if (!metadata) return item;

  const identifiers: string[] = [];
  metadata.columns.forEach((column, index) => {
    const label = column.label || `missing-label${index}`;
    const value = JSONValueToMaybeString(metadata.values[label]);
    const prop: ItemProp = {
      id: `${item.id}@${label}`,
      item_id: item.id,
      label: JSONValueToMaybeString(column.label),
      value,
      itemType: JSONValueToMaybeString(column.type),
      description: JSONValueToMaybeString(column.description),
      isIdentifier: JSONValueToBool(column.isIdentifier),
    };
    context.ItemProp.set(prop);
    if (prop.isIdentifier) identifiers.push(value);
  });

  const [key0, key1, key2, key3, key4] = identifiers;
  return {
    ...item,
    key0,
    key1,
    key2,
    key3,
    key4,
    keywords: [item.registryAddress, ...identifiers].join(" | "),
  };
}

export async function retryMissingItemMetadata(
  item: LItem,
  context: Pick<loaderContext, "ItemProp" | "effect" | "log">
): Promise<LItem> {
  if (item.key0 != null || item.keywords !== item.registryAddress) return item;

  try {
    // A registry may have no identifier columns but still have valid props.
    const props = await context.ItemProp.getWhere.item_id.eq(item.id);
    if (props.length > 0) return item;

    const metadata = await context.effect(fetchItemData, {
      ipfsHash: extractPath(item.data),
    });
    return withItemMetadata(item, metadata, context);
  } catch {
    // Metadata availability must never prevent request resolution.
    context.log.warn(`Unable to recover item metadata for ${item.id}`);
    return item;
  }
}
