// デッキ検証ロジックの単体テスト（依存パッケージなし）
// 使い方: node --test（リポジトリ直下で実行。*.test.mjs を自動で探す）
import { test } from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const S = require("../assets/deck-schema.js");

function deck(overrides = {}, questions) {
  return {
    schema: 1,
    id: "sample",
    title: "サンプル",
    idPrefix: "smp",
    badges: {},
    questions: questions || [
      { id: "smp-001", s: "標準", g: "日常", c: "休日", w: "軽", p: false, q: "休みの日は何をする？" },
      { id: "smp-002", s: "標準", g: "締め", c: "答え合わせ", w: "締", p: false, q: "最後にひとこと" }
    ],
    ...overrides
  };
}

test("TEST-101 正しいデッキはエラーなし", () => {
  assert.deepEqual(S.validateDeck(deck(), "sample"), []);
});

test("TEST-102 重さが定義外ならエラー", () => {
  const d = deck();
  d.questions[0].w = "重い";
  assert.equal(S.validateDeck(d, "sample").length, 1);
});

test("TEST-103 問いIDの重複はエラー", () => {
  const d = deck();
  d.questions[1].id = "smp-001";
  assert.match(S.validateDeck(d, "sample").join(), /重複/);
});

test("TEST-104 接頭辞と合わない問いIDはエラー", () => {
  const d = deck();
  d.questions[0].id = "abc-001";
  assert.match(S.validateDeck(d, "sample").join(), /smp-/);
});

test("TEST-105 index.json と id が違えばエラー", () => {
  assert.match(S.validateDeck(deck(), "other").join(), /一致しません/);
});

test("TEST-106 質問文の長さの境界（300文字は可、301文字は不可）", () => {
  const ok = deck();
  ok.questions[0].q = "あ".repeat(300);
  assert.deepEqual(S.validateDeck(ok, "sample"), []);
  const ng = deck();
  ng.questions[0].q = "あ".repeat(301);
  assert.equal(S.validateDeck(ng, "sample").length, 1);
});

test("TEST-107 空白だけの質問文はエラー", () => {
  const d = deck();
  d.questions[0].q = "   ";
  assert.equal(S.validateDeck(d, "sample").length, 1);
});

test("TEST-108 ★予想が真偽値でなければエラー", () => {
  const d = deck();
  d.questions[0].p = 1;
  assert.equal(S.validateDeck(d, "sample").length, 1);
});

test("TEST-109 不明な項目はエラー", () => {
  const d = deck();
  d.questions[0].html = "<b>x</b>";
  assert.match(S.validateDeck(d, "sample").join(), /不明な項目/);
});

test("TEST-110 締めしかないデッキはエラー", () => {
  const d = deck({}, [{ id: "smp-001", s: "標準", g: "締め", c: "締め", w: "締", p: false, q: "最後に一言" }]);
  assert.match(S.validateDeck(d, "sample").join(), /抽選の対象/);
});

test("TEST-111 デッキをまたいだ問いIDの重複はエラー", () => {
  const a = deck();
  const b = deck({ id: "other" });
  assert.equal(S.validateSet([a, b]).length, 2);
});

test("TEST-112 index.json の検証（重複ID・不正なファイル名）", () => {
  const idx = {
    schema: 1,
    decks: [
      { id: "a", file: "a.json", title: "A" },
      { id: "a", file: "../secret.json", title: "B" }
    ]
  };
  const e = S.validateIndex(idx);
  assert.equal(e.length, 2);
});

test("TEST-113 index.json の schema が違えばエラー", () => {
  assert.match(S.validateIndex({ schema: 2, decks: [{ id: "a", file: "a.json", title: "A" }] }).join(), /schema/);
});
