import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const run = (command, args, cwd = root, env = process.env) => {
  const child = spawnSync(command, args, { cwd, env, stdio: 'inherit' });
  if (child.error) throw child.error;
  if (child.status !== 0) process.exit(child.status ?? 1);
};
run(process.execPath, ['scripts/fixtures.mjs']);
run(process.execPath, ['scripts/licenses.mjs']);
run(process.execPath, ['scripts/vendor.mjs']);
const native = path.join(root, 'native');
run('cargo', ['fmt', '--all', '--check'], native);
run('cargo', ['clippy', '--locked', '--all-targets', '--', '-D', 'warnings'], native);
run(process.execPath, ['--test', 'tests/install.test.mjs', 'tests/release.test.mjs']);
run(process.execPath, ['scripts/forge.mjs', 'test']);
run(process.execPath, ['scripts/build.mjs']);
const { binary } = JSON.parse(readFileSync(path.join(root, 'build/build.json'), 'utf8'));
run(process.platform === 'win32' ? 'python' : 'python3', ['tests/cli.py'], root, { ...process.env, TWCANON_BINARY: path.join(root, binary) });
