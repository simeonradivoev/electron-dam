import {
  Button,
  Checkbox,
  Classes,
  Dialog,
  DialogBody,
  DialogFooter,
  NonIdealState,
  Spinner,
} from '@blueprintjs/core';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { ShowAppToaster } from 'renderer/scripts/toaster';
import {
  getErrorMessage,
  humanFileSize,
  QueryKeys,
  toggleElementMutable,
} from 'renderer/scripts/utils';

/** Lets the user choose which of the packages Unity has downloaded to unpack into bundles */
export default function UnityPackagesDialog({
  isOpen,
  onClose,
  onUnpack,
}: {
  isOpen: boolean;
  onClose: () => void;
  onUnpack: (files: string[]) => void;
}) {
  const [selected, setSelected] = useState<string[]>([]);
  // Packages from other folders than Unity's
  const [chosen, setChosen] = useState<UnityPackageInfo[]>([]);
  const {
    data: downloaded,
    error,
    isFetching,
  } = useQuery({
    enabled: isOpen,
    retry: false,
    refetchOnWindowFocus: false,
    queryKey: [QueryKeys.unityPackages],
    queryFn: () => window.api.getUnityPackages(),
  });

  const packages = [
    ...chosen,
    ...(downloaded ?? []).filter((p) => chosen.every((c) => c.path !== p.path)),
  ];
  const toUnpack = packages.map((p) => p.path).filter((file) => selected.includes(file));
  const notInLibrary = packages.filter((p) => !p.inLibrary).map((p) => p.path);

  const chooseMutation = useMutation({
    mutationFn: () => window.api.chooseUnityPackages(),
    onSuccess: (files) => {
      const paths = files.map((f) => f.path);
      setChosen((previous) => [...previous.filter((p) => !paths.includes(p.path)), ...files]);
      setSelected((previous) => Array.from(new Set([...previous, ...paths])));
    },
    onError: (e) => ShowAppToaster({ message: getErrorMessage(e), intent: 'danger' }),
  });

  const renderBody = () => {
    if (isFetching) return <NonIdealState icon={<Spinner />} title="Looking for packages" />;
    if (packages.length === 0) {
      return (
        <NonIdealState
          icon={error ? 'error' : 'box'}
          title="No packages found"
          description={
            error
              ? getErrorMessage(error)
              : "Download them in the Package Manager of Unity first, or choose files. They don't have to be imported into a Unity project."
          }
        />
      );
    }
    return packages.map(({ path, name, publisher, size, inLibrary }) => (
      <Checkbox
        key={path}
        checked={selected.includes(path)}
        title={path}
        onChange={() => setSelected((previous) => toggleElementMutable(previous, path))}
      >
        {name}{' '}
        <span className={Classes.TEXT_MUTED}>
          {[publisher, humanFileSize(size), inLibrary && 'already in the project']
            .filter(Boolean)
            .join(' · ')}
        </span>
      </Checkbox>
    ));
  };

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      onClosed={() => {
        setSelected([]);
        setChosen([]);
      }}
      icon="archive"
      title="Unpack Unity packages"
    >
      <DialogBody>{renderBody()}</DialogBody>
      <DialogFooter
        actions={
          <>
            <Button text="Cancel" onClick={onClose} />
            <Button
              intent="primary"
              icon="import"
              text={toUnpack.length > 0 ? `Unpack ${toUnpack.length}...` : 'Unpack...'}
              disabled={isFetching || toUnpack.length === 0}
              onClick={() => onUnpack(toUnpack)}
            />
          </>
        }
      >
        <Button
          variant="minimal"
          text="Select new"
          disabled={isFetching || notInLibrary.length === 0}
          onClick={() => setSelected(notInLibrary)}
        />
        <Button
          variant="minimal"
          icon="folder-open"
          text="Choose files..."
          loading={chooseMutation.isPending}
          onClick={() => chooseMutation.mutate()}
        />
      </DialogFooter>
    </Dialog>
  );
}
