import { createHash } from 'crypto';
import { readFile } from 'fs/promises';
import path from 'path';
import { getAssetPath } from '../../util';
import { getAudioTaggerLabels, shortenLabel } from '../audio-tagger';

/** A kind of sound */
export interface SoundLabel {
  key: string;
  name: string;
  tags: string[];
  /** What it's called and how it's described */
  texts: string[];
}

export interface SoundVocabulary {
  labels: Map<string, SoundLabel>;
  /** Words that describe sounds, so not everything that can be in a name */
  soundWords: Set<string>;
}

interface Ucs {
  categories: {
    category: string;
    subcategory: string;
    explanation: string;
    synonyms: string[];
  }[];
}

const isWord = (text: string) => /^\p{L}+$/u.test(text);

export const getPrompt = (text: string) => `This is a sound of ${text}.`;

/**
 * The categories of the Universal Category System, which sound libraries are organized with, and the
 * labels of AudioSet, which has more kinds of music.
 */
export async function getSoundVocabulary(): Promise<SoundVocabulary> {
  const [ucs, audioSet] = await Promise.all([
    readFile(path.join(getAssetPath('ucs.json')), 'utf8').then((json): Ucs => JSON.parse(json)),
    getAudioTaggerLabels(),
  ]);
  const labels = [
    ...ucs.categories.map(({ category, subcategory, explanation }): SoundLabel => {
      const tags = subcategory === 'misc' ? [category] : [category, subcategory];
      const texts = [getPrompt(`${category} ${subcategory}`), explanation].filter(Boolean);
      return { key: `ucs:${category} ${subcategory}`, name: tags.join(' '), tags, texts };
    }),
    ...audioSet.map((label): SoundLabel => {
      const name = shortenLabel(label);
      return { key: `audioset:${label}`, name, tags: [name], texts: [getPrompt(label)] };
    }),
  ];
  const soundWords = ucs.categories.flatMap(({ category, subcategory, synonyms }) =>
    [category, subcategory, ...synonyms].filter(isWord),
  );
  return {
    labels: new Map(labels.map((label) => [label.key, label])),
    soundWords: new Set(soundWords),
  };
}

export function getLabelsHash(labels: SoundLabel[]) {
  return createHash('md5')
    .update(JSON.stringify(labels.map(({ key, texts }) => [key, texts])))
    .digest('hex');
}
