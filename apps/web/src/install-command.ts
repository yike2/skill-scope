// The command that installs the CLI of the current release (docs/tech/cli.md 1.2). Client-safe.
export const INSTALL_COMMAND =
  'npm install -g https://github.com/yike2/skill-scope/releases/download/v0.2.0/skill-scope-0.2.0.tgz';

// The page of the latest CLI Release, named by the update hints of the CLI and /runtimes.
export const LATEST_RELEASE_URL = 'https://github.com/yike2/skill-scope/releases/latest';

/** The tarball URL of that Release, its file name and its Release page, taken from INSTALL_COMMAND. */
export const RELEASE_TARBALL_URL = INSTALL_COMMAND.replace(/^npm install -g /, '');
export const RELEASE_TARBALL = RELEASE_TARBALL_URL.slice(RELEASE_TARBALL_URL.lastIndexOf('/') + 1);
export const RELEASE_PAGE_URL = RELEASE_TARBALL_URL.slice(
  0,
  RELEASE_TARBALL_URL.lastIndexOf('/'),
).replace('/releases/download/', '/releases/tag/');

/** The oldest Node the CLI runs on: engines.node of the root package.json (LAND-07 checks it). */
export const NODE_VERSION = '22.22.2';
