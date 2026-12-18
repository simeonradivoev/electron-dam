import {
  Button,
  Checkbox,
  Dialog,
  DialogBody,
  DialogFooter,
  Divider,
  NonIdealState,
  Spinner,
  Switch,
} from '@blueprintjs/core';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { ProviderNames } from 'renderer/scripts/bundles';
import { getErrorMessage, QueryKeys, toggleElementMutable } from 'renderer/scripts/utils';
import { ITCH_OWNED_COLLECTION, LoginProvider } from 'shared/constants';

/** Lets the user choose which of their itch.io collections to import */
export default function ImportCollectionsDialog({
  isOpen,
  onClose,
  onImport,
}: {
  isOpen: boolean;
  onClose: () => void;
  onImport: (options: ImportOptions) => void;
}) {
  const provider = LoginProvider.Itch;
  const navigate = useNavigate();
  const [selected, setSelected] = useState<string[]>([]);
  const [includeGames, setIncludeGames] = useState(false);
  const {
    data: collections,
    error,
    isFetching,
  } = useQuery({
    enabled: isOpen,
    retry: false,
    refetchOnWindowFocus: false,
    queryKey: [QueryKeys.importCollections, provider],
    queryFn: () => window.api.getImportCollections(provider),
  });

  const options: ImportCollection[] = [
    { id: ITCH_OWNED_COLLECTION, name: 'Everything I own' },
    ...(collections ?? []),
  ];
  // Collections can be deleted between two imports
  const toImport = options.map((c) => c.id).filter((id) => selected.includes(id));

  const renderBody = () => {
    if (isFetching) return <NonIdealState icon={<Spinner />} title="Loading collections" />;
    if (error) {
      return (
        <NonIdealState
          icon="error"
          title="Could not load your collections"
          description={getErrorMessage(error)}
          action={
            <Button icon="user" text="Accounts" onClick={() => navigate('/settings/accounts')} />
          }
        />
      );
    }
    return (
      <>
        {options.map(({ id, name, count }) => (
          <Checkbox
            key={id}
            checked={selected.includes(id)}
            label={count === undefined ? name : `${name} (${count})`}
            onChange={() => setSelected((previous) => toggleElementMutable(previous, id))}
          />
        ))}
        <Divider />
        <Switch
          checked={includeGames}
          label="Include games"
          onChange={(e) => setIncludeGames(e.currentTarget.checked)}
        />
      </>
    );
  };

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      icon="import"
      title={`Import from ${ProviderNames[provider]}`}
    >
      <DialogBody>{renderBody()}</DialogBody>
      <DialogFooter
        actions={
          <>
            <Button text="Cancel" onClick={onClose} />
            <Button
              intent="primary"
              icon="import"
              text="Import"
              disabled={isFetching || !!error || toImport.length === 0}
              onClick={() => onImport({ collections: toImport, includeGames })}
            />
          </>
        }
      />
    </Dialog>
  );
}
