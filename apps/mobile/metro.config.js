const path = require('path');

const { getDefaultConfig } = require('expo/metro-config');
const { withNativeWind } = require('nativewind/metro');

const projectRoot = __dirname;
const workspaceRoot = path.resolve(projectRoot, '../..');

const config = getDefaultConfig(projectRoot);

// `@moshimoshi/shared` is consumed as TypeScript source, not built (AGENTS.md 12),
// so it lives outside this app's folder. Metro refuses to resolve modules above
// the project root unless the workspace root is watched.
config.watchFolders = [workspaceRoot];

// nodeLinker: hoisted (pnpm-workspace.yaml) puts a single node_modules at the
// workspace root, so it must be part of the module resolution path.
config.resolver.nodeModulesPaths = [
  path.resolve(projectRoot, 'node_modules'),
  path.resolve(workspaceRoot, 'node_modules'),
];

module.exports = withNativeWind(config, { input: './src/global.css' });
