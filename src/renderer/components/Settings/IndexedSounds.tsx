import {
  Button,
  Classes,
  H5,
  InputGroup,
  SegmentedControl,
  Spinner,
  Tag,
  Tooltip,
} from '@blueprintjs/core';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import classNames from 'classnames';
import { basename, dirname, normalize } from 'pathe';
import { useEffect, useRef, useState } from 'react';
import { useApp } from 'renderer/contexts/AppContext';
import { QueryKeys } from 'renderer/scripts/utils';
import { useDebounceValue } from 'usehooks-ts';

const LIMIT = 100;

function getUrl(path: string) {
  return `app://${normalize(path).split('/').map(encodeURIComponent).join('/')}`;
}

/** Plays one sound at a time */
function useSoundPlayer() {
  const audio = useRef<HTMLAudioElement | null>(null);
  const [playing, setPlaying] = useState<string>();

  const stop = () => {
    audio.current?.pause();
    audio.current = null;
    setPlaying(undefined);
  };
  const play = (path: string) => {
    stop();
    const started = new Audio(getUrl(path));
    const onEnd = () => {
      if (audio.current === started) {
        stop();
      }
    };
    started.onended = onEnd;
    started.onerror = onEnd;
    audio.current = started;
    setPlaying(path);
    started.play().catch(onEnd);
  };

  useEffect(() => () => audio.current?.pause(), []);

  return { playing, toggle: (path: string) => (playing === path ? stop() : play(path)) };
}

function SoundName({ path }: { path: string }) {
  const { viewInExplorer } = useApp();
  const normalized = normalize(path);
  return (
    <div
      className="indexed-sound-name"
      role="link"
      tabIndex={0}
      title={normalized}
      onClick={() => viewInExplorer(path)}
      onKeyDown={(e) => e.key === 'Enter' && viewInExplorer(path)}
    >
      <div className={Classes.TEXT_OVERFLOW_ELLIPSIS}>{basename(normalized)}</div>
      <div
        className={classNames(
          Classes.TEXT_OVERFLOW_ELLIPSIS,
          Classes.TEXT_MUTED,
          Classes.TEXT_SMALL,
        )}
      >
        {dirname(normalized)}
      </div>
    </div>
  );
}

function SoundResult({ sound: { labels, failed, error } }: { sound: IndexedSound }) {
  if (failed) {
    return (
      <Tooltip content={error || 'The reason is not known'}>
        <Tag minimal intent="warning">
          Unreadable
        </Tag>
      </Tooltip>
    );
  }
  if (labels?.length === 0) {
    return <span className={classNames(Classes.TEXT_MUTED, Classes.TEXT_SMALL)}>Unclear</span>;
  }
  return labels?.map((label) => (
    <Tag key={label} minimal>
      {label}
    </Tag>
  ));
}

export default function IndexedSounds({ status }: { status: SoundSearchStatus }) {
  const [search, setSearch] = useState('');
  const [filter] = useDebounceValue(search, 200);
  const [view, setView] = useState('all');
  const [isHovered, setIsHovered] = useState(false);
  const { playing, toggle } = useSoundPlayer();

  const failedOnly = view === 'failed' && status.failed > 0;
  const isRunning = status.phase === 'indexing';
  const { data } = useQuery({
    // Includes isRunning so that the last ones show up once it stops
    queryKey: [QueryKeys.indexedSounds, filter, failedOnly, isRunning],
    queryFn: () => window.api.getIndexedSounds({ filter, failedOnly, limit: LIMIT }),
    placeholderData: keepPreviousData,
    refetchInterval: (query) => {
      const isLabelling =
        status.modelReady && query.state.data?.sounds.some((s) => !s.failed && !s.labels);
      // Rows shouldn't move away while they're being clicked
      return isLabelling || (isRunning && !isHovered) ? 1000 : false;
    },
  });

  return (
    <div className="indexed-sounds-panel">
      <div>
        <H5>Processed sounds</H5>
        <div className={Classes.TEXT_MUTED}>
          The words are what the model hears in a sound, and can be wrong. Searching doesn&apos;t
          use them, it compares the sounds themselves.
        </div>
      </div>
      <div className="indexed-sounds-header">
        <InputGroup
          leftIcon="filter"
          placeholder="Filter by name or folder"
          value={search}
          onValueChange={setSearch}
        />
        {status.failed > 0 && (
          <SegmentedControl
            size="small"
            value={failedOnly ? 'failed' : 'all'}
            onValueChange={setView}
            options={[
              { label: 'All', value: 'all' },
              { label: `Unreadable (${status.failed.toLocaleString()})`, value: 'failed' },
            ]}
          />
        )}
      </div>
      {status.currentPath && (
        <div className="indexed-sound">
          <Spinner size={16} />
          <SoundName path={status.currentPath} />
          <span className={classNames(Classes.TEXT_MUTED, Classes.TEXT_SMALL)}>Processing</span>
        </div>
      )}
      <div
        className="indexed-sounds"
        onMouseEnter={() => setIsHovered(true)}
        onMouseLeave={() => setIsHovered(false)}
      >
        {data?.sounds.map((sound) => (
          <div key={sound.path} className="indexed-sound">
            <Button
              variant="minimal"
              size="small"
              icon={playing === sound.path ? 'stop' : 'play'}
              aria-label={playing === sound.path ? 'Stop' : 'Play'}
              onClick={() => toggle(sound.path)}
            />
            <SoundName path={sound.path} />
            <div className="indexed-sound-labels">
              <SoundResult sound={sound} />
            </div>
          </div>
        ))}
      </div>
      {data && (
        <div className={classNames(Classes.TEXT_MUTED, Classes.TEXT_SMALL)}>
          {data.total > data.sounds.length
            ? `Showing the last ${data.sounds.length} of ${data.total.toLocaleString()}`
            : `${data.total.toLocaleString()} ${data.total === 1 ? 'sound' : 'sounds'}`}
        </div>
      )}
    </div>
  );
}
