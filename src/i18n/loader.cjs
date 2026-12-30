/** Lets the build show the texts of a screen in the language of the visitor; see transform.cjs. */
const { transform } = require('./transform.cjs');

module.exports = function loader(source) {
  // A changed rule makes the screens again, also from a saved build.
  this.addDependency?.(require.resolve('./transform.cjs'));
  const { code, map } = transform(source, this.resourcePath);
  this.callback(null, code, map ?? undefined);
};
