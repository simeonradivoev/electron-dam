import {
  Alert,
  Button,
  Callout,
  Checkbox,
  Classes,
  H2,
  Icon,
  Intent,
  NonIdealState,
  Radio,
  Slider,
  Tab,
  Tabs,
  Tag,
  Tooltip,
} from '@blueprintjs/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useVirtualizer } from '@tanstack/react-virtual';
import { normalize } from 'pathe';
import { ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ShowAppToaster } from 'renderer/scripts/toaster';
import { getErrorMessage, humanFileSize, QueryKeys } from 'renderer/scripts/utils';
import { AudioFileFormat } from 'shared/constants';
import { useSessionStorage } from 'usehooks-ts';

const audioFormats = new Set<string>(Object.values(AudioFileFormat));

function isAudio(filePath: string) {
  const dot = filePath.lastIndexOf('.');
  return dot >= 0 && audioFormats.has(filePath.substring(dot).toLowerCase());
}

function appUrl(filePath: string) {
  return `app://${normalize(filePath).split('/').map(encodeURIComponent).join('/')}`;
}

/** What is selected for removal, by kind and path */
type Selection = Map<string, DuplicateRemoval>;
const selectionKey = (kind: DuplicateRemovalKind, filePath: string) => `${kind}:${filePath}`;

/** One sound at a time */
function usePlayer() {
  const audio = useRef<HTMLAudioElement>();
  const [playing, setPlaying] = useState<string>();
  useEffect(() => () => audio.current?.pause(), []);
  const toggle = useCallback(
    (filePath: string) => {
      audio.current?.pause();
      if (playing === filePath) {
        setPlaying(undefined);
        return;
      }
      const element = new Audio(appUrl(filePath));
      element.onended = () => setPlaying(undefined);
      element.play().catch(() => setPlaying(undefined));
      audio.current = element;
      setPlaying(filePath);
    },
    [playing],
  );
  return { playing, toggle };
}

type Player = ReturnType<typeof usePlayer>;

function CopyActions({ filePath, player }: { filePath: string; player: Player }) {
  const navigate = useNavigate();
  // Files in zip files can't be played or shown on their own
  return (
    <>
      {isAudio(filePath) && (
        <Button
          size="small"
          variant="minimal"
          icon={player.playing === filePath ? 'stop' : 'play'}
          title="Play"
          onClick={() => player.toggle(filePath)}
        />
      )}
      <Button
        size="small"
        variant="minimal"
        icon="folder-open"
        title="Show in explorer"
        onClick={() => navigate(`/explorer/${encodeURIComponent(filePath)}`)}
      />
    </>
  );
}

/** A list where only what is on screen is rendered */
function VirtualList<T>({
  items,
  render,
  estimate,
}: {
  items: T[];
  render: (item: T) => ReactNode;
  estimate: (item: T) => number;
}) {
  const parent = useRef<HTMLDivElement>(null);
  const virtualizer = useVirtualizer({
    count: items.length,
    getScrollElement: () => parent.current,
    estimateSize: (i) => estimate(items[i]),
    overscan: 5,
  });
  return (
    <div ref={parent} className="duplicates-list">
      <div style={{ height: virtualizer.getTotalSize(), position: 'relative' }}>
        {virtualizer.getVirtualItems().map((row) => (
          <div
            key={row.key}
            data-index={row.index}
            ref={virtualizer.measureElement}
            style={{
              position: 'absolute',
              top: 0,
              left: 0,
              width: '100%',
              translate: `0 ${row.start}px`,
            }}
          >
            {render(items[row.index])}
          </div>
        ))}
      </div>
    </div>
  );
}

interface GroupProps {
  title: ReactNode;
  members: { path: string; inZip?: boolean; hasMetadata?: boolean; pack?: string }[];
  keep: string;
  kind: DuplicateRemovalKind;
  selection: Selection;
  setKeep: (keep: string) => void;
  toggle: (removal: DuplicateRemoval, selected: boolean) => void;
  player: Player;
}

function CopiesGroup({
  title,
  members,
  keep,
  kind,
  selection,
  setKeep,
  toggle,
  player,
}: GroupProps) {
  return (
    <div className="duplicates-group">
      <div className="duplicates-group-title">{title}</div>
      {members.map((member) => {
        const isKept = member.path === keep;
        const selected = selection.has(selectionKey(kind, member.path));
        return (
          <div
            key={member.path}
            className={`duplicates-copy ${selected ? 'selected' : ''} ${isKept ? 'kept' : ''}`}
          >
            <Tooltip content="Keep this one" disabled={member.inZip}>
              <Radio
                checked={isKept}
                disabled={member.inZip}
                onChange={() => setKeep(member.path)}
                className="duplicates-keep"
              />
            </Tooltip>
            <Checkbox
              checked={selected}
              disabled={isKept || member.inZip}
              title="Remove"
              onChange={(e) => toggle({ kind, path: member.path, keep }, e.currentTarget.checked)}
              className="duplicates-remove"
            />
            <span className="duplicates-path" title={member.path}>
              {member.path}
            </span>
            {member.inZip && <Tag minimal>in zip</Tag>}
            {member.hasMetadata && (
              <Tooltip content="Has tags or a description, which go with it if it's removed">
                <Icon icon="tag" intent={selected ? Intent.WARNING : Intent.NONE} />
              </Tooltip>
            )}
            {!member.inZip && <CopyActions filePath={member.path} player={player} />}
          </div>
        );
      })}
    </div>
  );
}

/** Groups pairs of similar sounds that are linked through each other */
function groupSimilar(pairs: SimilarSoundPair[], threshold: number) {
  const parent = new Map<string, string>();
  const find = (x: string): string => {
    const p = parent.get(x) ?? x;
    if (p === x) return x;
    const root = find(p);
    parent.set(x, root);
    return root;
  };
  const best = new Map<string, number>();
  pairs
    .filter((pair) => pair.similarity >= threshold)
    .forEach((pair) => {
      parent.set(find(pair.a), find(pair.b));
      best.set(pair.a, Math.max(best.get(pair.a) ?? 0, pair.similarity));
      best.set(pair.b, Math.max(best.get(pair.b) ?? 0, pair.similarity));
    });
  const groups = new Map<string, string[]>();
  best.forEach((_, sound) => {
    const root = find(sound);
    groups.set(root, [...(groups.get(root) ?? []), sound]);
  });
  return Array.from(groups.values()).map((sounds) => {
    const sorted = sounds.sort();
    return {
      id: sorted[0],
      sounds: sorted,
      similarity: Math.max(...sorted.map((s) => best.get(s) ?? 0)),
    };
  });
}

function suggestedSelection(scan: DuplicatesScan): Selection {
  const selection: Selection = new Map();
  scan.packs
    .filter((p) => p.suggested)
    .forEach((p) => selection.set(selectionKey('pack', p.id), { kind: 'pack', path: p.id }));
  scan.files.forEach((group) =>
    group.remove.forEach((p) =>
      selection.set(selectionKey('file', p), { kind: 'file', path: p, keep: group.keep }),
    ),
  );
  return selection;
}

export default function DuplicatesPage() {
  const queryClient = useQueryClient();
  const player = usePlayer();
  const [tab, setTab] = useSessionStorage<string>('duplicates-tab', 'packs');
  const [threshold, setThreshold] = useState(0.98);
  const [selection, setSelection] = useState<Selection>(new Map());
  const [keepers, setKeepers] = useState<Map<string, string>>(new Map());
  const [confirming, setConfirming] = useState(false);
  const [lastResult, setLastResult] = useState<DuplicateRemovalResult>();

  const scan = useQuery({
    queryKey: [QueryKeys.duplicates],
    queryFn: () => window.api.getDuplicatesScan(),
    staleTime: Infinity,
  });

  // A new scan starts from what it suggests
  const scanCreated = scan.data?.created;
  useEffect(() => {
    if (scan.data) {
      setSelection(suggestedSelection(scan.data));
      setKeepers(new Map());
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scanCreated]);

  const startScan = useMutation({
    mutationFn: () => window.api.scanDuplicates(),
    onSuccess: (data) => {
      setLastResult(undefined);
      queryClient.setQueryData([QueryKeys.duplicates], data);
    },
    onError: (error) =>
      ShowAppToaster({ message: getErrorMessage(error), intent: Intent.DANGER, icon: 'error' }),
  });

  const remove = useMutation({
    mutationFn: (removals: DuplicateRemoval[]) => window.api.removeDuplicates(removals),
    onSuccess: async (result) => {
      setLastResult(result);
      setSelection(new Map());
      ShowAppToaster({
        message: `Moved ${result.removed.length} to the Recycle Bin${result.skipped.length ? `, skipped ${result.skipped.length}` : ''}`,
        intent: result.skipped.length ? Intent.WARNING : Intent.SUCCESS,
        icon: 'trash',
      });
      // The scan was updated, and so are the files and bundles
      await queryClient.invalidateQueries({ queryKey: [QueryKeys.duplicates] });
      queryClient.invalidateQueries({ queryKey: [QueryKeys.bundles] });
      queryClient.invalidateQueries({ queryKey: [QueryKeys.files] });
      queryClient.invalidateQueries({ queryKey: ['stats'] });
    },
    onError: (error) =>
      ShowAppToaster({ message: getErrorMessage(error), intent: Intent.DANGER, icon: 'error' }),
  });

  const toggle = useCallback((removal: DuplicateRemoval, selected: boolean) => {
    setSelection((current) => {
      const next = new Map(current);
      if (selected) next.set(selectionKey(removal.kind, removal.path), removal);
      else next.delete(selectionKey(removal.kind, removal.path));
      return next;
    });
  }, []);

  /** The kept copy can't be removed, and the others are removed in favour of it */
  const setKeep = useCallback(
    (groupId: string, kind: DuplicateRemovalKind, members: string[], keep: string) => {
      setKeepers((current) => new Map(current).set(`${kind}:${groupId}`, keep));
      setSelection((current) => {
        const next = new Map(current);
        next.delete(selectionKey(kind, keep));
        members.forEach((member) => {
          const key = selectionKey(kind, member);
          if (member !== keep && next.has(key)) next.set(key, { kind, path: member, keep });
        });
        return next;
      });
    },
    [],
  );

  const similarGroups = useMemo(
    () => groupSimilar(scan.data?.similarSounds ?? [], threshold),
    [scan.data?.similarSounds, threshold],
  );

  /** Every near-identical sound but the one kept in each group shown */
  const similarRemovals = similarGroups.flatMap((group) => {
    const keep = keepers.get(`similar:${group.id}`) ?? group.sounds[0];
    return group.sounds
      .filter((sound) => sound !== keep)
      .map((sound): DuplicateRemoval => ({ kind: 'similar', path: sound, keep }));
  });
  const allSimilarSelected =
    similarRemovals.length > 0 &&
    similarRemovals.every((r) => selection.has(selectionKey(r.kind, r.path)));
  const selectAllSimilar = (select: boolean) =>
    setSelection((current) => {
      const next = new Map(current);
      similarRemovals.forEach((r) => {
        if (select) next.set(selectionKey(r.kind, r.path), r);
        else next.delete(selectionKey(r.kind, r.path));
      });
      return next;
    });

  const sizes = useMemo(() => {
    const result = new Map<string, number>();
    scan.data?.files.forEach((g) => g.copies.forEach((c) => result.set(c.path, c.size)));
    scan.data?.packs.forEach((p) => result.set(p.id, p.size));
    return result;
  }, [scan.data]);

  // Files in a pack that is removed go with it
  const selectedPacks = Array.from(selection.values())
    .filter((r) => r.kind === 'pack')
    .map((r) => normalize(r.path));
  const selected = Array.from(selection.values()).filter(
    (r) =>
      r.kind === 'pack' || !selectedPacks.some((pack) => normalize(r.path).startsWith(`${pack}/`)),
  );
  const selectedSize = selected.reduce((sum, r) => sum + (sizes.get(r.path) ?? 0), 0);
  const count = (kind: DuplicateRemovalKind) => selected.filter((r) => r.kind === kind).length;
  const { data } = scan;

  return (
    <div className="duplicates-page">
      <div className="duplicates-header">
        <H2>Duplicates</H2>
        <Button
          icon="search"
          intent={data ? Intent.NONE : Intent.PRIMARY}
          loading={startScan.isPending}
          disabled={remove.isPending}
          onClick={() => startScan.mutate()}
        >
          {data ? 'Scan Again' : 'Scan Library'}
        </Button>
        {data?.reportPath && (
          <Button
            icon="document-open"
            variant="minimal"
            onClick={() => window.api.openDuplicatesReport(data.reportPath!)}
          >
            Open Report
          </Button>
        )}
      </div>

      {lastResult && (
        <Callout
          intent={lastResult.skipped.length ? Intent.WARNING : Intent.SUCCESS}
          icon="trash"
          className="duplicates-result"
        >
          Moved {lastResult.removed.length} to the Recycle Bin. You can restore them from there.
          {lastResult.skipped.length > 0 && (
            <ul>
              {lastResult.skipped.slice(0, 5).map((s) => (
                <li key={s.path}>
                  {s.path}: {s.reason}
                </li>
              ))}
              {lastResult.skipped.length > 5 && (
                <li>and {lastResult.skipped.length - 5} more, listed in the log</li>
              )}
            </ul>
          )}
          {lastResult.reportPath && (
            <Button
              size="small"
              icon="document-open"
              onClick={() => window.api.openDuplicatesReport(lastResult.reportPath!)}
            >
              Open Log
            </Button>
          )}
        </Callout>
      )}

      {!data && !scan.isLoading && (
        <NonIdealState
          icon="duplicate"
          title="Find duplicate files, packs and sounds"
          description={
            <>
              Scanning compares the content of files, not their names, and writes a report with
              steps to follow. Nothing is removed until you choose to, and removed files go to the
              Recycle Bin. Near-identical sounds need sound search to be indexed.
            </>
          }
        />
      )}

      {data && (
        <>
          <div className={Classes.TEXT_MUTED}>
            Scanned {new Date(data.created).toLocaleString()}, {data.assets.toLocaleString()} files.
            Each file is compared byte for byte with a copy that stays before it is removed.
          </div>
          <Tabs
            id="duplicates-tabs"
            selectedTabId={tab}
            onChange={(id) => setTab(String(id))}
            className="duplicates-tabs"
            renderActiveTabPanelOnly
          >
            <Tab
              id="packs"
              title="Packs"
              tagContent={data.packs.length}
              panel={
                data.packs.length ? (
                  <VirtualList
                    items={data.packs}
                    estimate={() => 64}
                    render={(pack) => {
                      const complete = pack.copiedElsewhere === pack.files;
                      return (
                        <div className="duplicates-group duplicates-pack">
                          <Checkbox
                            checked={selection.has(selectionKey('pack', pack.id))}
                            disabled={!complete}
                            onChange={(e) =>
                              toggle({ kind: 'pack', path: pack.id }, e.currentTarget.checked)
                            }
                          />
                          <div className="duplicates-pack-info">
                            <div>
                              <Icon icon={pack.isZip ? 'compressed' : 'folder-close'} />{' '}
                              <span className="duplicates-path" title={pack.id}>
                                {pack.id || '(project root)'}
                              </span>{' '}
                              {pack.isBundle && <Tag minimal>bundle</Tag>}
                              {pack.suggested && (
                                <Tag minimal intent={Intent.WARNING}>
                                  suggested
                                </Tag>
                              )}
                            </div>
                            <div className={Classes.TEXT_MUTED}>
                              {pack.files} files, {humanFileSize(pack.size)}.{' '}
                              {complete
                                ? 'All of them are in other packs'
                                : `${pack.copiedElsewhere} of them are in other packs, so it can't be removed as a whole`}
                              {pack.closest &&
                                `; ${pack.closest.shared} in ${pack.closest.id || '(project root)'}, which has ${pack.closest.files}.`}
                            </div>
                            {pack.unmanaged && (
                              <div className={Classes.TEXT_MUTED}>
                                <Icon icon="warning-sign" intent={Intent.WARNING} /> It also holds
                                files the app doesn&apos;t list, which would be lost with it, such
                                as {pack.unmanaged.join(', ')}. Remove its identical files instead.
                              </div>
                            )}
                          </div>
                          <CopyActions filePath={pack.id} player={player} />
                        </div>
                      );
                    }}
                  />
                ) : (
                  <NonIdealState icon="tick" title="No duplicate packs" />
                )
              }
            />
            <Tab
              id="files"
              title="Identical Files"
              tagContent={data.files.length}
              panel={
                data.files.length ? (
                  <VirtualList
                    items={data.files}
                    estimate={(g) => 32 + g.copies.length * 30}
                    render={(group) => (
                      <CopiesGroup
                        title={`${humanFileSize(group.size)}, ${group.copies.length} copies`}
                        members={group.copies}
                        keep={keepers.get(`file:${group.id}`) ?? group.keep}
                        kind="file"
                        selection={selection}
                        setKeep={(keep) =>
                          setKeep(
                            group.id,
                            'file',
                            group.copies.map((c) => c.path),
                            keep,
                          )
                        }
                        toggle={toggle}
                        player={player}
                      />
                    )}
                  />
                ) : (
                  <NonIdealState icon="tick" title="No identical files" />
                )
              }
            />
            <Tab
              id="similar"
              title="Near-identical Sounds"
              tagContent={similarGroups.length}
              panel={
                <div className="duplicates-similar">
                  <Callout intent={Intent.PRIMARY} icon="info-sign" compact>
                    These sound alike to the sound index, but are different files. None is selected:
                    listen to them first. {data.soundsIndexed.toLocaleString()} of{' '}
                    {data.soundsTotal.toLocaleString()} sounds were compared, index more in Settings
                    &gt; Sound Search.
                  </Callout>
                  <div className="duplicates-threshold">
                    <span>At least</span>
                    <Slider
                      min={0.95}
                      max={1}
                      stepSize={0.005}
                      labelStepSize={0.01}
                      labelRenderer={(v) => `${Math.round(v * 100)}%`}
                      value={threshold}
                      onChange={setThreshold}
                    />
                    <Button
                      icon={allSimilarSelected ? 'square' : 'tick'}
                      disabled={similarRemovals.length === 0}
                      onClick={() => selectAllSimilar(!allSimilarSelected)}
                    >
                      {allSimilarSelected
                        ? 'Select None'
                        : `Select All (${similarRemovals.length.toLocaleString()})`}
                    </Button>
                  </div>
                  {similarGroups.length ? (
                    <VirtualList
                      items={similarGroups}
                      estimate={(g) => 32 + g.sounds.length * 30}
                      render={(group) => (
                        <CopiesGroup
                          title={`Up to ${(group.similarity * 100).toFixed(1)}% alike`}
                          members={group.sounds.map((p) => ({ path: p }))}
                          keep={keepers.get(`similar:${group.id}`) ?? group.sounds[0]}
                          kind="similar"
                          selection={selection}
                          setKeep={(keep) => setKeep(group.id, 'similar', group.sounds, keep)}
                          toggle={toggle}
                          player={player}
                        />
                      )}
                    />
                  ) : (
                    <NonIdealState icon="tick" title="No near-identical sounds" />
                  )}
                </div>
              }
            />
          </Tabs>

          <div className="duplicates-footer">
            <span>
              {count('pack')} packs, {count('file')} files and {count('similar')} sounds selected,{' '}
              {humanFileSize(selectedSize)}
            </span>
            <Button
              intent={Intent.DANGER}
              icon="trash"
              disabled={selected.length === 0 || startScan.isPending}
              loading={remove.isPending}
              onClick={() => setConfirming(true)}
            >
              Remove Selected
            </Button>
          </div>
        </>
      )}

      <Alert
        isOpen={confirming}
        icon="trash"
        intent={Intent.DANGER}
        cancelButtonText="Cancel"
        confirmButtonText="Move to Recycle Bin"
        onCancel={() => setConfirming(false)}
        onConfirm={() => {
          setConfirming(false);
          remove.mutate(selected);
        }}
      >
        <p>
          Move {count('pack')} packs, {count('file')} files and {count('similar')} sounds (
          {humanFileSize(selectedSize)}) to the Recycle Bin, with their tags and descriptions?
        </p>
        <p>
          Each one is checked against a copy that stays first, and skipped if none does.
          {count('similar') > 0 &&
            ' Near-identical sounds are not the same files: the ones selected are gone once the Recycle Bin is emptied.'}{' '}
          A log of what was moved is written next to the report.
        </p>
      </Alert>
    </div>
  );
}
