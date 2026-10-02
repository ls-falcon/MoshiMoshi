import expoConfig from 'eslint-config-expo/flat.js';

export default [
  ...expoConfig,
  {
    ignores: [
      'dist/**',
      'android/**',
      'ios/**',
      '.expo/**',
      'node_modules/**',
      // The workspace-linked shared package is linted by its own package.
      '../../packages/shared/**',
    ],
  },
];
