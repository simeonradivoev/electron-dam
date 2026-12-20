import { Tag, Tooltip } from '@blueprintjs/core';
import { useQuery } from '@tanstack/react-query';
import { QueryKeys } from 'renderer/scripts/utils';

const MAX_RETRIES = 90;

/** What sound search hears in a sound, if it was processed already */
export default function SoundLabels({ path }: { path: string }) {
  const { data: sound } = useQuery({
    queryKey: [QueryKeys.indexedSounds, 'labels', path],
    queryFn: () => window.api.getIndexedSound(path),
    staleTime: 0,
    // The labels take about half a minute to be ready the first time
    refetchInterval: ({ state }) =>
      state.data && !state.data.failed && !state.data.labels && state.dataUpdateCount < MAX_RETRIES
        ? 1000
        : false,
  });

  if (!sound?.labels?.length) {
    return null;
  }
  return (
    <Tooltip content="What sound search hears. It can be wrong, and searching compares the sound itself, not these words.">
      <Tag icon="volume-up" minimal>
        {sound.labels.join(', ')}
      </Tag>
    </Tooltip>
  );
}
