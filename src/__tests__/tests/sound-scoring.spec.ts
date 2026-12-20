import { mkdtempSync, readFileSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import path from 'path';
import { test, expect } from '@playwright/test';
import { SoundIndex } from '../../main/api/search/sound-index';
import { createNameBonus, rankSimilar } from '../../main/api/search/sound-scoring';
import { getTraitDistance, measureTraits } from '../../main/api/search/sound-traits';

const RATE = 48000;
const tone = (seconds: number, frequency: number) =>
  Float32Array.from({ length: seconds * RATE }, (_, i) =>
    Math.sin((2 * Math.PI * frequency * i) / RATE),
  );
const noise = (seconds: number) => {
  let seed = 1;
  return Float32Array.from({ length: seconds * RATE }, () => {
    seed = (seed * 16807) % 2147483647;
    return (seed / 2147483647) * 2 - 1;
  });
};
const measure = (samples: Float32Array) => measureTraits([samples], RATE, samples.length / RATE)!;

test.describe('Sound scoring', () => {
  test('Measures traits', () => {
    const low = measure(tone(1, 150));
    const high = measure(tone(1, 5000));
    expect(low.seconds).toBe(1);
    expect(low.brightness).toBeCloseTo(Math.log2(150), 0);
    expect(high.brightness).toBeCloseTo(Math.log2(5000), 0);
    expect(low.tone.indexOf(Math.max(...low.tone))).toBe(1);
    expect(high.tone.indexOf(Math.max(...high.tone))).toBe(6);
    expect(measure(noise(1)).noisiness).toBeGreaterThan(high.noisiness + 1);
    // Very short ones still have a spectrum, silence doesn't
    expect(measure(tone(0.01, 1000)).brightness).toBeCloseTo(Math.log2(1000), 0);
    expect(measureTraits([new Float32Array(RATE)], RATE, 1)).toBeUndefined();
    expect(measureTraits([], RATE, 0)).toBeUndefined();
  });

  test('Compares traits', () => {
    const low = measure(tone(1, 150));
    expect(getTraitDistance(low, low)).toBe(0);
    const slightlyHigher = getTraitDistance(low, measure(tone(1, 170)));
    expect(slightlyHigher).toBeLessThan(getTraitDistance(low, measure(noise(1))));
    expect(getTraitDistance(low, { ...low, seconds: 60 })).toBeGreaterThan(2);
  });

  test('Moves sounds up by their names', () => {
    const getBonus = createNameBonus('Victory horns');
    expect(getBonus('Pack/victory_horn_02.wav')).toBeCloseTo(0.1);
    expect(getBonus('Pack/Victories/VictoryTheme.wav')).toBeCloseTo(0.05);
    // Only whole words of the file itself
    expect(getBonus('Victory/hornet.wav')).toBe(0);
    expect(createNameBonus('- 12')('12.wav')).toBe(0);
  });

  test('Prefers similar traits and sounds that are not close to everything', () => {
    const traits = measure(tone(1, 150));
    const vector = new Float32Array([1, 0]);
    const other = { similarity: 0.8, vector, traits: measure(noise(1)), name: 'noise' };
    const alike = { similarity: 0.78, vector, traits, name: 'alike' };
    const names = (sounds: { name: string }[]) => sounds.map(({ name }) => name);
    expect(names(rankSimilar([other, alike], traits, []))).toEqual(['alike', 'noise']);
    // Without traits only what the model hears is left
    expect(names(rankSimilar([other, alike], undefined, []))).toEqual(['noise', 'alike']);
    const unmeasured = { similarity: 0.79, vector, name: 'unmeasured' };
    expect(names(rankSimilar([other, unmeasured, alike], traits, []))).toEqual([
      'alike',
      'unmeasured',
      'noise',
    ]);

    const reference = Array.from({ length: 60 }, () => new Float32Array([0.9, 0.1]));
    const hub = { similarity: 0.8, vector, name: 'hub' };
    const distinct = { similarity: 0.75, vector: new Float32Array([0, 1]), name: 'distinct' };
    expect(names(rankSimilar([hub, distinct], undefined, reference))).toEqual(['distinct', 'hub']);
  });

  test('Keeps traits in the index and reads ones without them', async () => {
    const projectDir = mkdtempSync(path.join(tmpdir(), 'dam-sounds-'));
    try {
      const entry = (key: string) => ({ key, path: `${key}.wav`, size: 1, mtimeMs: 1 });
      const index = new SoundIndex(projectDir, 'model', 2);
      index.set(entry('old'), new Float32Array([1, 0]));
      index.set(entry('silent'), new Float32Array([0.6, 0.8]));
      index.set({ ...entry('broken'), error: 'No audio' }, undefined);
      await index.save();
      // The same as before there were traits
      expect(readFileSync(index.filePath, 'latin1')).not.toContain('traits');

      const loaded = new SoundIndex(projectDir, 'model', 2);
      await loaded.load();
      expect(loaded.getEntry('old')!.traits).toBeUndefined();
      const traits = measure(tone(1, 150));
      loaded.setTraits('old', traits);
      loaded.setTraits('silent', undefined);
      loaded.setTraits('unknown', traits);
      await loaded.save();

      const again = new SoundIndex(projectDir, 'model', 2);
      await again.load();
      expect(again.getEntry('old')).toMatchObject({ traits, vector: new Float32Array([1, 0]) });
      expect(again.getEntry('silent')).toMatchObject({ unmeasurable: true });
      expect(again.getEntry('broken')).toMatchObject({ failed: true, error: 'No audio' });
      expect(again.getEntries()).toHaveLength(3);

      const target = new Float32Array([1, 0]);
      const keys = (sounds: { key: string }[]) => sounds.map(({ key }) => key);
      expect(keys(again.query(target, 5))).toEqual(['old', 'silent']);
      const adjusted = again.query(target, 1, ({ key }) => (key === 'silent' ? 1 : 0));
      expect(adjusted).toMatchObject([{ key: 'silent', similarity: expect.closeTo(0.6) }]);
      expect(keys(again.query(target, 5, ({ key }) => (key === 'old' ? undefined : 0)))).toEqual([
        'silent',
      ]);
    } finally {
      rmSync(projectDir, { recursive: true, force: true });
    }
  });
});
