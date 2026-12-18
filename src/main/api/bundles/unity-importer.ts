/* eslint-disable no-await-in-loop */
import { session } from 'electron';
import log from 'electron-log/main';
import ElectronStore from 'electron-store';
import { LoginProvider, StoreSchema, UNITY_PARTITION } from 'shared/constants';
import { getBundles } from '../bundles-api';
import {
  createOwnedAssetsWriter,
  fetchStoreJson,
  loginToStore,
  OwnedAsset,
  parseDate,
  StoreError,
} from './store-importer';
import { categoryToTags, getUnityProductId, UNITY_URL } from './unity-package';

// Unity has no public API for this. It is the query the store's own My Assets page uses.
const STORE_NAME = 'Unity Asset Store';
const PAGE_SIZE = 100;
const SORT_BY = 7;

// What products are tagged with. As these are undocumented, the import goes on with fewer of them
// when the store rejects the query, instead of failing.
const TAG_FIELDS = ['category { longName } popularTags { name }', 'category { longName }', ''];

const buildQuery = (
  tagFields: string,
) => `query SearchMyAssets($page: Int, $pageSize: Int, $q: [String], $tagging: [String!], $assignFrom: [String!], $ids: [String!], $sortBy: Int) {
  searchMyAssets(page: $page, pageSize: $pageSize, q: $q, tagging: $tagging, assignFrom: $assignFrom, ids: $ids, sortBy: $sortBy) {
    results {
      id
      grantTime
      tagging
      product {
        id
        name
        mainImage { icon }
        publisher { name }
        ${tagFields}
      }
    }
    total
  }
}`;

interface UnityAsset {
  id: string;
  grantTime?: string;
  tagging?: string[] | null;
  product?: {
    id: string;
    name?: string;
    mainImage?: { icon?: string | null } | null;
    publisher?: { name?: string } | null;
    category?: { longName?: string | null } | null;
    popularTags?: { name?: string | null }[] | null;
  } | null;
}

interface UnityResponse {
  data?: { searchMyAssets?: { results?: UnityAsset[] | null; total?: number } | null } | null;
  errors?: { message?: string }[];
}

class QueryError extends StoreError {}

async function fetchPage(page: number, pageSize: number, tagFields: string, signal?: AbortSignal) {
  const [csrf] = await session
    .fromPartition(UNITY_PARTITION)
    .cookies.get({ url: UNITY_URL, name: '_csrf' });
  if (!csrf) {
    throw new StoreError(`Not signed in to ${STORE_NAME}. Sign in from Settings > Accounts.`);
  }

  const response = await fetchStoreJson<UnityResponse[]>(
    UNITY_PARTITION,
    STORE_NAME,
    `${UNITY_URL}/api/graphql/batch`,
    {
      method: 'POST',
      signal,
      headers: {
        Accept: 'application/json',
        'Content-Type': 'application/json;charset=UTF-8',
        Origin: UNITY_URL,
        Referer: `${UNITY_URL}/account/assets`,
        'x-csrf-token': decodeURIComponent(csrf.value),
        'x-requested-with': 'XMLHttpRequest',
        'x-source': 'storefront',
        operations: 'SearchMyAssets',
      },
      body: JSON.stringify([
        {
          query: buildQuery(tagFields),
          operationName: 'SearchMyAssets',
          variables: {
            page,
            pageSize,
            q: [],
            tagging: [],
            ids: [],
            assignFrom: [],
            sortBy: SORT_BY,
          },
        },
      ]),
    },
  );

  const result = response?.[0];
  const assets = result?.data?.searchMyAssets;
  if (!Array.isArray(assets?.results)) {
    const reason = result?.errors?.[0]?.message ?? 'unexpected response';
    throw new QueryError(
      `Could not read ${STORE_NAME} assets (${reason}). Try signing in again from Settings > Accounts.`,
    );
  }
  return { results: assets.results, total: assets.total ?? 0 };
}

function getTags({ tagging, product }: UnityAsset) {
  const storeTags = [
    ...categoryToTags(product?.category?.longName),
    ...(product?.popularTags?.map((t) => (t.name ?? '').trim().toLowerCase()) ?? []),
  ];
  // Labels of the user. Those starting with # are internal, like #BIN for hidden assets
  const labels = tagging?.filter((t) => !t.startsWith('#')) ?? [];
  return Array.from(new Set([...labels, ...storeTags])).filter(Boolean);
}

function toOwnedAsset(asset: UnityAsset): OwnedAsset | undefined {
  const { id, grantTime, product } = asset;
  if (!product?.id || !product.name) return undefined;

  const icon = product.mainImage?.icon;
  const tags = getTags(asset);
  return {
    sourceId: id,
    sourceUrl: `${UNITY_URL}/packages/slug/${product.id}`,
    name: product.name,
    date: parseDate(grantTime),
    previewUrl: icon?.startsWith('//') ? `https:${icon}` : (icon ?? undefined),
    description: product.publisher?.name ? `By ${product.publisher.name}` : undefined,
    tags: tags.length ? tags : undefined,
  };
}

export default function InstallUnityImporter(store: ElectronStore<StoreSchema>, db: Loki) {
  const isLoggedIn = async () => {
    try {
      await fetchPage(0, 1, '');
      return true;
    } catch (error) {
      if (error instanceof StoreError) return false;
      throw error;
    }
  };

  return {
    import: async (abort, progress) => {
      const write = createOwnedAssetsWriter(
        LoginProvider.Unity,
        db.getCollection<VirtualBundle>('bundles'),
        await getBundles(store),
        getUnityProductId,
      );

      let fields = 0;
      const fetchResults = async (page: number): ReturnType<typeof fetchPage> => {
        try {
          return await fetchPage(page, PAGE_SIZE, TAG_FIELDS[fields], abort);
        } catch (error) {
          if (!(error instanceof QueryError) || fields >= TAG_FIELDS.length - 1) throw error;
          log.warn('Unity rejected the query, trying with fewer fields', error);
          fields += 1;
          return fetchResults(page);
        }
      };

      for (let page = 0, pageCount = 1; page < pageCount; page += 1) {
        abort?.throwIfAborted();
        const { results, total } = await fetchResults(page);
        pageCount = Math.ceil(total / PAGE_SIZE);

        results.forEach((result) => {
          const asset = toOwnedAsset(result);
          if (asset) write(asset);
        });
        progress?.((page + 1) / Math.max(1, pageCount));
      }
    },
    isLoggedIn,
    login: () => loginToStore(UNITY_PARTITION, `${UNITY_URL}/account/assets`, isLoggedIn),
    logout: () => session.fromPartition(UNITY_PARTITION).clearStorageData(),
  } satisfies BundleImporter;
}
