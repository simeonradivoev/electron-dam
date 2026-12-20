import { Alert, Button, ButtonGroup, Callout, Classes, H5, ProgressBar } from '@blueprintjs/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import classNames from 'classnames';
import { useState } from 'react';
import { humanFileSize, QueryKeys } from 'renderer/scripts/utils';
import IndexedSounds from './IndexedSounds';

function formatSeconds(seconds: number) {
  if (seconds < 60) {
    return 'Under a minute';
  }
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

function Meter({ label, value, detail }: { label: string; value: number; detail: string }) {
  return (
    <div className="resource-meter">
      <div className="resource-meter-header">
        <span>{label}</span>
        <span className={Classes.TEXT_MUTED}>{detail}</span>
      </div>
      <ProgressBar
        animate={false}
        stripes={false}
        intent={value > 0.9 ? 'warning' : 'primary'}
        value={Math.min(value, 1)}
      />
    </div>
  );
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="resource-fact">
      <span className={Classes.TEXT_MUTED}>{label}</span>
      <H5>{value}</H5>
    </div>
  );
}

function Resources({ resources }: { resources: SoundSearchResources }) {
  const { cpuPercent, memoryBytes, totalMemoryBytes, device, gpu } = resources;
  return (
    <div className="resource-meters">
      <Meter
        label="Processor"
        value={cpuPercent / 100}
        detail={`${Math.round(cpuPercent)}% of all cores`}
      />
      <Meter
        label="Memory"
        value={memoryBytes / totalMemoryBytes}
        detail={`${humanFileSize(memoryBytes)} of ${humanFileSize(totalMemoryBytes)}`}
      />
      {gpu && (
        <>
          <Meter
            label="Graphics card"
            value={gpu.percent / 100}
            detail={`${gpu.percent}%, whole computer`}
          />
          <Meter
            label="Graphics memory"
            value={gpu.memoryBytes / gpu.totalMemoryBytes}
            detail={`${humanFileSize(gpu.memoryBytes)} of ${humanFileSize(gpu.totalMemoryBytes)}, whole computer`}
          />
        </>
      )}
      <div className={classNames(Classes.TEXT_MUTED, Classes.TEXT_SMALL)}>
        {device === 'cpu' && 'Running on the processor. '}
        {device &&
          device !== 'cpu' &&
          `Running on the graphics card${gpu ? ` (${gpu.name})` : ''}. `}
        It runs at a lower priority than other programs.
      </div>
    </div>
  );
}

export default function SoundSearch() {
  const queryClient = useQueryClient();
  const [confirmsDelete, setConfirmsDelete] = useState(false);
  const { data: status } = useQuery({
    queryKey: [QueryKeys.soundSearch],
    queryFn: () => window.api.getSoundSearchStatus(),
    refetchInterval: 1000,
  });
  const onSettled = () => queryClient.invalidateQueries({ queryKey: [QueryKeys.soundSearch] });
  const start = useMutation({ mutationFn: () => window.api.startSoundSearch(), onSettled });
  const stop = useMutation({ mutationFn: () => window.api.stopSoundSearch(), onSettled });
  const remove = useMutation({ mutationFn: () => window.api.deleteSoundSearch(), onSettled });

  if (!status) {
    return <div className={Classes.TEXT_MUTED}>Open a project to use sound search.</div>;
  }

  const isRunning = !!status.phase;
  const isDownloading = status.phase === 'downloading';
  const isComplete = status.total > 0 && status.indexed + status.failed >= status.total;
  const progress = isDownloading
    ? (status.downloadedBytes ?? 0) / status.modelBytes
    : (isComplete ? status.indexed - status.unmeasured : status.indexed) /
      Math.max(status.total, 1);
  let startText = status.indexed > 0 ? 'Continue' : 'Start';
  if (isComplete && status.unmeasured > 0) {
    startText = 'Measure Sounds';
  }

  let title = 'Not set up';
  if (isDownloading) {
    title = 'Downloading model';
  } else if (isRunning) {
    title = isComplete ? 'Measuring sounds' : 'Indexing sounds';
  } else if (isComplete) {
    title = 'Up to date';
  } else if (status.state === 'paused') {
    title = 'Stopped';
  } else if (status.indexed > 0) {
    title = 'Not complete';
  }

  return (
    <div className="sound-search">
      <div className="sound-search-main">
        <p className={Classes.TEXT_MUTED}>
          Lets agents find audio by what it sounds like instead of what it is called. Every sound is
          processed once on this computer. You can stop at any time and continue later, and what is
          done already can be searched.
        </p>
        <Callout
          title={title}
          icon={isComplete && !isRunning ? 'tick' : 'volume-up'}
          intent={isRunning ? 'primary' : 'none'}
        >
          <ProgressBar
            className="sound-search-progress"
            animate={isRunning}
            stripes={isRunning}
            intent={isComplete ? 'success' : 'primary'}
            value={progress}
          />
          <div className="resource-facts">
            {isDownloading ? (
              <Fact
                label="Downloaded"
                value={`${humanFileSize(status.downloadedBytes ?? 0)} of ${humanFileSize(status.modelBytes)}`}
              />
            ) : (
              <Fact
                label="Sounds"
                value={`${status.indexed.toLocaleString()} of ${status.total.toLocaleString()}`}
              />
            )}
            {status.soundsPerSecond !== undefined && (
              <Fact label="Speed" value={`${status.soundsPerSecond.toFixed(1)} per second`} />
            )}
            {status.secondsLeft !== undefined && (
              <Fact label="Time left" value={formatSeconds(status.secondsLeft)} />
            )}
            {status.failed > 0 && (
              <Fact label="Unreadable" value={status.failed.toLocaleString()} />
            )}
            {status.unmeasured > 0 && (
              <Fact label="Not measured" value={status.unmeasured.toLocaleString()} />
            )}
          </div>
          {isComplete && !isRunning && status.unmeasured > 0 && (
            <p>
              Some sounds were processed by an older version. Measuring their length and tone makes
              similar sounds more accurate. It reads every one of them, which can take an hour or
              more for large libraries.
            </p>
          )}
          <ButtonGroup>
            {isRunning ? (
              <Button
                icon="stop"
                intent="danger"
                loading={stop.isPending}
                onClick={() => stop.mutate()}
              >
                Stop
              </Button>
            ) : (
              <Button
                icon="play"
                intent="primary"
                loading={start.isPending}
                onClick={() => start.mutate()}
              >
                {startText}
                {!status.modelReady && ` (downloads ${humanFileSize(status.modelBytes)})`}
              </Button>
            )}
            <Button
              icon="trash"
              disabled={status.indexed === 0 && !status.modelReady}
              loading={remove.isPending}
              onClick={() => setConfirmsDelete(true)}
            >
              Delete
            </Button>
          </ButtonGroup>
        </Callout>

        <H5>Resources</H5>
        {status.resources ? (
          <Resources resources={status.resources} />
        ) : (
          <div className={Classes.TEXT_MUTED}>Not using the processor or memory right now.</div>
        )}
        <div className="resource-facts">
          <Fact
            label="Model on disk"
            value={status.modelReady ? humanFileSize(status.modelBytes) : 'Not downloaded'}
          />
          <Fact label="Sound index on disk" value={humanFileSize(status.indexBytes)} />
        </div>
      </div>

      {(status.indexed > 0 || status.failed > 0 || status.currentPath) && (
        <IndexedSounds status={status} />
      )}

      <Alert
        isOpen={confirmsDelete}
        icon="trash"
        intent="danger"
        confirmButtonText="Delete"
        cancelButtonText="Cancel"
        onCancel={() => setConfirmsDelete(false)}
        onConfirm={() => {
          setConfirmsDelete(false);
          remove.mutate();
        }}
      >
        This deletes the model and the sound index of this project. Your files are not touched, but
        everything has to be downloaded and indexed again to use sound search.
      </Alert>
    </div>
  );
}
