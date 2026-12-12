const expoConfig = require('eslint-config-expo/flat');

module.exports = [
  ...expoConfig,
  {
    ignores: ['dist/*', 'node_modules/*', 'android/*', 'ios/*', '.github/*'],
  },
  {
    rules: {
      // Shared-value mutation inside gesture/frame worklets is the core
      // Reanimated idiom — the React Compiler immutability rule cannot see
      // across the worklet boundary.
      'react-hooks/immutability': 'off',
      // Loading store/state after an awaited native call on mount is the
      // standard RN data-fetch pattern this rule flags unconditionally.
      'react-hooks/set-state-in-effect': 'off',
    },
  },
];
