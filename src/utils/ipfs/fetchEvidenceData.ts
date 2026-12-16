import { experimental_createEffect, S } from "envio";
import { fitsCacheKey } from "../fitsCacheKey";
import { keepUsableFields, tryFetchIpfsFile } from ".";

const evidenceSchema = S.schema({
  title: S.optional(S.string),
  description: S.optional(S.string),
  name: S.optional(S.string),
  fileURI: S.optional(S.string),
  fileTypeExtension: S.optional(S.string),
});

/**
 * Fetches Evidence's data from ipfs uri provided
 * @param ipfsHash CID of the ipfs file
 * @example uri https://ipfs.io/ipfs/QmRqJFhKKdz2KS78ARSWimirZLqUf1tKyAKNexcJ6Y3hy5/evidence.json
 */
export const fetchEvidenceData = experimental_createEffect(
  {
    name: "fetchEvidenceData",
    input: {
      ipfsHash: S.string,
    },
    output: S.optional(evidenceSchema),
    cache: true,
  },
  async ({ input, context }) => {
    const { ipfsHash } = input;
    if (!fitsCacheKey(ipfsHash)) context.cache = false;

    try {
      const data = await tryFetchIpfsFile(ipfsHash, context);

      const parsed = S.parseOrThrow(
        keepUsableFields(data, (value) => typeof value === "string"),
        evidenceSchema
      );

      return parsed;
    } catch (err) {
      if (err instanceof Error) {
        context.log.warn(`Unusable evidence file ${ipfsHash}: ${err.message}`);
      }
      context.cache = false;
      return undefined;
    }
  }
);
