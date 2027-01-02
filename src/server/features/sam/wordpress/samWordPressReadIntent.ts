import {
  OPENSEO_WP_READ_ABILITIES,
  type WordPressReadAbility,
} from "./samWordPressAbilities";

const wp = OPENSEO_WP_READ_ABILITIES;
const content = [wp.listContent, wp.getContent, wp.listTaxonomies];
const metadata = [wp.getSeoMetadata, wp.getContent];
const media = [wp.listMedia, wp.getMedia];
const links = [wp.inspectInternalLinks, wp.getContent];
const builder = [wp.inspectBuilder, wp.getContent];

const READ_INTENTS: {
  pattern: RegExp;
  abilities: readonly WordPressReadAbility[];
}[] = [
  {
    pattern:
      /\b(?:site identity|capabilities|(?:wp|wordpress) version|plugins?)\b|هوية الموقع|قدرات الموقع|إضافات|إصدار/u,
    abilities: [wp.getSiteIdentity],
  },
  {
    pattern:
      /\b(?:posts|pages|content|taxonom(?:y|ies))\b|مقالات|(?<!منشئ )(?<!منشئ ال)صفحات|(?:جرد|فجوة) (?:ال)?محتوى|التصنيفات/u,
    abilities: content,
  },
  {
    pattern:
      /\b(?:seo metadata|meta description|seo title|yoast|rank[ -]?math|canonical|robots)\b|بيانات السيو|وصف ميتا|عنوان السيو|يوست|رانك ماث/u,
    abilities: metadata,
  },
  {
    pattern: /\b(?:media|images?|alt text)\b|وسائط|صور|النص البديل/u,
    abilities: media,
  },
  {
    pattern:
      /\b(?:internal[- ]links?|links?|anchor text)\b|الروابط الداخلية|نص الرابط/u,
    abilities: links,
  },
  {
    pattern:
      /\b(?:elementor|gutenberg|classic editor|page builder)\b|[إا]ليمنتور|جوتنبرج|منشئ الصفحات/u,
    abilities: builder,
  },
];

export function selectWordPressReadIntent(text: string) {
  const names = new Set<WordPressReadAbility["toolName"]>();
  const mentionsWordPress =
    /\b(?:wordpress|wp|elementor|gutenberg|yoast|rank[ -]?math)\b|وورد\s?بريس|[إا]ليمنتور|جوتنبرج|يوست|رانك ماث/u.test(
      text,
    );
  if (!mentionsWordPress) return names;

  const matched = READ_INTENTS.filter(({ pattern }) =>
    pattern.test(text),
  ).flatMap(({ abilities }) => abilities);
  const fullAudit =
    /\b(?:full|complete|comprehensive|site-wide)\b[^.!?\n]{0,32}\b(?:audit|inventory)\b|(?:تدقيق|جرد)\s+شامل/u.test(
      text,
    );
  const pageAudit =
    /\bpage seo\b[^.!?\n]*\baudit\b|\baudit\b[^.!?\n]*\bpage seo\b|تدقيق سيو (?:ال)?صفحة/u.test(
      text,
    );
  const broadRequest = /\b(?:audit|inventory)\b|تدقيق|جرد/u.test(text);

  if (fullAudit || (!pageAudit && matched.length === 0 && broadRequest)) {
    return new Set(Object.values(wp).map((ability) => ability.toolName));
  }
  if (pageAudit) {
    matched.push(
      wp.getSiteIdentity,
      ...builder,
      ...metadata,
      ...links,
      ...media,
    );
  }
  for (const ability of matched) names.add(ability.toolName);
  return names;
}
