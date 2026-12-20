import type { CollectionsStore } from '../collections-api';

/** What the MCP tools can see of the open project */
export interface McpProject {
  projectDir: string;
  indexing: boolean;
  /** Set once the project's handlers are registered */
  collections?: CollectionsStore;
}

let current: McpProject | undefined;

export function getMcpProject() {
  return current;
}

/** Makes a project available to the tools until the returned function is called. */
export function openMcpProject(projectDir: string) {
  const project: McpProject = { projectDir, indexing: false };
  current = project;

  return {
    project,
    close: () => {
      // The next project can open before the previous one finished closing
      if (current === project) {
        current = undefined;
      }
    },
  };
}
