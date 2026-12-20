import { FileType } from '../../../shared/constants';
import { getEntry } from './Orama';
import getAlternatesKey from './alternates';
import { findSimilarSounds, searchSounds } from './sound-api';

export interface SoundHit {
  key: string;
  entry: SearchEntrySchema;
  similarity: number;
}

export interface RankedEntry {
  entry: SearchEntrySchema;
  score: number;
  soundSimilarity?: number;
}

const MAX_SOUNDS = 200;
/** Sounds below this usually have nothing to do with the query */
const MIN_SIMILARITY = 0.15;
/** Higher next to text results, as every sound is a little similar to any word */
const MIN_MIXED_SIMILARITY = 0.3;

const RANK_OFFSET = 60;
/** Below 1 so that names that match come before sounds that may match */
const SOUND_WEIGHT = 0.8;

function toHits(sounds: { key: string; path: string; similarity: number }[] | undefined) {
  return (sounds ?? []).flatMap(({ key, path, similarity }): SoundHit[] => {
    const entry = getEntry(path);
    return entry && similarity >= MIN_SIMILARITY ? [{ key, entry, similarity }] : [];
  });
}

/** Names are only for when nothing else looks at them */
export async function findSounds(query: string, useNames = false) {
  return toHits(await searchSounds(query, MAX_SOUNDS, useNames));
}

export async function findSoundsLike(path: string) {
  const entry = getEntry(path);
  if (entry?.fileType !== FileType.Audio) {
    return [];
  }
  return toHits(await findSimilarSounds(entry, MAX_SOUNDS));
}

export function rankSounds(sounds: SoundHit[]): RankedEntry[] {
  return sounds.map(({ entry, similarity }) => ({
    entry,
    score: similarity,
    soundSimilarity: similarity,
  }));
}

/**
 * Puts sounds that match between the entries found by text. Entries found by both move up, in all
 * of their formats.
 */
export function mixSounds(
  text: { document: SearchEntrySchema; score: number }[],
  sounds: SoundHit[],
  onlyAudio: boolean,
): RankedEntry[] {
  const weight = onlyAudio ? 1 : SOUND_WEIGHT;
  const matching = new Map(
    sounds
      .filter(({ similarity }) => similarity >= MIN_MIXED_SIMILARITY)
      .map((sound, i) => [sound.key, { ...sound, rank: weight / (RANK_OFFSET + i) }]),
  );
  const found = new Set<string>();
  const ranked = text.map(({ document: entry, score }, i) => {
    const key = getAlternatesKey(entry);
    const sound = entry.isVirtual ? undefined : matching.get(key);
    if (sound) {
      found.add(key);
    }
    return {
      rank: 1 / (RANK_OFFSET + i) + (sound?.rank ?? 0),
      result: { entry, score, soundSimilarity: sound?.similarity },
    };
  });
  matching.forEach(({ key, entry, similarity, rank }) => {
    if (!found.has(key)) {
      ranked.push({ rank, result: { entry, score: similarity, soundSimilarity: similarity } });
    }
  });
  return ranked.sort((a, b) => b.rank - a.rank).map(({ result }) => result);
}
