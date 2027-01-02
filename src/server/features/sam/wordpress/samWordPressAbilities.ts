export const OPENSEO_WP_READ_SERVER_ID = "openseo-read-v1";
export const OPENSEO_WP_SUPPORTED_CONTRACT_MAJOR = 1;

function readAbility<const T extends string>(name: T) {
  return {
    slug: `openseo/${name}` as const,
    toolName: `openseo-${name}` as const,
  };
}

export const OPENSEO_WP_READ_ABILITIES = {
  getSiteIdentity: readAbility("get-site-identity"),
  listContent: readAbility("list-content"),
  getContent: readAbility("get-content"),
  listTaxonomies: readAbility("list-taxonomies"),
  listMedia: readAbility("list-media"),
  getMedia: readAbility("get-media"),
  getSeoMetadata: readAbility("get-seo-metadata"),
  inspectInternalLinks: readAbility("inspect-internal-links"),
  inspectBuilder: readAbility("inspect-builder"),
} as const;

export type WordPressReadAbility =
  (typeof OPENSEO_WP_READ_ABILITIES)[keyof typeof OPENSEO_WP_READ_ABILITIES];

export function getWordPressReadAbility(name: string | undefined) {
  return Object.values(OPENSEO_WP_READ_ABILITIES).find(
    (ability) => name === ability.toolName || name === ability.slug,
  );
}

export function matchesWordPressReadAbility(
  tool: { remoteName: string; abilitySlug: string | null },
  ability: WordPressReadAbility,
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
