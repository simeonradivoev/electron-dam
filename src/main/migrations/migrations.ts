import { ProjectMigration } from 'main/storage/project-migrations';

const ctx = require.context(
  './', // relative to this file
  false, // no subdirectories
  /\/\d+-[^/]+\.ts$/, // only numbered files
);

const migrations: ProjectMigration[] = ctx
  .keys()
  .filter((key) => key.startsWith('./'))
  .sort()
  .map((key) => {
    const { isNeeded, up } = ctx<Omit<ProjectMigration, 'name'>>(key);
    return { name: key.replace('./', ''), isNeeded, up };
  });

export default migrations;
