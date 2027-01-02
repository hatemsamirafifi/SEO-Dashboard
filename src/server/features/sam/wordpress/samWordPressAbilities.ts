export const OPENSEO_WP_READ_SERVER_ID = "openseo-read-v1";
export const OPENSEO_WP_WRITE_SERVER_ID = "openseo-write-v1";
export const OPENSEO_WP_SUPPORTED_CONTRACT_MAJOR = 1;

function abilityDef<const T extends string>(name: T) {
  return {
    slug: `openseo/${name}` as const,
    toolName: `openseo-${name}` as const,
  };
}

export const OPENSEO_WP_READ_ABILITIES = {
  getSiteIdentity: abilityDef("get-site-identity"),
  listContent: abilityDef("list-content"),
  getContent: abilityDef("get-content"),
  listTaxonomies: abilityDef("list-taxonomies"),
  listMedia: abilityDef("list-media"),
  getMedia: abilityDef("get-media"),
  getSeoMetadata: abilityDef("get-seo-metadata"),
  inspectInternalLinks: abilityDef("inspect-internal-links"),
  inspectBuilder: abilityDef("inspect-builder"),
} as const;

export const OPENSEO_WP_WRITE_ABILITIES = {
  createDraftPost: abilityDef("create-draft-post"),
  createDraftPage: abilityDef("create-draft-page"),
  getDraftState: abilityDef("get-draft-state"),
  updateDraftContent: abilityDef("update-draft-content"),
  patchDraftSeoMetadata: abilityDef("patch-draft-seo-metadata"),
  applyDraftInternalLinks: abilityDef("apply-draft-internal-links"),
  getMutationReceipt: abilityDef("get-mutation-receipt"),
  listMutationReceipts: abilityDef("list-mutation-receipts"),
} as const;

export type WordPressReadAbility =
  (typeof OPENSEO_WP_READ_ABILITIES)[keyof typeof OPENSEO_WP_READ_ABILITIES];

export type WordPressWriteAbility =
  (typeof OPENSEO_WP_WRITE_ABILITIES)[keyof typeof OPENSEO_WP_WRITE_ABILITIES];

export function getWordPressReadAbility(name: string | undefined) {
  return Object.values(OPENSEO_WP_READ_ABILITIES).find(
    (ability) => name === ability.toolName || name === ability.slug,
  );
}

export function getWordPressWriteAbility(name: string | undefined) {
  return Object.values(OPENSEO_WP_WRITE_ABILITIES).find(
    (ability) => name === ability.toolName || name === ability.slug,
  );
}

export function matchesWordPressReadAbility(
  tool: { remoteName: string; abilitySlug: string | null },
  ability: WordPressReadAbility | WordPressWriteAbility,
) {
  return (
    (tool.remoteName === ability.toolName ||
      tool.remoteName === ability.slug) &&
    (tool.abilitySlug === null || tool.abilitySlug === ability.slug)
  );
}

export function isWordPressReadAbility(
  tool: Parameters<typeof matchesWordPressReadAbility>[0],
) {
  return Object.values(OPENSEO_WP_READ_ABILITIES).some((ability) =>
    matchesWordPressReadAbility(tool, ability),
  );
}

export function isWordPressWriteAbility(
  tool: Parameters<typeof matchesWordPressReadAbility>[0],
) {
  return Object.values(OPENSEO_WP_WRITE_ABILITIES).some((ability) =>
    matchesWordPressReadAbility(tool, ability),
  );
}

export function isWordPressMutatingAbility(
  tool: Parameters<typeof matchesWordPressReadAbility>[0],
) {
  const mutating: WordPressWriteAbility[] = [
    OPENSEO_WP_WRITE_ABILITIES.createDraftPost,
    OPENSEO_WP_WRITE_ABILITIES.createDraftPage,
    OPENSEO_WP_WRITE_ABILITIES.updateDraftContent,
    OPENSEO_WP_WRITE_ABILITIES.patchDraftSeoMetadata,
    OPENSEO_WP_WRITE_ABILITIES.applyDraftInternalLinks,
  ];
  return mutating.some((ability) => matchesWordPressReadAbility(tool, ability));
}
