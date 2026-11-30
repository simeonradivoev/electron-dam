/* eslint-disable no-await-in-loop */
import { session } from 'electron';
import ElectronStore from 'electron-store';
import { FAB_PARTITION, LoginProvider, StoreSchema } from 'shared/constants';
import { getBundles } from '../bundles-api';
import {
  createOwnedAssetsWriter,
  fetchStoreJson,
  loginToStore,
  OwnedAsset,
  parseDate,
  StoreError,
} from './store-importer';

// Fab has no public API. These are the endpoints its own library page uses.
const FAB_URL = 'https://www.fab.com';

interface FabLibraryEntry {
  uid: string;
  createdAt?: string;
  listing?: {
    uid?: string;
    title?: string;
    productType?: string;
    publisher?: { sellerName?: string };
    user?: { sellerName?: string };
    thumbnails?: { images?: { url?: string; width?: number }[] }[];
  };
}

interface FabLibraryPage {
  results?: FabLibraryEntry[];
  count?: number;
  cursors?: { next?: string | null };
}

const request = <T>(url: string, signal?: AbortSignal) =>
  fetchStoreJson<T>(FAB_PARTITION, 'Fab', `${FAB_URL}${url}`, {
    signal,
    headers: { Accept: 'application/json', Referer: `${FAB_URL}/library` },
  });

const getUrlKey = (url: string) =>
  url.match(/fab\.com\/(?:[a-z-]+\/)?listings\/([\w-]+)/i)?.[1].toLowerCase();

function getThumbnail({ listing }: FabLibraryEntry) {
  const images = (listing?.thumbnails?.[0]?.images ?? [])
    .filter((i) => i.url)
    .sort((a, b) => (a.width ?? 0) - (b.width ?? 0));
  // The bundle page shows it larger than the grid, but there is no need for the original
  return (images.find((i) => (i.width ?? 0) >= 640) ?? images.at(-1))?.url;
}

function toOwnedAsset(entry: FabLibraryEntry): OwnedAsset | undefined {
  const { listing } = entry;
  if (!listing?.uid || !listing.title) return undefined;

  const seller = listing.publisher?.sellerName ?? listing.user?.sellerName;
  return {
    sourceId: entry.uid,
    sourceUrl: `${FAB_URL}/listings/${listing.uid}`,
    name: listing.title,
    date: parseDate(entry.createdAt),
    previewUrl: getThumbnail(entry),
    description: seller ? `By ${seller}` : undefined,
    tags: listing.productType ? [listing.productType] : undefined,
  };
}

export default function InstallFabImporter(store: ElectronStore<StoreSchema>, db: Loki) {
  const isLoggedIn = async () => {
    try {
      return !!(await request<{ uid?: string } | null>('/i/users/me'))?.uid;
    } catch (error) {
      if (error instanceof StoreError) return false;
      throw error;
    }
  };

  return {
    import: async (abort, progress) => {
      const write = createOwnedAssetsWriter(
        LoginProvider.Fab,
        db.getCollection<VirtualBundle>('bundles'),
        await getBundles(store),
        getUrlKey,
      );

      const seenCursors = new Set<string>();
      let cursor: string | null | undefined;
      let loaded = 0;
      do {
        abort?.throwIfAborted();
        const params = new URLSearchParams({ count: '100', sort_by: '-createdAt' });
        if (cursor) {
          params.set('cursor', cursor);
          seenCursors.add(cursor);
        }

        const page = await request<FabLibraryPage>(`/i/library/search?${params}`, abort);
        if (!Array.isArray(page?.results)) {
          throw new StoreError('Fab returned an unexpected library format');
        }

        page.results.forEach((entry) => {
          const asset = toOwnedAsset(entry);
          if (asset) write(asset);
        });

        loaded += page.results.length;
        if (page.count) progress?.(Math.min(1, loaded / page.count));
        cursor = page.results.length > 0 ? page.cursors?.next : undefined;
      } while (cursor && !seenCursors.has(cursor));
    },
    isLoggedIn,
    login: () => loginToStore(FAB_PARTITION, `${FAB_URL}/library`, isLoggedIn),
    logout: () => session.fromPartition(FAB_PARTITION).clearStorageData(),
  } satisfies BundleImporter;
}
