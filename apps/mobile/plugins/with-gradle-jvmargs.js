const { withGradleProperties } = require('@expo/config-plugins');

/**
 * Raises the Gradle daemon's heap above the Expo template default.
 *
 * With the template's `-Xmx2048m`, `:app:packageDebug` fails with "Java heap
 * space" once the app carries Firebase, WebRTC, contacts and the Expo modules:
 * the packaging step loads every class of the debug variant at once.
 *
 * The value has to live here rather than in `android/gradle.properties`, which
 * `expo prebuild` regenerates and git does not track (AGENTS.md §11.11).
 * Changing the heap is an operational decision, not a source change, so it is
 * applied on every prebuild instead of being hand-edited.
 */
const JVM_ARGS = '-Xmx4096m -XX:MaxMetaspaceSize=1024m';

module.exports = function withGradleJvmArgs(config) {
  return withGradleProperties(config, (config) => {
    const existing = config.modResults.find(
      (item) => item.type === 'property' && item.key === 'org.gradle.jvmargs',
    );

    if (existing !== undefined) {
      existing.value = JVM_ARGS;
    } else {
      config.modResults.push({
        type: 'property',
        key: 'org.gradle.jvmargs',
        value: JVM_ARGS,
      });
    }

    return config;
  });
};
