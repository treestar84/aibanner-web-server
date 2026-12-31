// Comparison only. Never use these values as fetch targets, public links,
// cache identities, RSS GUIDs, or a reason to merge two events.
const tracking = /^(?:utm_(?:source|medium|campaign|term|content)|fbclid|gclid|msclkid)$/i;
const privateKey = /^(?:xamz.+|xgoog.+|xapikey|signature|sig|authtoken|signedtoken|securitytoken|keypairid|policy|auth|authorization|apikey|key|accesskey|awsaccesskeyid|token|accesstoken|idtoken|refreshtoken|clientsecret|jwt|password|session|sessionid|expires)$/;

export function storyUrl(value: string): string | null {
  if (!value || value.length > 4096 || /[\s\\\u0000-\u001f\u007f]|%(?![\da-f]{2})/i.test(value)) return null;
  const match = /^(https?):\/\/([a-z0-9.-]+)(\/[^?#]+)(?:\?([^#]*))?(#.*)?$/i.exec(value);
  if (!match) return null;
  const [, scheme, host, path, query, fragment = ""] = match;
  const domain = host.toLowerCase();
  if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,}$/.test(domain) ||
      /^(?:\/)+$|(?:^|\/)(?:\.|%2e){1,2}(?:\/|$)/i.test(path)) return null;
  if (/^(?:www\.)?github\.com$/.test(domain) &&
      !/^\/[^/]+\/[^/]+\/(?:releases\/tag|issues|pull|commit|discussions)\/[^/]/.test(path)) return null;
  if ((domain === "ai.google.dev" && path === "/gemini-api/docs/changelog" ||
       domain === "platform.claude.com" && path === "/docs/en/release-notes/overview" ||
       domain === "developers.openai.com" && path === "/api/docs/changelog" ||
       domain === "aistudio.google.com" && path === "/docs/changelog" ||
       domain === "api-docs.deepseek.com" && path === "/updates/") && fragment.length < 2) return null;

  if (fragment && /(?:^|[#?&;])(?:access_token|id_token|token|signature|sig|api_key|auth)=/i.test(fragment)) return null;
  const retained: string[] = [];
  try {
    for (const part of query ? query.split("&") : []) {
      if (!part || part.includes(";")) return null;
      const key = decodeURIComponent(part.split("=", 1)[0]);
      if (privateKey.test(key.toLowerCase().replace(/[^a-z0-9]/g, ""))) return null;
      if (!tracking.test(key)) retained.push(part);
    }
  } catch { return null; }
  const suffix = (retained.length ? "?" + retained.join("&") : "") + fragment;
  if (domain === "arxiv.org" || domain === "www.arxiv.org") {
    const paper = /^\/(?:abs|pdf)\/((?:\d{4}\.\d{4,5}|[a-z-]+\/\d{7})(?:v[1-9]\d*)?)(?:\.pdf)?$/.exec(path);
    if (paper && !(path.startsWith("/abs/") && path.endsWith(".pdf"))) {
      return "https://arxiv.org/abs/" + paper[1] + suffix;
    }
  }
  return scheme.toLowerCase() + "://" + domain + path + suffix;
}

export function releaseMarkers(text: string): string[] {
  const parts = text.normalize("NFKC").toLowerCase().match(
    /\b(?:b\d{4,}|(?:v\d+|\d+\.\d+)(?:\.\d+)*(?:[-.](?:alpha|beta|rc|dev|preview|canary)\.?\d*)?|(?:alpha|beta|rc|preview|canary|pre[- ]?release)\d*)\b|시험판|정식판|베타/g,
  );
  return [...new Set((parts ?? []).map(v => v.replace(/^v(?=\d)/, "")))].sort();
}
