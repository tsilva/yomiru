// Keep the dictionary text intact for study identities and sense scoring.
// Only shorten known wording and trailing examples, never usage restrictions.
export function shortGloss(gloss) {
  if (gloss === "to aim at (for, to do, to become)") return "to aim for";
  return gloss.replace(/ +\(e\.g\. [^()]+\)$/u, "");
}

export function tooltipMeanings(glosses, groups, formGloss, inflect) {
  // A fallback dictionary can order the same meanings differently. Its
  // leading definition must still be the one selected by the lookup.
  const source = groups?.some(row => row.includes(glosses[0])) ? groups : glosses.map(gloss => [gloss]);
  const render = formGloss ? inflect : shortGloss;
  const meaningGroups = source.map(row => row.map(render).filter(Boolean)).filter(row => row.length);
  const primary = formGloss || (glosses.length ? shortGloss(glosses[0]) : undefined);
  return { primary, meaningGroups };
}
