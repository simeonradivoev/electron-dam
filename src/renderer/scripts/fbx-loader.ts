import { FBXLoader2, Group, Vector3 } from 'threepipe/lib/index';

export const upAxisKey = 'damUpAxis';
// More than enough of the file to contain its global settings
const settingsSize = 512 * 1024;

/**
 * Finds the up axis in the global settings of an FBX file, which are near its start.
 * Works on both the binary and the text format.
 */
export function getFbxUpAxis(buffer: ArrayBuffer): Vector3 {
  const view = new DataView(buffer, 0, Math.min(buffer.byteLength, settingsSize));
  const text = new TextDecoder('latin1').decode(view);

  const read = (name: string) => {
    const ascii = new RegExp(`"${name}"\\s*(?:,\\s*"[^"]*"\\s*){3},\\s*(-?\\d+)`).exec(text);
    if (ascii) {
      return Number(ascii[1]);
    }
    // Name, type, label and flags are strings with a length, the value is an int32
    let offset = text.indexOf(`S${String.fromCharCode(name.length, 0, 0, 0)}${name}`);
    if (offset < 0) {
      return undefined;
    }
    for (let i = 0; i < 4; i += 1) {
      if (text[offset] !== 'S' || offset + 5 > view.byteLength) {
        return undefined;
      }
      offset += 5 + view.getUint32(offset + 1, true);
    }
    if (text[offset] !== 'I' || offset + 5 > view.byteLength) {
      return undefined;
    }
    return view.getInt32(offset + 1, true);
  };

  const axis = read('UpAxis') ?? 1;
  const sign = read('UpAxisSign') === -1 ? -1 : 1;
  return new Vector3().setComponent(axis >= 0 && axis <= 2 ? axis : 1, sign);
}

/** The loader of three.js ignores the up axis, which leaves models from Unreal lying down. */
export class FBXLoaderWithAxes extends FBXLoader2 {
  parse(buffer: ArrayBuffer | string, path: string): Group {
    const group = super.parse(buffer, path);
    if (buffer instanceof ArrayBuffer) {
      group.userData[upAxisKey] = getFbxUpAxis(buffer).toArray();
    }
    return group;
  }
}
