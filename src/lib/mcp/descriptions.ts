// MCP 툴 description 상수 — 영문 + 서비스명(Vibenow(바이브나우)) 병기.
// route.ts에서 import하고, tools.test.ts에서 동일 상수를 검증한다.
// docs/mcp-playmcp-compliance-design.md 작업 2 참고.

export const DESC_GET_REALTIME_TRENDS =
  'Retrieves the current real-time trending AI keyword rankings from Vibenow(바이브나우), scheduled to refresh four times a day from sources including news, communities, GitHub, and YouTube. Returns rank, rank delta, an AI-generated one-line summary, and a source link for each keyword. Use for questions like "What\'s trending in AI right now?" or "지금 AI 업계에서 뭐가 화제야?".';

export const DESC_GET_BURNING_KEYWORDS =
  'Retrieves rapidly rising (burning) AI keywords ranked by user view momentum from Vibenow(바이브나우). Use when asked about suddenly surging or spiking AI topics, e.g. "Which AI keywords are suddenly hot?" or "갑자기 뜨는 AI 키워드 알려줘".';

export const DESC_GET_KEYWORD_DETAIL =
  'Retrieves a detailed explanation of why a specific AI keyword is trending right now from Vibenow(바이브나우), including an AI-generated summary, hashtags, and categorized source links (news/community/data). Use when the user asks about one specific keyword, e.g. "Why is {keyword} trending?" or "{키워드}가 왜 떠?".';

export const DESC_SEARCH_TRENDS =
  "Searches past and present AI trend keywords collected by Vibenow(바이브나우). Use when a keyword the user asked about is not in the current real-time ranking, or to look up historical trend keywords.";

export const DESC_GET_HOT_TOPICS =
  'Retrieves the latest AI briefings from Vibenow(바이브나우) with original source links. Set lang to "en" for verified English or "ko" for Korean (default). Keep the publication date and any delay notice when sharing a retained edition. Use for "Summarize recent AI news" or "최신 AI 핫토픽 정리해줘".';

export const DESC_GET_DAILY_PODCAST =
  'Retrieves the latest weekly Korean AI news podcast from Vibenow(바이브나우). Include the actual episode date and present the audio URL as a playable link. The two-host show uses AI-generated audio. Use for "Play the latest AI news podcast" or "주간 AI 뉴스 팟캐스트 들려줘".';
