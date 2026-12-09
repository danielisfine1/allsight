// Answer normalisation (02 §4.1). Matching runs on an NFKC copy of the answer,
// but every span we report points into the original text, as the provider sent
// it (UTF-16 offsets, the way JavaScript and the UI slice strings). So the
// normalised text carries a map back to the original.
//
// Lists are recorded from the markdown: each top-level list item's range, so a
// mention can say "item 2 of a list" (list_rank). An item line indented by two
// or more spaces is nested and belongs to the top-level item above it.

export type ListItem = {
  /** Which list in the answer (0-based, in order). */
  list: number;
  /** 1-based position of the item within its list. */
  index: number;
  ordered: boolean;
  /** Range in the original text, [start, end). */
  start: number;
  end: number;
};

export type NormalizedAnswer = {
  original: string;
  /** NFKC of the original. */
  text: string;
  /** toOriginal[i] = offset in `original` of `text[i]`; one extra entry for the end. */
  toOriginal: number[];
  lists: ListItem[];
};

const graphemes = new Intl.Segmenter("und", { granularity: "grapheme" });

export function normalizeAnswer(original: string): NormalizedAnswer {
  let text = "";
  const toOriginal: number[] = [];
  // Per grapheme cluster, so combining marks compose with their base character
  // and every normalised character maps back to the cluster it came from.
  for (const { segment, index } of graphemes.segment(original)) {
    const normalized = segment.normalize("NFKC");
    for (let i = 0; i < normalized.length; i++) toOriginal.push(index);
    text += normalized;
  }
  toOriginal.push(original.length);
  return { original, text, toOriginal, lists: findListItems(original) };
}

/** Maps a [start, end) range of the normalised text back to the original. */
export function originalRange(answer: NormalizedAnswer, start: number, end: number): { start: number; end: number } {
  const from = answer.toOriginal[start] ?? answer.original.length;
  // The end is exclusive: take the original offset just past the last character.
  const lastChar = answer.toOriginal[end - 1];
  let to = answer.original.length;
  if (lastChar !== undefined) {
    for (let i = end; i < answer.toOriginal.length; i++) {
      const offset = answer.toOriginal[i]!;
      if (offset > lastChar) {
        to = offset;
        break;
      }
    }
  }
  return { start: from, end: Math.max(from, to) };
}

const ITEM = /^( *)(?:[-*+•]|\d{1,3}[.)])[ \t]+\S/;

function findListItems(original: string): ListItem[] {
  const items: ListItem[] = [];
  let listIndex = -1;
  let inList = false;
  let current: ListItem | undefined;
  let offset = 0;

  for (const line of original.split("\n")) {
    const lineEnd = offset + line.length;
    const match = ITEM.exec(line);
    const indent = match?.[1]?.length ?? (line.length - line.trimStart().length);
    const blank = line.trim() === "";

    if (match && indent < 2) {
      if (!inList) {
        listIndex += 1;
        inList = true;
      }
      const ordered = /^\s*\d/.test(line);
      current = {
        list: listIndex,
        index: items.filter((item) => item.list === listIndex).length + 1,
        ordered,
        start: offset,
        end: lineEnd,
      };
      items.push(current);
    } else if (inList && current && (blank || indent >= 2)) {
      // A blank line or an indented line (continuation or nested item) stays in the item.
      if (!blank) current.end = lineEnd;
    } else if (!blank) {
      // A paragraph, heading or table at the margin ends the list.
      inList = false;
      current = undefined;
    }
    offset = lineEnd + 1;
  }
  return items;
}

/** The top-level list item that contains an original-text offset, if any. */
export function listItemAt(answer: NormalizedAnswer, offset: number): ListItem | undefined {
  return answer.lists.find((item) => offset >= item.start && offset < item.end);
}
