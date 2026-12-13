// Standalone editorial entries selected from reviewed development spans.
// Only add forms that can be tested without the original dialogue.
export const formLabels = {
  past: "Plain past", negative: "Plain negative", pastNegative: "Plain past negative",
  desire: "Desire", te: "Te-form", polite: "Polite non-past", volitional: "Plain volitional",
  potential: "Potential", conditional: "Conditional",
};

const families = {
  食べる: [
    ["past", "食べた", "たべた", "ate"],
    ["te", "食べて", "たべて", "eat and…"],
  ],
  飲む: [
    ["past", "飲んだ", "のんだ", "drank"],
    ["negative", "飲まない", "のまない", "do not drink"],
    ["te", "飲んで", "のんで", "drink and…"],
  ],
  行く: [
    ["past", "行った", "いった", "went"],
    ["negative", "行かない", "いかない", "do not go"],
    ["te", "行って", "いって", "go and…"],
    ["desire", "行きたい", "いきたい", "want to go"],
    ["polite", "行きます", "いきます", "go (polite)"],
    ["volitional", "行こう", "いこう", "let’s go"],
    ["potential", "行ける", "いける", "can go"],
    ["conditional", "行けば", "いけば", "if I go"],
  ],
  見る: [
    ["past", "見た", "みた", "saw"],
    ["te", "見て", "みて", "look and…"],
    ["desire", "見たい", "みたい", "want to see"],
    ["volitional", "見よう", "みよう", "let’s look"],
  ],
  書く: [
    ["past", "書いた", "かいた", "wrote"],
    ["te", "書いて", "かいて", "write and…"],
  ],
  聞く: [
    ["past", "聞いた", "きいた", "heard"],
    ["pastNegative", "聞かなかった", "きかなかった", "did not hear"],
    ["te", "聞いて", "きいて", "listen and…"],
  ],
  帰る: [
    ["past", "帰った", "かえった", "went home"],
    ["negative", "帰らない", "かえらない", "do not go home"],
    ["desire", "帰りたい", "かえりたい", "want to go home"],
    ["volitional", "帰ろう", "かえろう", "let’s go home"],
    ["polite", "帰ります", "かえります", "go home (polite)"],
  ],
  話す: [
    ["past", "話した", "はなした", "spoke"],
    ["negative", "話さない", "はなさない", "do not speak"],
    ["desire", "話したい", "はなしたい", "want to speak"],
  ],
  使う: [
    ["past", "使った", "つかった", "used"],
    ["negative", "使わない", "つかわない", "do not use"],
    ["te", "使って", "つかって", "use and…"],
  ],
  待つ: [
    ["past", "待った", "まった", "waited"],
    ["te", "待って", "まって", "wait and…"],
    ["conditional", "待てば", "まてば", "if I wait"],
  ],
  分かる: [
    ["past", "分かった", "わかった", "understood"],
    ["negative", "分からない", "わからない", "do not understand"],
    ["conditional", "分かれば", "わかれば", "if I understand"],
  ],
  会う: [
    ["past", "会った", "あった", "met"],
    ["desire", "会いたい", "あいたい", "want to meet"],
    ["potential", "会える", "あえる", "can meet"],
  ],
  出る: [
    ["past", "出た", "でた", "left"],
    ["negative", "出ない", "でない", "do not leave"],
    ["pastNegative", "出なかった", "でなかった", "did not leave"],
    ["volitional", "出よう", "でよう", "let’s leave"],
  ],
};

export const studyForms = Object.entries(families).flatMap(([base, forms]) =>
  forms.map(([form, word, reading, meaning]) => ({
    id: `ym:form:${base}:${form}`, base, form, word, reading, meaning,
  })));

export const studyExpressions = [
  ["てください", "please do"],
  ["てみる", "try doing"],
  ["てしまう", "finish doing or do unintentionally"],
  ["ておく", "do in advance"],
  ["てくれる", "do something for me or my group"],
  ["なきゃ", "have to (casual)"],
].map(([word, meaning]) => ({ id: `ym:expression:${word}`, word, reading: word, meaning }));

export const additions = new Map([...studyForms, ...studyExpressions].map(item => [item.id, item]));
const bySurface = new Map([...additions.values()].map(item => [item.word, item]));

export function studyAddition(term) {
  const written = term.units.flatMap(unit => unit.parts).map(piece => piece.text).join("");
  const item = bySurface.get(written);
  if (!item || term.type === "Proper name") return;
  if (written === "なきゃ" && term.glossContext !== "obligation") return;
  if (item.base) {
    if (item.base !== term.lemma || term.formation?.role === "stem") return;
    if (item.base === "行く" && term.masteryReading && term.masteryReading !== "いく") return;
  } else if (term.type !== "Grammar expression" && term.lemma !== written) return;
  return item;
}
