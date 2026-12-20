import { readFile, rename, writeFile } from 'fs/promises';
import { parse } from 'path';
import log from 'electron-log/main';
import { SoundIndex } from './sound-index';
import { getModelFile, isSoundModelReady, soundModel } from './sound-model';
import { dot } from './sound-scoring';
import {
  Background,
  fitWord,
  getContextWords,
  getHeardWords,
  getSoundTags,
  getWords,
  SoundContext,
} from './sound-tags';
import {
  getLabelsHash,
  getPrompt,
  getSoundVocabulary,
  SoundLabel,
  SoundVocabulary,
} from './sound-vocabulary';

const RETRY_MS = 60 * 1000;
/** Sounds that words are compared with, to tell which ones are similar to nearly everything */
const MIN_BACKGROUND = 50;
const MAX_BACKGROUND = 200;
const MAX_KNOWN_WORDS = 5000;
const MAX_WORD_SHARE = 0.1;
/** Reading the labels is quick, but making them the first time isn't worth waiting for */
const MAX_CENTER_WAIT_MS = 2000;

const getLabelsFile = () => getModelFile('labels.json');

async function readLabels(labels: SoundLabel[]): Promise<Float32Array[] | undefined> {
  try {
    const stored: { hash: string; vectors: number[][] } = JSON.parse(
      await readFile(getLabelsFile(), 'utf8'),
    );
    const isCurrent =
      stored.hash === getLabelsHash(labels) &&
      stored.vectors.length === labels.length &&
      stored.vectors.every((vector) => vector.length === soundModel.dimensions);
    return isCurrent ? stored.vectors.map((vector) => Float32Array.from(vector)) : undefined;
  } catch {
    return undefined;
  }
}

/**
 * Describes sounds with words, as the model can only tell how well given words fit. The words are
 * those of the vocabulary, and for tags also the ones in names and descriptions. Searches only use
 * what the words have in common, to find the sounds that fit any of them.
 */
export default class SoundLabels {
  private vocabulary: SoundVocabulary | undefined;

  private loading: Promise<SoundVocabulary> | undefined;

  private lastFailure = 0;

  private center: Float32Array | undefined;

  private vectors = new Map<string, Float32Array>();

  private known = new WeakMap<Float32Array, SoundLabel[]>();

  private sample: Float32Array[] = [];

  private backgrounds = new Map<string, Background>();

  /** In how many file names a word is */
  private wordCounts = new Map<string, number>();

  constructor(
    private readonly embedText: (text: string) => Promise<Float32Array>,
    private readonly index: SoundIndex,
  ) {}

  /** Undefined until the labels are ready, which takes about half a minute the first time */
  getHeard(vector: Float32Array) {
    return this.getHeardLabels(vector)?.map(({ name }) => name);
  }

  /**
   * The middle of all words. Sounds close to it fit nearly every word, so it's taken off what is
   * searched for. Undefined until the labels are ready.
   */
  async getCenter() {
    if (!this.vocabulary && Date.now() - this.lastFailure > RETRY_MS) {
      const loading = this.load().catch((error) => log.warn('Could not load sound labels', error));
      await Promise.race([
        loading,
        new Promise((resolve) => {
          setTimeout(resolve, MAX_CENTER_WAIT_MS);
        }),
      ]);
    }
    const { vocabulary } = this;
    if (vocabulary && !this.center) {
      const center = new Float32Array(soundModel.dimensions);
      vocabulary.labels.forEach((_, key) => {
        this.vectors.get(key)!.forEach((value, i) => {
          center[i] += value / vocabulary.labels.size;
        });
      });
      this.center = center;
    }
    return this.center;
  }

  private getHeardLabels(vector: Float32Array) {
    const { vocabulary } = this;
    if (!vocabulary) {
      if (!this.loading && Date.now() - this.lastFailure > RETRY_MS) {
        this.load().catch((error) => log.warn('Could not load sound labels', error));
      }
      return undefined;
    }
    this.updateSample();
    let heard = this.known.get(vector);
    if (!heard) {
      const words = getHeardWords(
        Array.from(vocabulary.labels.keys(), (key) => this.fit(key, vector)),
      );
      heard = words.map((key) => vocabulary.labels.get(key)!);
      this.known.set(vector, heard);
    }
    return heard;
  }

  async getTags(vector: Float32Array, context: SoundContext) {
    const { soundWords } = await this.load();
    const isSoundWord = (word: string) =>
      soundWords.has(word) || soundWords.has(word.replace(/s$/, ''));
    this.updateSample();
    const words = getContextWords(context);
    const fitAll = async (source: string[]) => {
      // eslint-disable-next-line no-restricted-syntax
      for (const word of source) {
        // eslint-disable-next-line no-await-in-loop
        await this.embed(word);
      }
      return source.map((word) =>
        this.fit(word, vector, isSoundWord(word) && !this.isCommon(word)),
      );
    };
    return getSoundTags(
      {
        fileName: await fitAll(words.fileName),
        folders: await fitAll(words.folders),
        description: await fitAll(words.description),
      },
      this.getHeardLabels(vector) ?? [],
    );
  }

  private fit(word: string, vector: Float32Array, isSoundWord = false) {
    const similarity = dot(this.vectors.get(word)!, vector);
    return fitWord(word, similarity, this.getBackground(word), isSoundWord);
  }

  /** Like the name of who made it, which says nothing about one sound */
  private isCommon(word: string) {
    return (this.wordCounts.get(word) ?? 0) > this.index.size * MAX_WORD_SHARE;
  }

  private getBackground(word: string) {
    if (this.sample.length < MIN_BACKGROUND) {
      return undefined;
    }
    let background = this.backgrounds.get(word);
    if (!background) {
      const wordVector = this.vectors.get(word)!;
      const similarities = this.sample.map((vector) => dot(wordVector, vector));
      const mean = similarities.reduce((sum, value) => sum + value, 0) / similarities.length;
      const variance =
        similarities.reduce((sum, value) => sum + (value - mean) ** 2, 0) / similarities.length;
      background = { mean, deviation: Math.sqrt(variance) };
      this.backgrounds.set(word, background);
    }
    return background;
  }

  /** Grows with the index until it's big enough */
  private updateSample() {
    if (this.sample.length >= MAX_BACKGROUND) {
      return;
    }
    const vectors = this.index.getEntries().flatMap(({ vector }) => (vector ? [vector] : []));
    this.updateWordCounts();
    const size = Math.min(MAX_BACKGROUND, vectors.length);
    if (size >= MIN_BACKGROUND && (size === MAX_BACKGROUND || size >= this.sample.length * 2)) {
      // Spread out, as sounds of the same pack are next to each other
      this.sample = Array.from(
        { length: size },
        (_, i) => vectors[Math.floor((i * vectors.length) / size)],
      );
      this.backgrounds.clear();
      this.known = new WeakMap();
    }
  }

  private updateWordCounts() {
    this.wordCounts.clear();
    this.index.getEntries().forEach((entry) => {
      getWords(parse(entry.path).name).forEach((word) => {
        this.wordCounts.set(word, (this.wordCounts.get(word) ?? 0) + 1);
      });
    });
  }

  private async embed(word: string) {
    if (!this.vectors.has(word)) {
      const vector = await this.embedText(getPrompt(word));
      if (this.vectors.size >= MAX_KNOWN_WORDS) {
        this.forgetWords();
      }
      this.vectors.set(word, vector);
    }
    return this.vectors.get(word)!;
  }

  private forgetWords() {
    const labels = this.vocabulary?.labels;
    Array.from(this.vectors.keys())
      .filter((word) => !labels?.has(word))
      .forEach((word) => {
        this.vectors.delete(word);
        this.backgrounds.delete(word);
      });
  }

  private async load() {
    if (this.vocabulary) {
      return this.vocabulary;
    }
    this.loading ??= this.loadOrEmbed()
      .then((vocabulary) => {
        this.vocabulary = vocabulary;
        return vocabulary;
      })
      .catch((error) => {
        this.lastFailure = Date.now();
        throw error;
      })
      .finally(() => {
        this.loading = undefined;
      });
    return this.loading;
  }

  private async loadOrEmbed() {
    if (!(await isSoundModelReady())) {
      throw new Error('The sound model is not downloaded');
    }
    const vocabulary = await getSoundVocabulary();
    const labels = Array.from(vocabulary.labels.values());
    const stored = await readLabels(labels);
    if (stored) {
      labels.forEach(({ key }, i) => this.vectors.set(key, stored[i]));
      return vocabulary;
    }
    const vectors: number[][] = [];
    // eslint-disable-next-line no-restricted-syntax
    for (const label of labels) {
      // One at a time, so that sounds being indexed don't have to wait for all of them
      // eslint-disable-next-line no-await-in-loop
      const vector = await this.embedLabel(label);
      this.vectors.set(label.key, vector);
      vectors.push(Array.from(vector, (value) => Number(value.toFixed(5))));
    }
    const tempPath = `${getLabelsFile()}.tmp`;
    await writeFile(tempPath, JSON.stringify({ hash: getLabelsHash(labels), vectors }));
    await rename(tempPath, getLabelsFile());
    return vocabulary;
  }

  /** In the middle of everything that's said about it */
  private async embedLabel({ texts }: SoundLabel) {
    const sum = new Float32Array(soundModel.dimensions);
    // eslint-disable-next-line no-restricted-syntax
    for (const text of texts) {
      // eslint-disable-next-line no-await-in-loop
      (await this.embedText(text)).forEach((value, i) => {
        sum[i] += value;
      });
    }
    const length = Math.hypot(...sum);
    return sum.map((value) => value / length);
  }
}
