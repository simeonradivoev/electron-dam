import {
  AsyncDataLoaderDataRef,
  asyncDataLoaderFeature,
  buildProxiedInstance,
  dragAndDropFeature,
  FeatureImplementation,
  hotkeysCoreFeature,
  ItemInstance,
  keyboardDragAndDropFeature,
  propMemoizationFeature,
  searchFeature,
  SelectionDataRef,
  selectionFeature,
  Updater,
} from '@headless-tree/core';
import { useTree } from '@headless-tree/react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Virtualizer } from '@tanstack/react-virtual';
import { basename, dirname, normalize } from 'pathe';
import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ShowContextMenuParams } from 'renderer/@types/preload';
import { useApp } from 'renderer/contexts/AppContext';
import { QueryKeys } from 'renderer/scripts/utils';
import { FileType } from 'shared/constants';
import { useSessionStorage } from 'usehooks-ts';
import ExplorerBarSearch from './ExplorerBarSearch';
import ExplorerBarTree from './ExplorerBarTree';

interface ExplorerBarProps {
  focusedItem?: string;
  setFocusedItem: (id: string) => void;
  typeFilter: FileType[];
  contextMenu: (params: ShowContextMenuParams | undefined) => void;
  quickAction?: (e: KeyboardEvent) => void;
}

/** Sorts like the folders are when they are loaded, so that changes don't rearrange them */
const { compare: compareNames } = new Intl.Collator();

/** Id of the folder an item is in. The root has an empty id. */
function getParentId(path: string) {
  const parent = dirname(path);
  return parent === '.' ? '' : parent;
}

/**
 * The library moves the DOM focus to the item's element, and when it can't find it, selects the
 * first item instead. Items are virtualized and the list keeps the focus, so only scroll to it.
 */
const virtualFocusFeature: FeatureImplementation = {
  key: 'virtual-focus',
  treeInstance: {
    updateDomFocus: ({ tree }) => {
      // The focused item is only updated with the next render
      setTimeout(() => tree.getConfig().scrollToItem?.(tree.getFocusedItem()));
    },
  },
};

/** Parent of the search and tree */
function ExplorerBar({
  focusedItem,
  setFocusedItem,
  typeFilter,
  contextMenu,
  quickAction,
}: ExplorerBarProps) {
  const virtualizer = useRef<Virtualizer<HTMLDivElement, Element> | null>(null);
  const [loadingItemData, setLoadingItemData] = useState<string[]>([]);
  const [loadingItemChildrens, setLoadingItemChildrens] = useState<string[]>([]);
  const [selected, setSelected] = useSessionStorage<string[]>('selected', []);
  const { projectDirectory, filter } = useApp();
  const queryClient = useQueryClient();

  const { data: expanded, isPlaceholderData: isLoadingExpanded } = useQuery<string[]>({
    queryKey: ['expanded'],
    placeholderData: [],
  });

  const { mutate: expandedMutate } = useMutation<string[], Error, string[]>({
    mutationKey: ['expanded'],
  });

  const handleSelection = useCallback(
    (itemsUpdater: Updater<string[]>) => {
      const items = itemsUpdater as string[];
      setSelected(items);
    },
    [setSelected],
  );

  const handleFocus = useCallback(
    (focus: Updater<string | null>) => {
      const path = focus as string;
      setFocusedItem(path);
    },
    [setFocusedItem],
  );

  const handleExpansion = useCallback(
    (itemsUpdater: Updater<string[]>) => expandedMutate(itemsUpdater as string[]),
    [expandedMutate],
  );

  const isSearching = !!filter || typeFilter.length > 0;
  const handleSearch = useCallback(
    (search: string, item: ItemInstance<FileTreeNode>) => {
      if (!!filter && !item.getItemName().toLowerCase().includes(filter)) {
        return false;
      }
      if (
        typeFilter.length > 0 &&
        (!item.getItemData().fileType || !typeFilter.includes(item.getItemData().fileType!))
      ) {
        return false;
      }
      return true;
    },
    [filter, typeFilter],
  );

  const tree = useTree<FileTreeNode>({
    state: {
      loadingItemData,
      loadingItemChildrens,
      selectedItems: selected,
      expandedItems: expanded,
      search: isSearching ? 's' : undefined,
      focusedItem,
    },
    ignoreHotkeysOnInputs: false,
    setLoadingItemData,
    setLoadingItemChildrens,
    isSearchMatchingItem: isSearching ? handleSearch : undefined,
    instanceBuilder: buildProxiedInstance,
    setSelectedItems: handleSelection,
    setExpandedItems: handleExpansion,
    setFocusedItem: handleFocus,
    rootItemId: '',
    scrollToItem: (item) => {
      const { index } = item.getItemMeta();
      // Items that aren't listed have a negative index, which would scroll to the top
      if (index >= 0) virtualizer.current?.scrollToIndex(index, { align: 'auto' });
    },
    getItemName: (item) => item.getItemData().name,
    isItemFolder: (item) => item.getItemData().isDirectory,
    createLoadingItemData: () => ({ name: 'Loading...', isDirectory: false }) as FileTreeNode,
    dataLoader: {
      getItem: (itemId) =>
        window.api
          .getFile(itemId)
          .then((e) => e ?? ({ name: 'Missing' } as FileTreeNode))
          .catch((e) => {
            return { name: 'Error' } as FileTreeNode;
          }),
      getChildren: async (itemId) =>
        (await window.api.getFileChildrenPaths(itemId))?.map((i) => normalize(i)) ?? [],
      getChildrenWithData: async (itemId) => {
        const children = await window.api.getFileChildren(itemId).catch((e) => undefined);
        if (!children) return [];
        children.sort((lhs, rhs) => compareNames(lhs.name, rhs.name));
        return children.map((c) => {
          return { id: normalize(c.path), data: c };
        });
      },
    },
    indent: 20,
    hotkeys: {
      focusPreviousItem: {
        hotkey: 'ArrowUp',
        handler: () => tree.focusPreviousItem(),
      },
      focusNextItem: {
        hotkey: 'ArrowDown',
        handler: () => tree.focusNextItem(),
      },
      custom: {
        hotkey: 'KeyQ',
        handler: (e, tree) => {
          quickAction?.(e);
        },
      },
    },
    features: [
      asyncDataLoaderFeature,
      selectionFeature,
      hotkeysCoreFeature,
      propMemoizationFeature,
      searchFeature,
      dragAndDropFeature,
      keyboardDragAndDropFeature,
      virtualFocusFeature,
    ],
  });

  useEffect(() => {
    const getData = () => tree.getDataRef<AsyncDataLoaderDataRef<FileTreeNode>>().current;

    // Reloads only what was loaded, and keeps showing the old data meanwhile. Otherwise rows would
    // disappear for a moment and the tree would jump.
    const reloadItem = (id: string) => {
      if (getData().itemData?.[id]) tree.getItemInstance(id).invalidateItemData(true);
    };

    const handleAddedFile = (p: string) => {
      const path = normalize(p);
      const parentId = getParentId(path);

      reloadItem(path);
      if (getData().childrenIds?.[path]) tree.getItemInstance(path).invalidateChildrenIds(true);

      // Files that get replaced are also reported as added
      const siblings = getData().childrenIds?.[parentId];
      if (siblings && !siblings.includes(path)) {
        const name = basename(path);
        const next = siblings.findIndex((id) => compareNames(basename(id), name) > 0);
        const index = next < 0 ? siblings.length : next;
        tree
          .getItemInstance(parentId)
          .updateCachedChildrenIds([...siblings.slice(0, index), path, ...siblings.slice(index)]);
      }
      if (getData().itemData?.[parentId]?.isEmpty) reloadItem(parentId);
    };

    const handleRemoved = (p: string) => {
      const path = normalize(p);
      const parentId = getParentId(path);

      const siblings = getData().childrenIds?.[parentId];
      const remaining = siblings?.filter((id) => id !== path);
      if (siblings && remaining && remaining.length < siblings.length) {
        tree.getItemInstance(parentId).updateCachedChildrenIds(remaining);
        delete getData().itemData[path];
        delete getData().childrenIds[path];
      }
      // It could be empty now
      if (!remaining?.length) reloadItem(parentId);
    };

    const handleFileChanged = (p: string) => {
      const path = normalize(p);
      reloadItem(path);
      queryClient.invalidateQueries({ queryKey: [QueryKeys.metadata, path] });
      queryClient.invalidateQueries({ queryKey: [QueryKeys.tags, path] });
      queryClient.invalidateQueries({ queryKey: [QueryKeys.fileInfo, path] });
    };

    const clearOnFileChanged = window.apiCallbacks.fileChanged(handleFileChanged);
    const clearOnFileAdded = window.apiCallbacks.fileAdded(handleAddedFile);
    const clearOnFolderAdded = window.apiCallbacks.folderAdded(handleAddedFile);
    const clearOnFileUnlinked = window.apiCallbacks.fileUnlinked(handleRemoved);
    const clearOnFolderUnlinked = window.apiCallbacks.folderUnlinked(handleRemoved);

    return () => {
      clearOnFileAdded();
      clearOnFolderAdded();
      clearOnFileUnlinked();
      clearOnFolderUnlinked();
      clearOnFileChanged();
    };
  }, [projectDirectory, tree]);

  const handleRefresh = useCallback(() => {
    const treeDataRef = tree.getDataRef<AsyncDataLoaderDataRef>();

    function invalidateRecursively(itemId: string) {
      treeDataRef.current.childrenIds[itemId]?.forEach((childId) => {
        const childData = treeDataRef.current.itemData[childId];
        if (childData) {
          invalidateRecursively(childId);
        }
      });

      const itemData = treeDataRef.current.childrenIds[itemId];
      if (itemData) {
        const itemInstance = tree.getItemInstance(itemId);
        // Keep showing what is there until it was loaded, so the scroll position isn't lost
        itemInstance.invalidateItemData(true);
        itemInstance.invalidateChildrenIds(true);
      }
    }

    invalidateRecursively(tree.getRootItem().getId());
  }, [tree]);

  const handleClick = useCallback(
    (e: React.MouseEvent<HTMLElement>, item: ItemInstance<FileTreeNode>) => {
      if (e.shiftKey) {
        item.selectUpTo(e.ctrlKey || e.metaKey);
      } else if (e.ctrlKey || e.metaKey) {
        item.toggleSelect();
      } else {
        tree.setSelectedItems([item.getItemMeta().itemId]);
      }

      if (!e.shiftKey) {
        tree.getDataRef<SelectionDataRef>().current.selectUpToAnchorId = item.getId();
      }

      item.setFocused();
      item.primaryAction();
    },
    [tree],
  );

  // Expand the folders that the focused item is in
  useEffect(() => {
    if (!focusedItem || !expanded || isLoadingExpanded) return;
    const parts = focusedItem.split('/');
    const missing = parts
      .slice(0, -1)
      .map((_, i) => parts.slice(0, i + 1).join('/'))
      .filter((folder) => !expanded.includes(folder));
    if (missing.length > 0) expandedMutate([...expanded, ...missing]);
    // Not when the expanded folders change, as that would prevent collapsing them
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusedItem, isLoadingExpanded]);

  // Scroll to the focused item once each time it changes, and never because the tree was updated
  const scrollTarget = useRef<{ id?: string; done: boolean }>({ done: true });
  useEffect(() => {
    const isNew = scrollTarget.current.id !== focusedItem;
    if (isNew) scrollTarget.current = { id: focusedItem, done: !focusedItem };
    if (scrollTarget.current.done || !focusedItem || !virtualizer.current) return;

    const { index } = tree.getItemInstance(focusedItem).getItemMeta();
    if (index < 0) return;
    if (isNew) {
      virtualizer.current.scrollToIndex(index, { align: 'auto' });
    } else if (loadingItemChildrens.length === 0) {
      // It had to be loaded first. Folders above it that are still loading would move it.
      virtualizer.current.scrollToIndex(index, { align: 'center' });
    } else {
      return;
    }
    scrollTarget.current.done = true;
  });

  return (
    <div className="side-panel">
      <ExplorerBarSearch tree={tree} refresh={handleRefresh} />
      <ExplorerBarTree
        ref={virtualizer}
        isSearching={isSearching}
        tree={tree}
        contextMenu={contextMenu}
        onClick={handleClick}
      />
    </div>
  );
}

export default ExplorerBar;
