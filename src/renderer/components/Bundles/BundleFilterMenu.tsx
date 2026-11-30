import { Button, InputGroup, Menu, MenuDivider, MenuItem, Popover, Tag } from '@blueprintjs/core';
import { useMemo, useState } from 'react';
import {
  BundleFacet,
  BundleFilters,
  BundleSource,
  countBy,
  filterBundles,
  getBundleKind,
  getBundleSource,
  getBundleTags,
} from 'renderer/scripts/bundle-filters';
import { ProviderIcons, ProviderNames } from 'renderer/scripts/bundles';
import { toggleElementMutable } from 'renderer/scripts/utils';
import { LoginProvider } from 'shared/constants';

const KindOptions = [
  { value: 'folder', label: 'Folder', icon: 'folder-close' },
  { value: 'archive', label: 'Archive', icon: 'compressed' },
  { value: 'virtual', label: 'Virtual', icon: 'cloud' },
] as const;

const SourceOptions: { value: BundleSource; label: string; icon: JSX.Element | 'box' }[] = [
  ...Object.values(LoginProvider).map((value) => ({
    value,
    label: ProviderNames[value],
    icon: ProviderIcons[value] ?? ('box' as const),
  })),
  { value: 'other', label: 'Other', icon: 'box' },
];

// Imported bundles can bring in thousands of tags, the rest are reachable by searching
const maxTags = 50;

interface Props {
  bundles: BundleInfo[];
  filters: BundleFilters;
  onChange: (filters: BundleFilters) => void;
}

function BundleFilterContent({ bundles, filters, onChange }: Props) {
  const [tagQuery, setTagQuery] = useState('');

  const kindCounts = useMemo(
    () => countBy(filterBundles(bundles, filters, 'kinds'), (b) => [getBundleKind(b)]),
    [bundles, filters],
  );
  const sourceCounts = useMemo(
    () => countBy(filterBundles(bundles, filters, 'sources'), (b) => [getBundleSource(b)]),
    [bundles, filters],
  );
  // Tags narrow the results, so count them in what is already visible
  const tagCounts = useMemo(
    () => countBy(filterBundles(bundles, filters), getBundleTags),
    [bundles, filters],
  );

  const tags = useMemo(() => {
    const query = tagQuery.trim().toLowerCase();
    return Array.from(tagCounts.entries())
      .filter(([tag]) => !filters.tags.includes(tag) && tag.toLowerCase().includes(query))
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  }, [tagCounts, tagQuery, filters.tags]);

  const option = <K extends BundleFacet>(
    facet: K,
    value: BundleFilters[K][number],
    text: string,
    count: number | undefined,
    icon: React.ComponentProps<typeof MenuItem>['icon'],
  ) => {
    const selectedValues = filters[facet] as BundleFilters[K][number][];
    const selected = selectedValues.includes(value);
    return (
      <MenuItem
        key={value}
        roleStructure="listoption"
        shouldDismissPopover={false}
        selected={selected}
        disabled={!selected && !count}
        icon={icon}
        text={text}
        labelElement={count ?? 0}
        onClick={() =>
          onChange({ ...filters, [facet]: toggleElementMutable(selectedValues, value) })
        }
      />
    );
  };

  return (
    <Menu className="bundle-filter-menu">
      <MenuDivider title="Type" />
      {KindOptions.map((o) => option('kinds', o.value, o.label, kindCounts.get(o.value), o.icon))}
      <MenuDivider title="Source" />
      {SourceOptions.map((o) =>
        option('sources', o.value, o.label, sourceCounts.get(o.value), o.icon),
      )}
      <MenuDivider title="Tags" />
      <li>
        <InputGroup
          leftIcon="search"
          placeholder="Find tag"
          type="search"
          value={tagQuery}
          onChange={(e) => setTagQuery(e.target.value)}
        />
      </li>
      <li>
        <ul className="bundle-filter-tags">
          {filters.tags.map((tag) => option('tags', tag, tag, tagCounts.get(tag), 'tag'))}
          {tags.slice(0, maxTags).map(([tag, count]) => option('tags', tag, tag, count, 'tag'))}
          {tags.length > maxTags && (
            <MenuItem disabled text={`${tags.length - maxTags} more, search to find them`} />
          )}
          {tags.length === 0 && filters.tags.length === 0 && <MenuItem disabled text="No tags" />}
        </ul>
      </li>
    </Menu>
  );
}

/** Button opening the bundle filters, the text filter is the search box of the grid itself */
export function BundleFilterMenu({ bundles, filters, onChange }: Props) {
  const activeCount = filters.kinds.length + filters.sources.length + filters.tags.length;

  return (
    <Popover
      minimal
      position="bottom-right"
      content={<BundleFilterContent bundles={bundles} filters={filters} onChange={onChange} />}
    >
      <Button
        variant="minimal"
        icon="filter"
        className="bundle-filter-button"
        active={activeCount > 0}
        title="Filter Bundles"
        endIcon="caret-down"
      >
        {activeCount > 0 ? `Filter (${activeCount})` : 'Filter'}
      </Button>
    </Popover>
  );
}

interface SummaryProps extends Omit<Props, 'bundles'> {
  onClear: () => void;
  shown: number;
  total: number;
}

/** Summary of what is being filtered, with each filter removable on its own */
export function BundleFilterSummary({ filters, onChange, onClear, shown, total }: SummaryProps) {
  return (
    <div className="bundle-filter-summary">
      <span>
        {shown} of {total} bundles
      </span>
      {KindOptions.filter((o) => filters.kinds.includes(o.value)).map((o) => (
        <Tag
          key={`kind-${o.value}`}
          minimal
          icon={o.icon}
          onRemove={() =>
            onChange({ ...filters, kinds: filters.kinds.filter((k) => k !== o.value) })
          }
        >
          {o.label}
        </Tag>
      ))}
      {SourceOptions.filter((o) => filters.sources.includes(o.value)).map((o) => (
        <Tag
          key={`source-${o.value}`}
          minimal
          icon={o.icon}
          onRemove={() =>
            onChange({ ...filters, sources: filters.sources.filter((s) => s !== o.value) })
          }
        >
          {o.label}
        </Tag>
      ))}
      {filters.tags.map((tag) => (
        <Tag
          key={`tag-${tag}`}
          minimal
          icon="tag"
          onRemove={() => onChange({ ...filters, tags: filters.tags.filter((t) => t !== tag) })}
        >
          {tag}
        </Tag>
      ))}
      <Button size="small" variant="minimal" icon="cross" onClick={onClear}>
        Clear
      </Button>
    </div>
  );
}
