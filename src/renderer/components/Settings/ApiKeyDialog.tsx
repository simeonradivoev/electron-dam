import {
  Button,
  Callout,
  Dialog,
  DialogBody,
  DialogFooter,
  FormGroup,
  InputGroup,
} from '@blueprintjs/core';
import { useState } from 'react';
import { getErrorMessage } from 'renderer/scripts/utils';

/** Asks for an API key, for stores that have no login page apps can use */
export default function ApiKeyDialog({
  title,
  keysUrl,
  isOpen,
  isPending,
  error,
  onClose,
  onSubmit,
}: {
  title: string;
  /** Page of the store where users create their keys */
  keysUrl: string;
  isOpen: boolean;
  isPending: boolean;
  error: Error | null;
  onClose: () => void;
  onSubmit: (apiKey: string) => void;
}) {
  const [apiKey, setApiKey] = useState('');

  return (
    <Dialog
      isOpen={isOpen}
      onClose={onClose}
      onClosed={() => setApiKey('')}
      title={`Login to ${title}`}
      icon="key"
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          onSubmit(apiKey);
        }}
      >
        <DialogBody>
          <p>
            Create a key on the{' '}
            <a href={keysUrl} target="_blank" rel="noreferrer">
              API keys page
            </a>{' '}
            of your {title} account and paste it here. It is stored encrypted on this computer, and
            you can revoke it on the same page.
          </p>
          <FormGroup label="API key" labelFor="api-key">
            <InputGroup
              id="api-key"
              type="password"
              autoComplete="off"
              autoFocus
              value={apiKey}
              onValueChange={setApiKey}
            />
          </FormGroup>
          {error && <Callout intent="danger">{getErrorMessage(error)}</Callout>}
        </DialogBody>
        <DialogFooter
          actions={
            <>
              <Button text="Cancel" onClick={onClose} />
              <Button
                type="submit"
                intent="primary"
                icon="log-in"
                text="Login"
                loading={isPending}
                disabled={!apiKey.trim()}
              />
            </>
          }
        />
      </form>
    </Dialog>
  );
}
