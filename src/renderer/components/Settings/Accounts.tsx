import { Button, ButtonGroup, FormGroup, Spinner, SpinnerSize } from '@blueprintjs/core';
import { Tag } from '@blueprintjs/icons';
import { useIsMutating, useMutation, useQuery } from '@tanstack/react-query';
import React from 'react';
import { ProviderIcons } from 'renderer/scripts/bundles';
import { LoginProvider } from 'shared/constants';

function AccountField({ type, title }: { type: LoginProvider; title: string }) {
  const isLoggingIn = useIsMutating({ mutationKey: ['login', type] }) > 0;
  const isLoggingOut = useIsMutating({ mutationKey: ['logout', type] }) > 0;

  const loggedIn = useQuery({
    queryKey: ['loggedIn', type],
    queryFn: () => window.api.checkLogin(type),
  });

  const loginMutation = useMutation({
    mutationKey: ['login', type],
    mutationFn: () => window.api.login(type),
    onSettled: (d, e, v, r, context) =>
      context.client.invalidateQueries({ queryKey: ['loggedIn', type] }),
  });

  const logoutMutation = useMutation({
    mutationKey: ['logout', type],
    mutationFn: () => window.api.logout(type),
    onSettled: (d, e, v, r, context) =>
      context.client.invalidateQueries({ queryKey: ['loggedIn', type] }),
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
          onClick={() => loginMutation.mutate()}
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
    </FormGroup>
  );
}

export default function Accounts() {
  return (
    <>
      <AccountField type={LoginProvider.Humble} title="Humble Bundles" />
      <AccountField type={LoginProvider.Fab} title="Fab" />
      <AccountField type={LoginProvider.Unity} title="Unity Asset Store" />
    </>
  );
}
