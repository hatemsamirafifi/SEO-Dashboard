/**
 * Static normalization regexes, stopwords, negations, intent signals,
 * symmetric transliterations, and geographic aliases for Native KD v2.
 */

export const ARABIC_DIACRITICS_OR_TATWEEL =
  /[\u064B-\u065F\u0670\u06D6-\u06ED\u0640]/gu;
export const ALEF_VARIANTS = /[\u0622\u0623\u0625\u0671]/gu;
export const ARABIC_MAQSURA = /\u0649/gu;
export const TA_MARBUTA = /\u0629/gu;
export const NON_WORD = /[^\p{L}\p{N}\s]/gu;

export const STOPWORDS = new Set([
  "في",
  "من",
  "على",
  "الى",
  "عن",
  "مع",
  "هذا",
  "هذه",
  "او",
  "و",
  "ان",
  "ما",
  "هو",
  "هي",
  "هل",
  "ثم",
  "قد",
  "in",
  "on",
  "of",
  "for",
  "and",
  "or",
  "the",
  "to",
  "a",
  "an",
  "with",
  "is",
  "are",
  "at",
  "by",
]);

/** Negations whose sense must survive relevance matching (never stripped as a prefix). */
export const NEGATIONS = new Set([
  "لا",
  "بدون",
  "غير",
  "بلا",
  "not",
  "no",
  "without",
  "non",
]);

export const COMMERCIAL_CUES = new Set([
  "سعر",
  "اسعار",
  "افضل",
  "احسن",
  "شركه",
  "شركات",
  "تكلفه",
  "عروض",
  "خصم",
  "مراجعه",
  "مقارنه",
  "متجر",
  "price",
  "prices",
  "best",
  "top",
  "company",
  "companies",
  "cost",
  "cheap",
  "deal",
  "deals",
  "offer",
  "offers",
  "review",
  "reviews",
  "supplier",
  "store",
  "shop",
]);

export const TRANSACTIONAL_CUES = new Set([
  "شراء",
  "اشتري",
  "حجز",
  "احجز",
  "طلب",
  "توصيل",
  "تمليك",
  "تقسيط",
  "ايجار",
  "بيع",
  "buy",
  "order",
  "book",
  "booking",
  "delivery",
  "download",
  "quote",
  "hire",
  "rent",
  "purchase",
  "checkout",
]);

export const BRAND_TOKENS = new Set([
  "openseo",
  "google",
  "iphone",
  "samsung",
  "oled",
  "ips",
  "nike",
  "adidas",
  "padel",
  "tartan",
  "split",
  "turf",
]);

/** Symmetric domain transliterations collapsed onto one canonical Latin token. */
export const TRANSLITERATION_CANONICAL: Record<string, string> = {
  بادل: "padel",
  padel: "padel",
  ترتان: "tartan",
  tartan: "tartan",
  سبليت: "split",
  split: "split",
  انجيله: "turf",
  انجيلة: "turf",
  نجيل: "turf",
  نجيله: "turf",
  turf: "turf",
};

export type GeoNode = {
  id: string;
  family: "EG" | "SA";
  kind: "country" | "city";
  countryId: string | null;
};

const EGYPT: GeoNode = {
  id: "مصر",
  family: "EG",
  kind: "country",
  countryId: null,
};
const SAUDI: GeoNode = {
  id: "السعوديه",
  family: "SA",
  kind: "country",
  countryId: null,
};
const city = (id: string, family: "EG" | "SA", countryId: string): GeoNode => ({
  id,
  family,
  kind: "city",
  countryId,
});

export const GEO_ALIASES: Record<string, GeoNode> = {
  مصر: EGYPT,
  egypt: EGYPT,
  القاهره: city("القاهره", "EG", "مصر"),
  قاهره: city("القاهره", "EG", "مصر"),
  cairo: city("القاهره", "EG", "مصر"),
  الاسكندريه: city("الاسكندريه", "EG", "مصر"),
  اسكندريه: city("الاسكندريه", "EG", "مصر"),
  alexandria: city("الاسكندريه", "EG", "مصر"),
  الجيزه: city("الجيزه", "EG", "مصر"),
  جيزه: city("الجيزه", "EG", "مصر"),
  giza: city("الجيزه", "EG", "مصر"),
  السعوديه: SAUDI,
  saudi: SAUDI,
  ksa: SAUDI,
  الرياض: city("الرياض", "SA", "السعوديه"),
  رياض: city("الرياض", "SA", "السعوديه"),
  riyadh: city("الرياض", "SA", "السعوديه"),
  جده: city("جده", "SA", "السعوديه"),
  jeddah: city("جده", "SA", "السعوديه"),
  jiddah: city("جده", "SA", "السعوديه"),
  الدمام: city("الدمام", "SA", "السعوديه"),
  دمام: city("الدمام", "SA", "السعوديه"),
  dammam: city("الدمام", "SA", "السعوديه"),
  مكه: city("مكه", "SA", "السعوديه"),
  makkah: city("مكه", "SA", "السعوديه"),
  mecca: city("مكه", "SA", "السعوديه"),
  المدينه: city("المدينه", "SA", "السعوديه"),
  مدينه: city("المدينه", "SA", "السعوديه"),
  medina: city("المدينه", "SA", "السعوديه"),
};

export const TRANSACTIONAL_SIGNALS = [
  "cart",
  "checkout",
  "buy",
  "price",
  "order",
  "book",
  "booking",
  "reserve",
  "quote",
  "hire",
  "rent",
  "purchase",
  "delivery",
  "سعر",
  "اسعار",
  "شراء",
  "اشتري",
  "احجز",
  "حجز",
  "طلب",
  "توصيل",
  "تمليك",
  "تقسيط",
  "تكلفه",
] as const;

export const COMMERCIAL_SIGNALS = [
  "best",
  "top",
  "review",
  "reviews",
  "comparison",
  "alternative",
  "companies",
  "company",
  "supplier",
  "services",
  "product",
  "category",
  "collection",
  "shop",
  "store",
  "افضل",
  "احسن",
  "مراجعه",
  "مقارنه",
  "شركات",
  "شركه",
  "متجر",
  "عروض",
  "خدمات",
  "منتجات",
  "تصنيف",
] as const;

export const INFORMATIONAL_SIGNALS = [
  "how",
  "what",
  "why",
  "guide",
  "article",
  "blog",
  "wiki",
  "faq",
  "tutorial",
  "meaning",
  "news",
  "كيف",
  "لماذا",
  "ماهو",
  "ما هو",
  "طريقه",
  "شرح",
  "مقال",
  "مقالات",
  "اسئله",
  "تعريف",
  "معلومات",
  "دليل شامل",
] as const;
