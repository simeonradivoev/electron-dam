import { readFile, rename, writeFile } from 'fs/promises';
import log from 'electron-log/main';
import { getModelFile, isSoundModelReady, soundModel } from './sound-model';

/**
 * Words that sounds get compared with, to show what the model hears in them. Words that end up on
 * nearly everything were left out, like "bear" and "cash register".
 */
const LABELS = (
  'footsteps;footsteps on gravel;door opening;door closing;door creak;glass breaking;glass clink;' +
  'wood impact;wood breaking;metal impact;metal scrape;metal clang;stone impact;rocks falling;' +
  'punch;body impact;bone crack;sword swing;sword clash;whoosh;bow and arrow;gunshot;' +
  'automatic gunfire;gun reload;silenced gunshot;laser;explosion;fire crackling;fireball;' +
  'magic spell;magic chime;electricity zap;power up;power down;teleport;riser;sub bass drop;' +
  'cinematic boom;water splash;water drip;stream of water;underwater;ocean waves;rain;thunder;' +
  'wind;snow;ice cracking;bubbles;mud;slime squelch;forest ambience;birds chirping;insects;frogs;' +
  'crowd;cheering;applause;city traffic;room tone;cave ambience;horror ambience;spaceship hum;' +
  'engine;car driving by;car horn;tires screech;motorcycle;train;airplane;helicopter;machine;' +
  'servo motor;fan;hydraulics;steam hiss;alarm;siren;beep;computer interface;error buzzer;' +
  'button click;switch;typing;pop;notification;coin;slot machine;card shuffling;dice;' +
  'success jingle;item pickup;paper;cloth rustle;leather;zipper;bag;chain rattle;keys jingling;' +
  'coins jingling;chest opening;lock;lever;gears;clock ticking;bell;church bell;gong;cymbal;drum;' +
  'drum loop;kick drum;snare drum;hi-hat;percussion;piano;guitar;electric guitar;bass guitar;' +
  'strings;violin;brass;trumpet;flute;organ;synth pad;synth lead;synth bass;arpeggio;choir;' +
  'orchestral music;electronic music;rock music;ambient music;chiptune music;8-bit sound;jazz;' +
  'folk music;male singing;female singing;child voice;man speaking;woman speaking;' +
  'robotic speech;whisper;scream;grunt;pain grunt;breathing;laughing;crying;cough;eating;drinking;' +
  'snoring;heartbeat;burp;monster growl;monster roar;zombie groan;ghost;dragon;alien creature;' +
  'dog barking;cat meow;horse;sheep;chicken;wolf howl;lion roar;snake hiss;bird caw;bat wings;' +
  'flapping wings;rat squeak;radio static;glitch;noise;tape;camera shutter;vehicle starting;' +
  'digging;sawing;hammering;drilling;chopping wood;sandpaper;pouring liquid;cooking sizzle;' +
  'balloon;fireworks;rope;bouncing ball;spring boing;cartoon slide whistle;whistle;hand clap;' +
  'finger snap;shower;baby;reverse swell;long drone;short tick;deep rumble;high-pitched squeal'
).split(';');

const MAX_LABELS = 3;
/** Below this the model doesn't recognize anything */
const MIN_SIMILARITY = 0.2;
/** Labels have to fit about as well as the best one */
const MAX_DISTANCE = 0.06;
const RETRY_MS = 60 * 1000;

const getLabelsFile = () => getModelFile('labels.json');

async function readLabels(): Promise<number[][] | undefined> {
  try {
    const { labels, vectors } = JSON.parse(await readFile(getLabelsFile(), 'utf8'));
    const isCurrent =
      JSON.stringify(labels) === JSON.stringify(LABELS) &&
      vectors.length === LABELS.length &&
      vectors.every((vector: number[]) => vector.length === soundModel.dimensions);
    return isCurrent ? vectors : undefined;
  } catch {
    return undefined;
  }
}

function findLabels(vector: Float32Array, vectors: number[][]) {
  const ranked = vectors
    .map((label, i) => ({
      name: LABELS[i],
      similarity: label.reduce((sum, value, j) => sum + value * vector[j], 0),
    }))
    .sort((a, b) => b.similarity - a.similarity);
  const minimum = Math.max(MIN_SIMILARITY, ranked[0].similarity - MAX_DISTANCE);
  return ranked
    .slice(0, MAX_LABELS)
    .filter(({ similarity }) => similarity >= minimum)
    .map(({ name }) => name);
}

/**
 * Describes sounds with words. Only meant for people to see what the model hears, searches compare
 * the sounds themselves. Nothing is stored in the project, as they can be made from the index.
 */
export default class SoundLabels {
  private vectors: number[][] | undefined;

  private known = new WeakMap<Float32Array, string[]>();

  private loading = false;

  private lastFailure = 0;

  constructor(private readonly embedText: (text: string) => Promise<Float32Array>) {}

  /** Undefined until the labels are ready, which takes a few seconds the first time */
  get(vector: Float32Array) {
    if (!this.vectors) {
      this.load();
      return undefined;
    }
    let labels = this.known.get(vector);
    if (!labels) {
      labels = findLabels(vector, this.vectors);
      this.known.set(vector, labels);
    }
    return labels;
  }

  private async load() {
    if (this.loading || Date.now() - this.lastFailure < RETRY_MS) {
      return;
    }
    this.loading = true;
    try {
      this.vectors = await this.loadOrEmbed();
    } catch (error) {
      this.lastFailure = Date.now();
      log.warn('Could not load sound labels', error);
    } finally {
      this.loading = false;
    }
  }

  private async loadOrEmbed() {
    if (!(await isSoundModelReady())) {
      throw new Error('The sound model is not downloaded');
    }
    const stored = await readLabels();
    if (stored) {
      return stored;
    }
    const vectors: number[][] = [];
    // eslint-disable-next-line no-restricted-syntax
    for (const label of LABELS) {
      // One at a time, so that sounds being indexed don't have to wait for all of them
      // eslint-disable-next-line no-await-in-loop
      vectors.push(Array.from(await this.embedText(`This is a sound of ${label}.`)));
    }
    const tempPath = `${getLabelsFile()}.tmp`;
    await writeFile(tempPath, JSON.stringify({ labels: LABELS, vectors }));
    await rename(tempPath, getLabelsFile());
    return vectors;
  }
}
