import { test, expect } from '@playwright/test';
import {
  fitWord,
  getContextWords,
  getHeardWords,
  getSoundTags,
  getWords,
  mergeGeneratedTags,
} from '../../main/api/search/sound-tags';

const background = { mean: 0.1, deviation: 0.05 };
const fit = (word: string, similarity: number) => fitWord(word, similarity, background);

test.describe('Sound tags', () => {
  test('Splits names into words', () => {
    expect(getWords('gun_rifleShot_03 (HQ)')).toEqual(['gun', 'rifle', 'shot']);
    expect(getContextWords({ fileName: 'Door', folders: 'Door Pack', description: '' })).toEqual({
      fileName: ['door'],
      folders: ['pack'],
      description: [],
    });
  });

  test('Only describes what is heard', () => {
    expect(getHeardWords([fit('rain', 0.21), fit('roar', 0.4), fit('growl', 0.36)])).toEqual([
      'roar',
      'growl',
    ]);
    expect(getHeardWords([fit('rain', 0.1)])).toEqual([]);
    expect(getHeardWords([])).toEqual([]);
  });

  test('Ranks words that fit everything lower', () => {
    const common = fitWord('music', 0.36, { mean: 0.3, deviation: 0.05 });
    expect(getHeardWords([common, fit('piano', 0.35)])).toEqual(['piano']);
  });

  test('Keeps words from names that fit the sound', () => {
    const none = { folders: [], description: [] };
    const heard = [{ tags: ['metal', 'clang'] }, { tags: ['bang'] }];
    expect(
      getSoundTags({ fileName: [fit('sword', 0.3), fit('dark', 0.15)], ...none }, heard),
    ).toEqual(['clang', 'metal', 'sword']);
    // A voice that only mentions it
    expect(
      getSoundTags({ fileName: [fit('horse', 0.05)], ...none }, [{ tags: ['speech'] }]),
    ).toEqual(['speech']);
  });

  test('Trusts file names more than packs and descriptions', () => {
    const word = fit('thunder', 0.22);
    const empty = { fileName: [], folders: [], description: [] };
    expect(getSoundTags({ ...empty, fileName: [word] }, [])).toEqual(['thunder']);
    expect(getSoundTags({ ...empty, folders: [word] }, [])).toEqual([]);
    expect(getSoundTags({ ...empty, description: [fit('thunder', 0.24)] }, [])).toEqual([]);
    expect(getSoundTags({ ...empty, description: [fit('thunder', 0.3)] }, [])).toEqual(['thunder']);
  });

  test('Trusts sound words in file names', () => {
    const tag = (similarity: number, source: 'fileName' | 'folders' = 'fileName') =>
      getSoundTags(
        {
          fileName: [],
          folders: [],
          description: [],
          [source]: [fitWord('footsteps', similarity, background, true)],
        },
        [{ tags: ['crumpling'] }, { tags: ['tearing'] }],
      );
    expect(tag(0.14)).toEqual(['crumpling', 'footsteps']);
    // The sound disagrees
    expect(tag(0.1)).toEqual(['crumpling', 'tearing']);
    expect(tag(0.14, 'folders')).toEqual(['crumpling', 'tearing']);
  });

  test('Is stricter when there is nothing to compare with', () => {
    const tag = (similarity: number) =>
      getSoundTags(
        { fileName: [fitWord('bell', similarity, undefined)], folders: [], description: [] },
        [],
      );
    expect(tag(0.25)).toEqual([]);
    expect(tag(0.35)).toEqual(['bell']);
  });

  test('Replaces generated tags only', () => {
    expect(mergeGeneratedTags([], undefined, ['a'])).toEqual(['a']);
    expect(mergeGeneratedTags(['mine', 'a'], ['a'], ['b'])).toEqual(['mine', 'b']);
    // Where they're from isn't known
    expect(mergeGeneratedTags(['mine'], undefined, ['b'])).toEqual(['mine', 'b']);
    // Removed by the user
    expect(mergeGeneratedTags(['b'], ['a', 'b'], ['a', 'b', 'c'])).toEqual(['b', 'c']);
    expect(mergeGeneratedTags([], ['a', 'b'], ['a', 'b'])).toEqual(['a', 'b']);
  });
});
