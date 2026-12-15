import { UPDATE_HINT } from './args.ts';
import { main } from './main.ts';

const code = await main(process.argv.slice(2), {
  stdout: (text) => process.stdout.write(text),
  stderr: (text) => process.stderr.write(text),
  stderrIsTTY: process.stderr.isTTY === true,
});
process.exitCode = code;
if (code !== 0) process.stderr.write(`${UPDATE_HINT}\n`);
