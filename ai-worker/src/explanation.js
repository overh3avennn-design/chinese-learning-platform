import { badAnswer, str, list, CJK } from "./util.js";

export function normalizeExplanation(o, data) {
  const meaning = str(o && o.meaning, 600);
  if (!meaning) throw badAnswer("explain-word without meaning");
  return {
    word: str(data.word, 30),
    pinyin: str(o.pinyin, 60),
    partOfSpeech: str(o.partOfSpeech, 60),
    meaning,
    examples: list(o.examples).map((e) => ({
      zh: str(e && e.zh, 120),
      pinyin: str(e && e.pinyin, 240),
      ru: str(e && e.ru, 300)
    })).filter((e) => e.zh && e.pinyin && e.ru && CJK.test(e.zh)).slice(0, 3),
    synonyms: list(o.synonyms).map((s) => ({
      word: str(s && s.word, 20),
      pinyin: str(s && s.pinyin, 60),
      difference: str(s && s.difference, 400)
    })).filter((s) => s.word && s.pinyin && s.difference && CJK.test(s.word)).slice(0, 3),
    note: str(o.note, 500)
  };
}

// Parse at field boundaries only. Never pass a model token or a repaired string
// to the renderer. The original, complete document is validated again at EOF.
export function explanationStream(task, data) {
  let source = "", offset = 0, start = -1, quoted = false, escaped = false;
  let previous = "", updates = 0, valueString = false, last = "";
  const stack = [];
  function snapshot(result, emit) {
    const signature = JSON.stringify(result);
    if (signature !== previous) {
      previous = signature;
      emit(result);
    }
  }
  return {
    push(delta, emit) {
      source += delta;
      let candidate;
      // The schema contains four scalar fields and at most six list entries.
      // Bound the work on a malformed response containing many extra fields.
      for (; offset < source.length && updates < 24; offset++) {
        const ch = source[offset];
        if (start < 0) {
          if (ch === "{") { start = offset; stack.push("}"); }
          continue;
        }
        let suffix;
        if (quoted) {
          if (escaped) escaped = false;
          else if (ch === "\\") escaped = true;
          else if (ch === '"') {
            quoted = false;
            if (stack.length === 1 && valueString) suffix = "}";
          }
        } else if (ch === '"') {
          quoted = true;
          valueString = last === ":";
        } else if (ch === "{" || ch === "[") {
          stack.push(ch === "{" ? "}" : "]");
        } else if (ch === "}" || ch === "]") {
          if (stack.pop() !== ch) throw Error("invalid_structure");
          if (ch === "}" && stack.length === 2 && stack[1] === "]") suffix = "]}";
        }
        if (!quoted && !/\s/.test(ch)) last = ch;
        if (suffix) {
          updates++;
          candidate = source.slice(start, offset + 1) + suffix;
        }
      }
      // If the provider delivered several sections together, publish them together.
      if (candidate) {
        const value = JSON.parse(candidate);
        if (str(value.meaning)) snapshot(normalizeExplanation(value, data), emit);
      }
    },
    finish(reason, emit) {
      if (reason !== "stop") throw Error("incomplete_explanation");
      snapshot(task.result(source, {}, data), emit);
    }
  };
}
