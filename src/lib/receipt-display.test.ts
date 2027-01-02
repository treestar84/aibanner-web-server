import assert from "node:assert/strict";
import test from "node:test";
import { receiptDisplay } from "./receipt-display";

const receipt = {
  body: [
    "🧾 TREND RECEIPT", "━━━━━━━━", "No.0001", "━━━━━━━━",
    "01 Highlights", "   https://example.com", "",
    "02 A post", "   Hidden content", "   https://example.com/hidden", "━━━━━━━━",
  ].join("\n"),
  itemCount: 2,
  contentKeys: ["keyword:one", "community:9"],
};

test("English receipts localize metadata, controls and view counts without changing originals", () => {
  const page = receiptDisplay(receipt, new Set());
  assert.equal(page.lang, "en");
  assert.equal(page.body, receipt.body);
  assert.equal(page.title, "Vibenow Trend Receipt · 2 items");
  assert.match(receiptDisplay({ ...receipt, itemCount: 1 }, new Set()).title, /1 item$/);
  assert.equal(page.download, "Check Google Play");
  assert.doesNotMatch(page.callout + page.description, /[가-힣]/);
  assert.match(page.opens(1), /1 person has/);
  assert.match(page.opens(1024), /1,024 people have/);
});

test("a missing moderation result and removed items cannot populate previews with a hidden post", () => {
  for (const missing of [new Set([1]), null]) {
    const page = receiptDisplay(receipt, missing);
    assert.match(page.body, /Highlights/);
    assert.doesNotMatch(page.body, /A post|Hidden content|\/hidden/);
    assert.match(page.body, /This post is unavailable/);
  }
});

test("Korean and legacy receipts keep Korean controls even with English item text", () => {
  for (const header of ["🧾 트렌드 영수증", "Receipt"]) {
    const body = receipt.body.replace("🧾 TREND RECEIPT", header).replace("Highlights", "🧾 TREND RECEIPT");
    const page = receiptDisplay({ ...receipt, body }, new Set([1]));
    assert.equal(page.lang, "ko");
    assert.match(page.body, /삭제되었거나 숨겨진 글입니다/);
    assert.equal(page.download, "앱 받기");
    assert.equal(page.title, "Vibenow 트렌드 영수증 · 2건");
  }
});
