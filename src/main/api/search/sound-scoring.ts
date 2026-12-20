import path from 'path';
import { getWords } from './sound-tags';
import { getTraitDistance, SoundTraits } from './sound-traits';

/** How much a sound moves up when its name has all words of the query */
const NAME_BONUS = 0.1;
/** Fewer say little about which sounds are similar to everything */
const MIN_REFERENCE = 50;
const NEIGHBORS = 10;
/** Copies of a sound don't make it similar to everything */
const SAME_SOUND = 0.9999;
const TRAIT_WEIGHT = 0.04;

export function dot(a: Float32Array, b: Float32Array) {
  let sum = 0;
  for (let i = 0; i < a.length; i += 1) {
    sum += a[i] * b[i];
  }
  return sum;
}

const toSingular = (word: string) => word.replace(/s$/, '');

/** For finding by sound, where names help with words that are more of an idea, like "victory" */
export function createNameBonus(query: string) {
  const queried = new Set(getWords(query).map(toSingular));
  return (filePath: string) => {
    if (queried.size === 0) {
      return 0;
    }
    const named = new Set(getWords(path.parse(filePath).name).map(toSingular));
    const matching = Array.from(queried).filter((word) => named.has(word)).length;
    return (NAME_BONUS * matching) / queried.size;
  };
}

/** Kept as long as the sounds they were compared with, as it's most of the work */
const hubness = new WeakMap<Float32Array[], WeakMap<Float32Array, number>>();

/** How similar a sound is to its closest neighbors. Some are close to nearly everything. */
function getHubness(vector: Float32Array, reference: Float32Array[]) {
  const known = hubness.get(reference) ?? new WeakMap<Float32Array, number>();
  hubness.set(reference, known);
  const stored = known.get(vector);
  if (stored !== undefined) {
    return stored;
  }
  const closest = reference
    .map((other) => dot(vector, other))
    .filter((similarity) => similarity < SAME_SOUND)
    .sort((a, b) => b - a)
    .slice(0, NEIGHBORS);
  const value = closest.reduce((sum, similarity) => sum + similarity, 0) / (closest.length || 1);
  known.set(vector, value);
  return value;
}

export interface SimilarCandidate {
  similarity: number;
  vector: Float32Array;
  traits?: SoundTraits;
}

/**
 * Orders sounds by how similar they are to another one. Sounds that are close to everything come
 * later, and so do ones with a different length, brightness, noisiness or tone.
 */
export function rankSimilar<T extends SimilarCandidate>(
  candidates: T[],
  traits: SoundTraits | undefined,
  reference: Float32Array[],
): T[] {
  const distances = candidates.map((candidate) =>
    traits && candidate.traits ? getTraitDistance(traits, candidate.traits) : undefined,
  );
  const known = distances.filter((distance) => distance !== undefined);
  // Ones that weren't measured yet should be neither better nor worse off
  const average = known.reduce((sum, distance) => sum + distance, 0) / (known.length || 1);
  const compareHubs = reference.length >= MIN_REFERENCE;
  return candidates
    .map((candidate, i) => ({
      candidate,
      score:
        2 * candidate.similarity -
        (compareHubs ? getHubness(candidate.vector, reference) : 0) -
        TRAIT_WEIGHT * (distances[i] ?? average),
    }))
    .sort((a, b) => b.score - a.score)
    .map(({ candidate }) => candidate);
}
