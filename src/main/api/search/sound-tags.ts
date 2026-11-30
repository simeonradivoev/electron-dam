/** How well a word fits a sound */
export interface WordFit {
  word: string;
  similarity: number;
  /** How many standard deviations more similar it is than other sounds. Undefined if not known. */
  distinctness?: number;
  /** What it's ranked by. Some words are similar to nearly everything, which counts against them. */
  score: number;
  /** If it's known to describe sounds. Other words have to fit better. */
  isSoundWord?: boolean;
}

/** How similar a word is to sounds in general */
export interface Background {
  mean: number;
  deviation: number;
}

/** What the people who made the sound say about it */
export interface SoundContext {
  fileName: string;
  /** Of the file and the pack it's from */
  folders: string;
  /** Of the pack it's from */
  description: string;
}

export interface FittedContext {
  fileName: WordFit[];
  folders: WordFit[];
  description: WordFit[];
}

/** Below this the model doesn't recognize anything */
const MIN_SIMILARITY = 0.2;
const MIN_HEARD_DISTINCTNESS = 1.5;
/** Used when there aren't enough other sounds to compare with */
const MIN_UNCOMPARED_SIMILARITY = 0.3;
const MAX_HEARD = 3;
/** Words have to fit about as well as the best one */
const MAX_DISTANCE = 0.06;

/** The more words there are to choose from, the more of them fit by accident */
const MIN_DISTINCTNESS = { fileName: 2, folders: 2.5, description: 3 };
/** A sound word in the file name is nearly always right, so the sound only has to not disagree */
const MIN_SOUND_WORD_DISTINCTNESS = 0.5;
const MAX_NAMED = 4;
const MAX_DESCRIPTION_WORDS = 60;

export function fitWord(
  word: string,
  similarity: number,
  background: Background | undefined,
  isSoundWord = false,
): WordFit {
  return {
    isSoundWord,
    word,
    similarity,
    distinctness: background && (similarity - background.mean) / (background.deviation || 1),
    score: similarity - (background?.mean ?? 0) / 2,
  };
}

/** The words a text is made of, without numbers and what's too short to mean something */
export function getWords(text: string) {
  return Array.from(
    new Set(
      text
        .replace(/(\p{Ll})(\p{Lu})/gu, '$1 $2')
        .toLowerCase()
        .split(/[^\p{L}]+/u)
        .filter((word) => word.length > 2),
    ),
  );
}

/** Words that could describe a sound. Each is only in the most trusted source that has it. */
export function getContextWords(context: SoundContext) {
  const fileName = getWords(context.fileName);
  const folders = getWords(context.folders).filter((word) => !fileName.includes(word));
  const description = getWords(context.description)
    .filter((word) => !fileName.includes(word) && !folders.includes(word))
    .slice(0, MAX_DESCRIPTION_WORDS);
  return { fileName, folders, description };
}

/** The few words that describe what the model hears */
export function getHeardWords(fits: WordFit[]) {
  const ranked = fits
    .filter(
      ({ similarity, distinctness = Infinity }) =>
        similarity >= MIN_SIMILARITY && distinctness >= MIN_HEARD_DISTINCTNESS,
    )
    .sort((a, b) => b.score - a.score);
  return ranked
    .slice(0, MAX_HEARD)
    .filter(({ score }) => score >= ranked[0].score - MAX_DISTANCE)
    .map(({ word }) => word);
}

/**
 * Names and descriptions are usually right, but also have words that are about something else. The
 * ones that fit this sound clearly better than other sounds are kept. What the model hears by itself
 * fills in when there are none.
 */
export function getSoundTags(context: FittedContext, heard: { tags: string[] }[]) {
  const fits = (source: keyof FittedContext, word: WordFit) => {
    const { similarity, distinctness, isSoundWord } = word;
    if (distinctness === undefined) {
      return similarity >= MIN_UNCOMPARED_SIMILARITY;
    }
    if (source === 'fileName' && isSoundWord && distinctness >= MIN_SOUND_WORD_DISTINCTNESS) {
      return true;
    }
    return similarity >= MIN_SIMILARITY && distinctness >= MIN_DISTINCTNESS[source];
  };
  const named = (Object.keys(MIN_DISTINCTNESS) as (keyof FittedContext)[])
    .flatMap((source) => context[source].filter((word) => fits(source, word)))
    .sort((a, b) => b.score - a.score)
    .slice(0, MAX_NAMED)
    .map(({ word }) => word);
  const others = heard.slice(0, named.length > 0 ? 1 : MAX_HEARD).flatMap(({ tags }) => tags);
  return Array.from(new Set([...named, ...others])).sort();
}

/**
 * Replaces tags that were generated before. Ones the user added stay, and ones they removed don't
 * come back unless they removed all of them.
 */
export function mergeGeneratedTags(
  current: string[],
  previous: string[] | undefined,
  generated: string[],
) {
  const removed =
    current.length > 0 ? (previous ?? []).filter((tag) => !current.includes(tag)) : [];
  const own = current.filter((tag) => !previous?.includes(tag));
  return Array.from(new Set([...own, ...generated.filter((tag) => !removed.includes(tag))]));
}
