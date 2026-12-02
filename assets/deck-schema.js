/*
 * デッキデータの検証（ブラウザと Node.js の両方で使う）
 *
 * デッキは外部入力として扱い、形式・範囲・長さをここで検証する。
 * 1件でも不正があればそのデッキ全体を不採用にする（Fail Closed）。
 */
(function (root, factory) {
  "use strict";
  var api = factory();
  if (typeof module === "object" && module.exports) {
    module.exports = api;
  } else {
    root.DeckSchema = api;
  }
})(typeof self !== "undefined" ? self : this, function () {
  "use strict";

  var SCHEMA_VERSION = 1;
  var WEIGHTS = ["軽", "中", "深", "締"];
  var ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;
  var FILE_RE = /^[a-z0-9][a-z0-9-]{0,39}\.json$/;
  var LIMITS = { title: 60, footer: 40, label: 20, q: 300, d: 300 };

  function isObj(v) {
    return v !== null && typeof v === "object" && !Array.isArray(v);
  }
  function str(v, min, max) {
    return typeof v === "string" && v.trim().length >= min && v.length <= max;
  }

  /** index.json を検証する。戻り値は日本語のエラー文の配列（空なら正常）。 */
  function validateIndex(x) {
    var e = [];
    if (!isObj(x)) return ["index.json がオブジェクトではありません"];
    if (x.schema !== SCHEMA_VERSION) e.push("index.json: schema は " + SCHEMA_VERSION + " である必要があります");
    if (x.footer !== undefined && !str(x.footer, 0, LIMITS.footer)) e.push("index.json: footer は " + LIMITS.footer + " 文字以内の文字列です");
    if (!Array.isArray(x.decks) || x.decks.length === 0) {
      e.push("index.json: decks が空です");
      return e;
    }
    var ids = {}, files = {};
    x.decks.forEach(function (d, i) {
      var at = "index.json decks[" + i + "]";
      if (!isObj(d)) { e.push(at + ": オブジェクトではありません"); return; }
      if (!ID_RE.test(d.id || "")) e.push(at + ": id は英小文字・数字・ハイフンで40文字以内です");
      else if (ids[d.id]) e.push(at + ": id「" + d.id + "」が重複しています");
      else ids[d.id] = 1;
      if (!FILE_RE.test(d.file || "")) e.push(at + ": file は decks/ 直下の英小文字のJSONファイル名です");
      else if (files[d.file]) e.push(at + ": file「" + d.file + "」が重複しています");
      else files[d.file] = 1;
      if (!str(d.title, 1, LIMITS.title)) e.push(at + ": title は1〜" + LIMITS.title + "文字です");
      if (d.default !== undefined && typeof d.default !== "boolean") e.push(at + ": default は true / false です");
    });
    return e;
  }

  /** デッキ本体を検証する。expectId を渡すと index.json の id と一致するかも見る。 */
  function validateDeck(x, expectId) {
    var e = [];
    var name = expectId ? "デッキ「" + expectId + "」" : "デッキ";
    if (!isObj(x)) return [name + ": オブジェクトではありません"];
    if (x.schema !== SCHEMA_VERSION) e.push(name + ": schema は " + SCHEMA_VERSION + " である必要があります");
    if (!ID_RE.test(x.id || "")) e.push(name + ": id が不正です");
    if (expectId && x.id !== expectId) e.push(name + ": id「" + x.id + "」が index.json と一致しません");
    if (!str(x.title, 1, LIMITS.title)) e.push(name + ": title は1〜" + LIMITS.title + "文字です");
    if (!/^[a-z0-9]{1,8}$/.test(x.idPrefix || "")) e.push(name + ": idPrefix は英小文字・数字の8文字以内です");
    if (x.badges !== undefined) {
      if (!isObj(x.badges)) e.push(name + ": badges はオブジェクトです");
      else Object.keys(x.badges).forEach(function (k) {
        if (!str(k, 1, LIMITS.label) || !str(x.badges[k], 1, LIMITS.label)) e.push(name + ": badges「" + k + "」は1〜" + LIMITS.label + "文字です");
      });
    }
    if (!Array.isArray(x.questions) || x.questions.length === 0) {
      e.push(name + ": questions が空です");
      return e;
    }
    var seen = {}, pool = 0;
    x.questions.forEach(function (q, i) {
      var at = name + " " + (i + 1) + "問目";
      if (!isObj(q)) { e.push(at + ": オブジェクトではありません"); return; }
      if (!ID_RE.test(q.id || "")) e.push(at + ": id が不正です");
      else if (seen[q.id]) e.push(at + ": id「" + q.id + "」が重複しています");
      else seen[q.id] = 1;
      if (ID_RE.test(q.id || "") && x.idPrefix && q.id.indexOf(x.idPrefix + "-") !== 0) e.push(at + ": id は「" + x.idPrefix + "-」で始めてください");
      ["s", "g", "c"].forEach(function (k) {
        if (!str(q[k], 1, LIMITS.label)) e.push(at + ": " + ({ s: "出題元", g: "ジャンル", c: "カテゴリ" })[k] + "は1〜" + LIMITS.label + "文字です");
      });
      if (WEIGHTS.indexOf(q.w) < 0) e.push(at + ": 重さは " + WEIGHTS.join("・") + " のどれかです");
      if (typeof q.p !== "boolean") e.push(at + ": ★予想（p）は true / false です");
      if (!str(q.q, 1, LIMITS.q)) e.push(at + ": 質問文は1〜" + LIMITS.q + "文字です");
      if (q.d !== undefined && !str(q.d, 1, LIMITS.d)) e.push(at + ": 深掘りは1〜" + LIMITS.d + "文字です（不要なら項目ごと削除）");
      if (q.w !== "締") pool++;
      Object.keys(q).forEach(function (k) {
        if (["id", "s", "g", "c", "w", "p", "q", "d"].indexOf(k) < 0) e.push(at + ": 不明な項目「" + k + "」があります");
      });
    });
    if (pool === 0 && e.length === 0) e.push(name + ": 抽選の対象になる問い（重さが締以外）が1問もありません");
    return e;
  }

  /** 読み込んだ複数デッキの組み合わせを検証する（問いIDがデッキをまたいで重複しないこと）。 */
  function validateSet(decks) {
    var e = [], seen = {};
    decks.forEach(function (d) {
      d.questions.forEach(function (q) {
        if (seen[q.id]) e.push("問いID「" + q.id + "」が「" + seen[q.id] + "」と「" + d.id + "」で重複しています");
        else seen[q.id] = d.id;
      });
    });
    return e;
  }

  return {
    SCHEMA_VERSION: SCHEMA_VERSION,
    WEIGHTS: WEIGHTS.slice(),
    LIMITS: LIMITS,
    ID_RE: ID_RE,
    validateIndex: validateIndex,
    validateDeck: validateDeck,
    validateSet: validateSet
  };
});
