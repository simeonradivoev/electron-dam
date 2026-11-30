import path from 'path';

/**
 * Packs often ship the same sound in several formats, in folders like "Wav" and "Mp3 Mono".
 * Those end up with the same key, while the same name in unrelated folders doesn't.
 */
export default function getAlternatesKey(entry: Pick<SearchEntrySchema, 'path' | 'fileType'>) {
  const { dir, name } = path.parse(entry.path);
  const folders = dir
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word && !/^(wav|mp3|ogg|flac|hd|hq|sd|mono|stereo)$/.test(word));
  return [entry.fileType, ...folders, name.toLowerCase()].join('/');
}
