import { normalize } from 'pathe';
import { LoginProvider } from 'shared/constants';

export type BundleKind = 'folder' | 'archive' | 'virtual';
/** Bundles that weren't imported from any store are grouped under `other` */
export type BundleSource = LoginProvider | 'other';

export interface BundleFilters {
  text: string;
  kinds: BundleKind[];
  sources: BundleSource[];
  tags: string[];
}

export type BundleFacet = Exclude<keyof BundleFilters, 'text'>;

export const emptyBundleFilters: BundleFilters = { text: '', kinds: [], sources: [], tags: [] };

export function getBundleKind(bundle: BundleInfo): BundleKind {
  if (bundle.isVirtual) return 'virtual';
  return bundle.name.toLowerCase().endsWith('.zip') ? 'archive' : 'folder';
}

export function getBundleSource(bundle: BundleInfo): BundleSource {
  return bundle.bundle?.sourceType ?? 'other';
}

/** Bundle files are user editable, so tags can be missing or repeated */
export function getBundleTags(bundle: BundleInfo): string[] {
  return Array.from(new Set(bundle.bundle?.tags ?? []));
}

function matchesText(bundle: BundleInfo, words: string[]) {
  if (words.length === 0) return true;
  const haystack = [
    bundle.name,
    bundle.isVirtual ? '' : normalize(bundle.id),
    bundle.bundle?.description ?? '',
    ...getBundleTags(bundle),
  ]
    .join('\n')
    .toLowerCase();
  return words.every((word) => haystack.includes(word));
}

/**
 * Text words and tags narrow the results down, kinds and sources match any of the selected ones.
 * @param ignore Facet to skip, used to count what selecting another of its options would show.
 */
export function filterBundles(
  bundles: BundleInfo[],
  filters: BundleFilters,
  ignore?: BundleFacet,
): BundleInfo[] {
  const words = filters.text.toLowerCase().split(/\s+/).filter(Boolean);
  const kinds = ignore === 'kinds' ? [] : filters.kinds;
  const sources = ignore === 'sources' ? [] : filters.sources;
  const tags = ignore === 'tags' ? [] : filters.tags;

  return bundles.filter((bundle) => {
    if (kinds.length > 0 && !kinds.includes(getBundleKind(bundle))) return false;
    if (sources.length > 0 && !sources.includes(getBundleSource(bundle))) return false;
    if (tags.length > 0) {
      const bundleTags = getBundleTags(bundle);
      if (!tags.every((tag) => bundleTags.includes(tag))) return false;
    }
    return matchesText(bundle, words);
  });
}

export function countBy<T>(
  bundles: BundleInfo[],
  getValues: (bundle: BundleInfo) => T[],
): Map<T, number> {
  const counts = new Map<T, number>();
  bundles.forEach((bundle) =>
    getValues(bundle).forEach((value) => counts.set(value, (counts.get(value) ?? 0) + 1)),
  );
  return counts;
}
