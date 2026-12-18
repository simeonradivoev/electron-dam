import { Button, ButtonGroup, FormGroup, Spinner, SpinnerSize } from '@blueprintjs/core';
import { Tag } from '@blueprintjs/icons';
import { useIsMutating, useMutation, useQuery } from '@tanstack/react-query';
import React, { useState } from 'react';
import { ProviderIcons } from 'renderer/scripts/bundles';
import { QueryKeys } from 'renderer/scripts/utils';
import { LoginProvider } from 'shared/constants';
import ApiKeyDialog from './ApiKeyDialog';

/** Stores that are signed in to with an API key instead of their own login page */
const ApiKeyPages: Partial<Record<LoginProvider, string>> = {
  itch: 'https://itch.io/user/settings/api-keys',
};

function AccountField({ type, title }: { type: LoginProvider; title: string }) {
  const apiKeysUrl = ApiKeyPages[type];
  const [isEnteringKey, setIsEnteringKey] = useState(false);
  const isLoggingIn = useIsMutating({ mutationKey: ['login', type] }) > 0;
  const isLoggingOut = useIsMutating({ mutationKey: ['logout', type] }) > 0;

  const loggedIn = useQuery({
    queryKey: ['loggedIn', type],
    queryFn: () => window.api.checkLogin(type),
  });

  const loginMutation = useMutation({
    mutationKey: ['login', type],
    mutationFn: (apiKey?: string) => window.api.login(type, apiKey),
    onSuccess: () => setIsEnteringKey(false),
    onSettled: (d, e, v, r, context) =>
      context.client.invalidateQueries({ queryKey: ['loggedIn', type] }),
  });

  const logoutMutation = useMutation({
    mutationKey: ['logout', type],
    mutationFn: () => window.api.logout(type),
    onSettled: (d, e, v, r, context) => {
      context.client.removeQueries({ queryKey: [QueryKeys.importCollections, type] });
      context.client.invalidateQueries({ queryKey: ['loggedIn', type] });
    },
  });

  const loginStatus = loggedIn.data === true ? 'Logged In' : 'Unknown';

  return (
    <FormGroup
      label={
        <>
          {ProviderIcons[type]} {title}
        </>
      }
    >
      <ButtonGroup>
        <Button
          variant="minimal"
          icon={!loggedIn.isFetching && loggedIn.data === true ? 'tick' : undefined}
        >
          {loggedIn.isPending || loggedIn.isFetching ? (
            <Spinner size={SpinnerSize.SMALL} />
          ) : (
            loginStatus
          )}
        </Button>
        <Button
          icon="log-in"
          intent="primary"
          disabled={loggedIn.data === true || loggedIn.isFetching || isLoggingIn}
          endIcon={loginMutation.isPending && <Spinner size={SpinnerSize.SMALL} />}
          onClick={() => {
            if (apiKeysUrl) {
              loginMutation.reset();
              setIsEnteringKey(true);
            } else {
              loginMutation.mutate(undefined);
            }
          }}
        >
          Login
        </Button>
        <Button
          disabled={loggedIn.data !== true || loggedIn.isFetching || isLoggingOut}
          intent="danger"
          icon="log-out"
          onClick={() => logoutMutation.mutate()}
        >
          Logout
        </Button>
      </ButtonGroup>
      {apiKeysUrl && (
        <ApiKeyDialog
          title={title}
          keysUrl={apiKeysUrl}
          isOpen={isEnteringKey}
          isPending={loginMutation.isPending}
          error={loginMutation.error}
          onClose={() => setIsEnteringKey(false)}
          onSubmit={(apiKey) => loginMutation.mutate(apiKey)}
        />
      )}
    </FormGroup>
  );
}

export default function Accounts() {
  return (
    <>
      <AccountField type={LoginProvider.Humble} title="Humble Bundles" />
      <AccountField type={LoginProvider.Fab} title="Fab" />
      <AccountField type={LoginProvider.Unity} title="Unity Asset Store" />
      <AccountField type={LoginProvider.Itch} title="itch.io" />
    </>
  );
}
