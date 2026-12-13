const han = /[\p{Script=Han}々〆〻]/u;
const writtenRuns = /[\p{Script=Han}々〆〻]+|[^\p{Script=Han}々〆〻]+/gu;
const kana = /^[\p{Script=Hiragana}\p{Script=Katakana}ー]+$/u;
const hiragana = text => text.replace(/[ァ-ヶ]/gu, char => String.fromCharCode(char.charCodeAt(0) - 0x60));

export function alignedRuby(segment, reading) {
  if (!reading || !han.test(segment)) return [{ text: segment }];
  const runs = segment.match(writtenRuns);
  const memo = new Map();
  const ambiguous = Symbol("ambiguous reading");

  function align(index, offset) {
    if (index === runs.length) return offset === reading.length ? [] : null;
    const key = `${index}:${offset}`;
    if (memo.has(key)) return memo.get(key);
    const text = runs[index];
    let result = null;
    if (han.test(text)) {
      for (let stop = offset + 1; stop <= reading.length; stop++) {
        const atom = reading.slice(offset, stop);
        if (!kana.test(atom)) break;
        const rest = align(index + 1, stop);
        if (!rest) continue;
        if (result || rest === ambiguous) { result = ambiguous; break; }
        result = [{ text, reading: atom }, ...rest];
      }
    } else {
      const literal = hiragana(text.normalize("NFKC"));
      if (reading.startsWith(literal, offset)) {
        const rest = align(index + 1, offset + literal.length);
        result = rest === ambiguous ? ambiguous : rest && [{ text }, ...rest];
      }
    }
    memo.set(key, result);
    return result;
  }

  const result = align(0, 0);
  return result && result !== ambiguous ? result : [{ text: segment }];
}
