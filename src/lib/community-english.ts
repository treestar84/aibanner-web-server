export function communityEnglishEnabled(): boolean {
  return process.env.COMMUNITY_ENGLISH_ENABLED === "1";
}

type Translation = { title: string; body: string };

// Omission preserves the stored translation for older editor clients.
// An explicitly blank English body clears that language version.
export function parseCommunityEnglish(input: Record<string, unknown> | null):
  { translation?: Translation; error?: string } {
  if (!input || (!Object.hasOwn(input, "bodyEn") && !Object.hasOwn(input, "titleEn"))) return {};
  if (typeof input.bodyEn !== "string" ||
      (input.titleEn !== undefined && typeof input.titleEn !== "string")) {
    return { error: "English body and title must be text" };
  }
  const body = input.bodyEn.trim();
  const title = typeof input.titleEn === "string" ? input.titleEn.trim() : "";
  if (title.length > 100 || body.length > 1000 || (title && !body)) {
    return { error: "Provide an English body for an English title (title up to 100, body up to 1000 characters)" };
  }
  return { translation: { title, body } };
}

export function withCommunityEnglish(row: Record<string, unknown>): Record<string, unknown> {
  const { title_en, body_en, ...original } = row;
  if (communityEnglishEnabled() && typeof body_en === "string" && body_en.trim()) {
    return { ...original, body_en, title_en: typeof title_en === "string" ? title_en : "" };
  }
  return original;
}
