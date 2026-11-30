/* eslint-disable react/no-children-prop */
import { Button, ControlGroup, FormGroup, InputGroup, Tag } from '@blueprintjs/core';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { QueryKeys } from 'renderer/scripts/utils';
import { getOption, OptionCategory, Options } from 'shared/constants';
import { useSettings } from './Form';

function buildCommand(url: string, token: string) {
  return `claude mcp add --transport http dam ${url} --header "Authorization: Bearer ${token}"`;
}

export default function Agents() {
  const { form, data, isFetching } = useSettings(OptionCategory.Agents);
  const queryClient = useQueryClient();

  const { data: status } = useQuery({
    queryKey: [QueryKeys.mcpStatus],
    queryFn: () => window.api.getMcpStatus(),
    // The server also restarts when the settings are saved
    refetchInterval: 2000,
  });

  const resetToken = useMutation({
    mutationFn: () => window.api.resetMcpToken(),
    onSettled: () => queryClient.invalidateQueries({ queryKey: [QueryKeys.mcpStatus] }),
  });

  return (
    <>
      <form.AppForm>
        <form.OptionsForm isFetching={isFetching}>
          {Object.keys(Options)
            .filter((key) => getOption(key).category === OptionCategory.Agents)
            .map((key) => (
              <form.AppField
                key={key}
                children={(field) => (
                  <field.Option defaultValue={data?.[key]} isFetching={isFetching} />
                )}
                name={key}
              />
            ))}
        </form.OptionsForm>
      </form.AppForm>
      <FormGroup label="Status">
        {status?.running ? (
          <Tag intent="success" icon="tick">
            Running at {status.url}
          </Tag>
        ) : (
          <Tag intent={status?.error ? 'danger' : 'none'}>
            {status?.error ?? (status ? 'Stopped' : 'Unknown')}
          </Tag>
        )}
      </FormGroup>
      {status?.token && (
        <>
          <FormGroup
            label="Connect Claude Code"
            subLabel="The copied command contains the access token. Anyone with it can read asset information while the app is running."
          >
            <ControlGroup>
              <InputGroup fill readOnly value={buildCommand(status.url, '********')} />
              <Button
                icon="clipboard"
                onClick={() =>
                  navigator.clipboard.writeText(buildCommand(status.url, status.token!))
                }
              >
                Copy
              </Button>
            </ControlGroup>
          </FormGroup>
          <FormGroup label="Access Token" subLabel="Connected agents will have to be added again.">
            <Button
              icon="reset"
              disabled={resetToken.isPending}
              onClick={() => resetToken.mutate()}
            >
              Replace Token
            </Button>
          </FormGroup>
        </>
      )}
    </>
  );
}
