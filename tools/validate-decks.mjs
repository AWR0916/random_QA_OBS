// decks/ のデータを検証する。ブラウザと同じ検証ロジック（assets/deck-schema.js）を使う。
// 使い方: node tools/validate-decks.mjs
// 1件でも不正があれば終了コード 1 で終わる。
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const S = require(join(root, "assets", "deck-schema.js"));
const decksDir = join(root, "decks");

function readJson(file) {
  try {
    return { value: JSON.parse(readFileSync(join(decksDir, file), "utf8")) };
  } catch (e) {
    return { error: `${file}: JSONとして読めません（${e.message}）` };
  }
}

const errors = [];
const index = readJson("index.json");
if (index.error) {
  errors.push(index.error);
} else {
  errors.push(...S.validateIndex(index.value));
  if (Array.isArray(index.value.decks)) {
    const listed = new Set(index.value.decks.map((d) => d.file));
    const loaded = [];
    for (const entry of index.value.decks) {
      const deck = readJson(entry.file);
      if (deck.error) {
        errors.push(deck.error);
        continue;
      }
      const e = S.validateDeck(deck.value, entry.id);
      errors.push(...e);
      if (e.length === 0) loaded.push(deck.value);
    }
    errors.push(...S.validateSet(loaded));
    for (const file of readdirSync(decksDir)) {
      if (file.endsWith(".json") && file !== "index.json" && !listed.has(file)) {
        errors.push(`${file}: index.json に登録されていません`);
      }
    }
  }
}

if (errors.length) {
  console.error(`デッキの検証に失敗しました（${errors.length}件）`);
  for (const e of errors) console.error(`- ${e}`);
  process.exit(1);
}
console.log(`デッキの検証に成功しました（${index.value.decks.length}デッキ）`);
