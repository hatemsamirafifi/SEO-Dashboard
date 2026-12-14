import { normalizeArabicKeyword } from "@/shared/keyword-relevance";
import type { KeywordIntent } from "@/types/keywords";

export const COMMERCIAL_MODIFIERS = [
  "شركة",
  "شركات",
  "افضل",
  "أفضل",
  "اسعار",
  "أسعار",
  "سعر",
  "تكلفة",
  "توريد",
  "تركيب",
  "انشاء",
  "إنشاء",
  "تجهيز",
  "مصانع",
  "مصنع",
  "مقاول",
  "بيع",
  "شراء",
  "صيانة",
  "company",
  "companies",
  "best",
  "price",
  "prices",
  "cost",
  "supplier",
  "contractor",
  "installation",
  "service",
  "services",
];

export const TRANSACTIONAL_MODIFIERS = [
  "طلب",
  "احجز",
  "حجز",
  "تعاقد",
  "عروض",
  "عرض سعر",
  "اشتر",
  "buy",
  "order",
  "quote",
  "hire",
  "book",
  "booking",
];

export const INFORMATIONAL_MODIFIERS = [
  "كيف",
  "كيفية",
  "ما هي",
  "ما هو",
  "لماذا",
  "الفرق بين",
  "طريقة",
  "ابعاد",
  "أبعاد",
  "مساحة",
  "مواصفات",
  "شروط",
  "اشتراطات",
  "معايير",
  "انواع",
  "أنواع",
  "فوائد",
  "عيوب",
  "how",
  "what is",
  "why",
  "guide",
  "specs",
  "dimensions",
  "difference",
  "types of",
];

export const GENERIC_MISMATCH_MODIFIERS = [
  "بالانجليزي",
  "بالفرنسية",
  "ترجمة",
  "معنى",
  "كلمات متقاطعة",
  "4 حروف",
  "pdf",
  "مجسم",
  "كرتون",
  "ورق",
  "صلصال",
  "لعبة",
  "العاب",
  "تحميل",
  "صور للتلوين",
  "in english",
  "translate",
  "translation",
  "meaning",
  "crossword",
  "diy craft",
  "miniature",
  "paper model",
  "toy",
  "download",
];

const STOP_TOKENS = new Set([
  "في",
  "من",
  "على",
  "الى",
  "عن",
  "مع",
  "أو",
  "او",
  "و",
  "ال",
  "ما",
  "the",
  "and",
  "for",
  "with",
  "com",
  "www",
  "https",
  "http",
]);

export function extractNormalizedTokens(text: string): string[] {
  const norm = normalizeArabicKeyword(text);
  return norm
    .split(/[\s\-_,./\\()[\]{}:;"'|+!?؟]+/)
    .map((t) => (t.startsWith("ال") && t.length > 4 ? t.slice(2) : t))
    .filter((t) => t.length >= 2 && !STOP_TOKENS.has(t));
}

export function addTextTokens(
  target: Set<string>,
  ...values: Array<string | null | undefined>
): void {
  for (const val of values) {
    if (!val) continue;
    for (const token of extractNormalizedTokens(val)) {
      target.add(token);
    }
  }
}

export function detectIntentFromText(text: string): KeywordIntent {
  const norm = normalizeArabicKeyword(text);
  if (
    TRANSACTIONAL_MODIFIERS.some((m) =>
      norm.includes(normalizeArabicKeyword(m)),
    )
  ) {
    return "transactional";
  }
  if (
    INFORMATIONAL_MODIFIERS.some((m) =>
      norm.includes(normalizeArabicKeyword(m)),
    )
  ) {
    return "informational";
  }
  if (
    COMMERCIAL_MODIFIERS.some((m) => norm.includes(normalizeArabicKeyword(m)))
  ) {
    return "commercial";
  }
  return "unknown";
}
