"use strict";

const { badRequest } = require("./errors");
const { existsSync, readFileSync, readdirSync } = require("node:fs");
const path = require("node:path");
const packaged = path.join(__dirname, "editor-assets");
const root = existsSync(packaged) ? packaged : path.join(__dirname, "../..");

function coverFiles() {
  const covers = [];
  function walk(rel) {
    for (const item of readdirSync(path.join(root,rel),{ withFileTypes:true })) {
      const file = rel + "/" + item.name;
      if (item.isDirectory()) walk(file);
      if (item.isFile() && /\.(png|jpe?g|webp)$/i.test(file)) covers.push(file);
    }
  }
  if (existsSync(path.join(root,"covers.json"))) return JSON.parse(readFileSync(path.join(root,"covers.json")));
  walk("images");
  return covers;
}
const covers = coverFiles();
function officialDecks() {
  const dir = path.join(root,"flashcards/decks");
  const source = readFileSync(path.join(dir,"index.js"),"utf8");
  const list = /window\.DECK_FILES\s*=\s*(\[[^\]]*\])/.exec(source);
  if (!list) throw Error("DECK_FILES missing");
  const files = Array.from(list[1].matchAll(/["']([a-zA-Z0-9_-]+(?:\.js)?)["']/g),m => m[1]);
  return files.map(name => {
    const file = name.endsWith(".js") ? name : name + ".js";
    const text = readFileSync(path.join(dir,file),"utf8");
    const start = text.lastIndexOf("\naddDeck(");
    const data = (start < 0 ? text : text.slice(start)).trim().match(/^addDeck\(([\s\S]*)\);?$/);
    if (!data) throw Error("Unknown official deck format");
    const value = JSON.parse(data[1]);
    return { ...value,file };
  });
}
function pageFields(page) {
  const result = {};
  function visit(o,prefix) {
    for (const [k,v] of Object.entries(o)) {
      if (typeof v === "string" && ["title","author","lead","intro","crumb","tag","meta","description","note"].includes(k))
        result[prefix + k] = v;
      else if (v !== null && typeof v === "object") visit(v,prefix + k + ".");
    }
  }
  visit(page,"");
  return result;
}
function cleanWords(words) {
  if (!Array.isArray(words) || !words.length || words.length > 1000) throw badRequest("invalid_cards");
  return words.map(w => {
    const out = {};
    for (const k of ["hanzi","pinyin","translation"]) {
      if (typeof w?.[k] !== "string" || w[k].length > 500 || (k === "hanzi" && !w[k].trim()))
        throw badRequest("invalid_cards");
      out[k] = w[k].trim();
    }
    return out;
  });
}
module.exports = { covers,officialDecks,pageFields,cleanWords };
