// Lets `node` run the benchmark's TypeScript source with no build step (docs/tech/benchmark.md 1.2):
// Node's type stripping runs the .ts files, and this hook maps a relative `*.js` import that is
// not found to the `*.ts` file next to it. Loaded with `node --import`.
import module from 'node:module';
import process from 'node:process';

// Checked first: an older Node can neither strip types nor register this hook. The registerHooks
// check also stops Node 23.0–23.5, which strips types but has no registerHooks.
const [major = 0, minor = 0] = process.versions.node.split('.').map(Number);
if (major < 22 || (major === 22 && minor < 18) || typeof module.registerHooks !== 'function') {
  process.stderr.write(`The benchmark needs Node 22.18 or later; found ${process.version}.\n`);
  process.exit(1);
}

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    try {
      return nextResolve(specifier, context);
    } catch (error) {
      const relativeJs = /^\.\.?\//.test(specifier) && specifier.endsWith('.js');
      if (!relativeJs || error?.code !== 'ERR_MODULE_NOT_FOUND') throw error;
      return nextResolve(`${specifier.slice(0, -3)}.ts`, context);
    }
  },
});
