import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { trainingArgs, writeTraining } from './training.mjs';

// Compara executáveis no workload do treino PGO. Uso: node scripts/bench.mjs [--runs N] nome=binário...
const args = process.argv.slice(2);
const runsIndex = args.indexOf('--runs');
const runs = runsIndex < 0 ? 21 : Number(args.splice(runsIndex, 2)[1]);
const binaries = args.map(arg => {
  const separator = arg.indexOf('=');
  if (separator < 1) throw new Error('Uso: node scripts/bench.mjs [--runs N] nome=binário...');
  return { name: arg.slice(0, separator), file: path.resolve(arg.slice(separator + 1)), times: [] };
});
if (binaries.length < 2 || !Number.isInteger(runs) || runs < 3) throw new Error('Informe ao menos dois binários e --runs ≥ 3.');
const directory = await fs.mkdtemp(path.join(os.tmpdir(), 'twcanon-bench-'));
try {
  await writeTraining(directory);
  const once = binary => {
    const started = process.hrtime.bigint();
    const child = spawnSync(binary.file, trainingArgs, { cwd: directory, stdio: 'ignore', env: { ...process.env, CI: '1' } });
    const elapsed = Number(process.hrtime.bigint() - started) / 1e6;
    if (child.error) throw child.error;
    if (child.status !== 1) throw new Error(`${binary.name} terminou com status ${child.status}; esperado: 1.`);
    return elapsed;
  };
  for (const binary of binaries) for (let warmup = 0; warmup < 2; warmup++) once(binary);
  // Rodadas intercaladas, com ordem rotativa, para diluir variação do runner entre binários.
  for (let round = 0; round < runs; round++) {
    for (let index = 0; index < binaries.length; index++) {
      const binary = binaries[(round + index) % binaries.length];
      binary.times.push(once(binary));
    }
  }
} finally {
  await fs.rm(directory, { recursive: true, force: true });
}
const median = values => {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = sorted.length >> 1;
  return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
};
const reference = median(binaries[0].times);
const rows = binaries.map(binary => ({
  name: binary.name, runs: binary.times.length,
  median_ms: Number(median(binary.times).toFixed(1)),
  min_ms: Number(Math.min(...binary.times).toFixed(1)),
  max_ms: Number(Math.max(...binary.times).toFixed(1)),
  vs_first: Number((median(binary.times) / reference).toFixed(3)),
}));
const table = [
  `| Binário | Mediana (ms) | Mín. | Máx. | Relativo a ${binaries[0].name} |`, '| --- | ---: | ---: | ---: | ---: |',
  ...rows.map(row => `| ${row.name} | ${row.median_ms} | ${row.min_ms} | ${row.max_ms} | ${row.vs_first} |`),
].join('\n');
console.log(table);
console.log(JSON.stringify(rows));
if (process.env.GITHUB_STEP_SUMMARY) await fs.appendFile(process.env.GITHUB_STEP_SUMMARY, `### Desempenho no workload de treino (${runs} rodadas)\n\n${table}\n`);
