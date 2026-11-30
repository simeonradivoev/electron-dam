import { readFile } from 'fs/promises';
import path from 'path';
import { getAssetPath } from '../util';

export const audioTagger = 'Xenova/ast-finetuned-audioset-10-10-0.4593';

let labels: Promise<string[]> | undefined;

/** Everything the audio tagger can say, which are the general kinds of sounds in AudioSet */
export function getAudioTaggerLabels() {
  labels ??= readFile(path.join(getAssetPath('models'), audioTagger, 'config.json'), 'utf8').then(
    (config) =>
      Array.from(
        new Set(
          Object.values<string>(JSON.parse(config).id2label).map((label) => label.toLowerCase()),
        ),
      ),
  );
  return labels;
}

/** Labels list other words for the same, like "whoosh, swoosh, swish" and "zipper (clothing)" */
export function shortenLabel(label: string) {
  return label
    .replace(/\s*\(.*?\)/g, '')
    .split(',')[0]
    .trim();
}
