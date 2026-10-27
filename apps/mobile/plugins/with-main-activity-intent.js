const { withMainActivity } = require('@expo/config-plugins');

const NAME_ANCHOR = 'override fun getMainComponentName(): String = "main"';
const IMPORT_ANCHOR = 'import android.os.Build';

const OVERRIDE = `

  override fun onNewIntent(intent: Intent) {
    // The notification's Answer action relaunches the singleTop MainActivity;
    // Android keeps the stale original intent unless setIntent stores the new
    // one, which made TelecomCall.consumeLaunchOffer lose EXTRA_AUTO_ANSWER.
    setIntent(intent)
    super.onNewIntent(intent)
  }`;

module.exports = function withMainActivityLaunchOffer(config) {
  return withMainActivity(config, (mod) => {
    const contents = mod.modResults.contents;

    if (!contents.includes('fun onNewIntent(')) {
      if (!contents.includes(NAME_ANCHOR)) {
        throw new Error('withMainActivityLaunchOffer: getMainComponentName anchor not found');
      }
      mod.modResults.contents = contents.replace(NAME_ANCHOR, `${NAME_ANCHOR}${OVERRIDE}`);
    }

    if (!contents.includes('import android.content.Intent')) {
      if (!contents.includes(IMPORT_ANCHOR)) {
        throw new Error('withMainActivityLaunchOffer: import anchor not found');
      }
      mod.modResults.contents = mod.modResults.contents.replace(
        IMPORT_ANCHOR,
        `import android.content.Intent\n${IMPORT_ANCHOR}`,
      );
    }

    return mod;
  });
};
