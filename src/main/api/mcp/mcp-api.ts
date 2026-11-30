import { randomBytes } from 'crypto';
import { Server } from 'http';
import log from 'electron-log/main';
import Store from 'electron-store';
import { appVersion } from 'main/util';
import { MainIpcGetter, StoreSchema } from '../../../shared/constants';
import { getSetting } from '../settings';
import { getMcpUrl, startMcpServer, stopMcpServer } from './mcp-server';
import { createMcpTools, mcpInstructions } from './mcp-tools';

/** Runs the MCP server for as long as it's enabled in the settings */
export default function InitializeMcpApi(api: MainIpcGetter, store: Store<StoreSchema>) {
  let server: Server | undefined;
  let error: string | undefined;

  function getToken() {
    let token = store.get('mcpToken');
    if (!token) {
      token = randomBytes(24).toString('hex');
      store.set('mcpToken', token);
    }
    return token;
  }

  async function restart() {
    if (server) {
      await stopMcpServer(server);
      server = undefined;
    }
    error = undefined;
    if (!getSetting(store, 'mcpEnabled')) {
      return;
    }

    const port = getSetting(store, 'mcpPort');
    try {
      server = await startMcpServer({
        port,
        token: getToken(),
        version: appVersion ?? '',
        instructions: mcpInstructions,
        tools: createMcpTools(store),
      });
      log.log(`MCP server listening on ${getMcpUrl(port)}`);
    } catch (e) {
      const { code, message } = e as NodeJS.ErrnoException;
      error = code === 'EADDRINUSE' ? `Port ${port} is already in use` : message;
      log.error('Could not start MCP server', e);
    }
  }

  // Settings can change again while the server is still starting or stopping
  let queue = Promise.resolve();
  function queueRestart() {
    queue = queue.then(restart).catch((e) => log.error(e));
    return queue;
  }

  store.onDidChange('mcpEnabled', queueRestart);
  store.onDidChange('mcpPort', queueRestart);

  api.getMcpStatus = async () => {
    await queue;
    return {
      running: !!server,
      error,
      url: getMcpUrl(getSetting(store, 'mcpPort')),
      token: server ? getToken() : undefined,
    };
  };
  api.resetMcpToken = async () => {
    store.delete('mcpToken');
    await queueRestart();
  };

  queueRestart();
}
