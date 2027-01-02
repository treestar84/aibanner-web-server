import { communityPostIdFromKey, maskReceiptItems } from "./receipts-policy";

// The app saves a rendered receipt, including a stable first-line label. Only
// match that label so a title in another language never changes the interface.
export function receiptDisplay(
  receipt: { body: string; itemCount: number; contentKeys: string[] },
  removed: ReadonlySet<number> | null,
) {
  const english = /^🧾 TREND RECEIPT\r?\n/.test(receipt.body);
  // On a moderation lookup failure, keep the non-community items available.
  // Never put an unchecked post into the page or its social preview.
  const hidden = removed ?? new Set(receipt.contentKeys.flatMap((key, index) =>
    communityPostIdFromKey(key) === null ? [] : [index],
  ));
  const placeholder = english
    ? "(This post is unavailable.)"
    : removed === null ? "(게시글을 확인할 수 없습니다)" : "(삭제되었거나 숨겨진 글입니다)";
  const count = receipt.itemCount;
  return {
    lang: english ? "en" : "ko",
    body: maskReceiptItems(receipt.body, hidden, placeholder),
    title: english
      ? `Vibenow Trend Receipt · ${count} ${count === 1 ? "item" : "items"}`
      : `Vibenow 트렌드 영수증 · ${count}건`,
    opens: (total: number) => english
      ? `✈ ${total.toLocaleString("en-US")} ${total === 1 ? "person has" : "people have"} opened this receipt`
      : `✈ 이 영수증을 ${total.toLocaleString("ko-KR")}명이 열어봤어요`,
    callout: english ? "Make your own receipt" : "나도 영수증 발행하기",
    description: english
      ? "Share AI trends with VibeNow for Android. Availability varies by country."
      : "Vibenow에서 AI 트렌드를 모아 한 장으로 공유해 보세요",
    download: english ? "Check Google Play" : "앱 받기",
  };
}
