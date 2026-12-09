import { spawnSync } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { backend, capture, forge, forgeEnv, host, lto, run, runLogged, sha256, verifyScope } from './forge.mjs';
import { trainingArgs, writeTraining } from './training.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const native = path.join(root, 'native');
const args = process.argv.slice(2);
const pgo = args.includes('--pgo');
const targetIndex = args.indexOf('--target');
const requested = targetIndex < 0 ? undefined : args[targetIndex + 1];
const validArgs = pgo ? ['--pgo'] : [];
if (targetIndex >= 0 && requested) validArgs.push('--target', requested);
if (args.length !== validArgs.length || args.some(value => !validArgs.includes(value))) {
  throw new Error('Uso: node scripts/build.mjs [--pgo] [--target <triple>]');
}
const manifest = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8'));
const metadata = JSON.parse(capture('cargo', ['metadata', '--locked', '--no-deps', '--format-version=1']));
if (metadata.packages.find(pkg => pkg.name === 'tailwind-canonical-native')?.version !== manifest.version) {
  throw new Error('A versão do Cargo deve ser igual à versão npm.');
}
const hostTriple = host();
const target = requested ?? hostTriple;
const library = await backend(hostTriple);
const base = ['build', '--release', '--locked', '--bin', 'twcanon', '--target', target];
const executable = directory => path.join(directory, target, 'release', `twcanon${target.includes('-windows-') ? '.exe' : ''}`);
const build = path.join(root, 'build');
await fs.mkdir(build, { recursive: true });

let profile;
const raw = path.join(build, 'pgo/raw');
if (pgo) {
  // Diretórios novos: o Cargo não rastreia FORGE_PGO_*, então um cache antigo ignoraria o modo PGO.
  const generate = path.join(native, 'target/forge-pgo-generate');
  await fs.rm(generate, { recursive: true, force: true });
  await fs.rm(raw, { recursive: true, force: true });
  await fs.mkdir(raw, { recursive: true });
  run('cargo', [...base, '--target-dir', generate], { env: forgeEnv(target, library.file, { FORGE_PGO_GEN: raw }) });
  await fs.rm(raw, { recursive: true, force: true });
  await fs.mkdir(raw, { recursive: true });
  const training = path.join(build, 'pgo/training');
  await writeTraining(training);
  for (let pass = 0; pass < 3; pass++) {
    // Em darwin-x64 cruzado a partir de arm64, o executável instrumentado roda sob Rosetta 2.
    const child = spawnSync(executable(generate), trainingArgs, {
      cwd: training, stdio: 'ignore', env: { ...process.env, CI: '1', FORGE_PGO_GEN_OUT: raw },
    });
    if (child.error) throw child.error;
    if (child.status !== 1) throw new Error(`Treinamento PGO terminou com status ${child.status}; esperado: 1.`);
  }
  const files = (await fs.readdir(raw)).filter(name => name.endsWith('.fprof')).sort();
  if (!files.length) throw new Error('Treinamento PGO não gerou perfis .fprof.');
  const hashes = await Promise.all(files.map(async name => sha256(await fs.readFile(path.join(raw, name)))));
  profile = { files: files.length, sha256: sha256(hashes.sort().join('\n')) };
}

const output = path.join(native, 'target/forge');
const timings = path.join(build, 'forge-timings.tsv');
const log = path.join(build, 'forge-build.log');
await fs.rm(output, { recursive: true, force: true });
await fs.rm(timings, { force: true });
const extra = { FORGE_TIMINGS_LOG: timings, ...(profile ? { FORGE_PGO_USE: raw, FORGE_TIME: '1' } : {}) };
// -Csave-temps preserva os objetos do executável: alguns linkers fundem a seção fria em .text.
const stderr = (await runLogged('cargo', [...base, '--target-dir', output], { env: forgeEnv(target, library.file, extra, profile ? ['-Csave-temps'] : []) }, log)).replaceAll('\r', '');
const binary = executable(output);
const scope = await verifyScope(target, timings);

// Seção fria do Forge: ELF `.text.unlikely*`, Mach-O `__text_cold`, COFF `.text$z`.
const coldBytes = bytes => {
  let total = 0;
  if (bytes.length > 64 && bytes.readUInt32BE(0) === 0x7f454c46 && bytes[4] === 2 && bytes[5] === 1) {
    const offset = Number(bytes.readBigUInt64LE(0x28));
    const size = bytes.readUInt16LE(0x3a);
    const count = bytes.readUInt16LE(0x3c);
    const names = offset + bytes.readUInt16LE(0x3e) * size;
    const strtab = Number(bytes.readBigUInt64LE(names + 0x18));
    for (let index = 0; index < count; index++) {
      const header = offset + index * size;
      const start = strtab + bytes.readUInt32LE(header);
      const name = bytes.toString('latin1', start, bytes.indexOf(0, start));
      if (name === '.text.unlikely' || name.startsWith('.text.unlikely.')) total += Number(bytes.readBigUInt64LE(header + 0x20));
    }
  } else if (bytes.length > 32 && bytes.readUInt32LE(0) === 0xfeedfacf) {
    let command = 32;
    for (let index = 0; index < bytes.readUInt32LE(16); index++) {
      if (bytes.readUInt32LE(command) === 0x19) {
        for (let section = 0; section < bytes.readUInt32LE(command + 64); section++) {
          const header = command + 72 + section * 80;
          if (bytes.toString('latin1', header, header + 16).replace(/\0+$/, '') === '__text_cold') total += Number(bytes.readBigUInt64LE(header + 40));
        }
      }
      command += bytes.readUInt32LE(command + 4);
    }
  } else if (bytes.length > 20 && [0x8664, 0xaa64].includes(bytes.readUInt16LE(0))) {
    const sections = 20 + bytes.readUInt16LE(16);
    for (let index = 0; index < bytes.readUInt16LE(2); index++) {
      const header = sections + index * 40;
      if (bytes.toString('latin1', header, header + 8).replace(/\0+$/, '') === '.text$z') total += bytes.readUInt32LE(header + 16);
    }
  }
  return total;
};

let pgoReport = null;
if (profile) {
  const matches = [...stderr.matchAll(/^\[forge\] pgo: matched (\d+)\/(\d+) fns \((\d+) hot, (\d+) cold, (\d+) mismatched\)$/gm)];
  const programs = [...stderr.matchAll(/^\[forge\] \S+: whole program of (\d+) crates .*$/gm)];
  const twcanon = (await fs.readFile(timings, 'utf8')).split('\n').find(line => line.startsWith('phase\ttwcanon\tbackend\t'));
  const whole = lto(target);
  if (!matches.length || (whole && !programs.length) || !twcanon) throw new Error(`Build PGO sem linhas de diagnóstico do Forge; veja ${log}.`);
  let match, matched, total, hot, cold;
  if (whole) {
    // Com LTO, o executável é o último crate compilado: a última linha de match vem do seu módulo inteiro.
    const last = matches.at(-1);
    if (last.index < programs.at(-1).index) throw new Error('A linha de match PGO não pertence ao módulo do executável.');
    [matched, total, hot, cold] = last.slice(1, 5).map(Number);
    match = last[0];
  } else {
    // Sem LTO, cada crate do alvo imprime a própria linha; o critério vale para a soma de todas.
    [matched, total, hot, cold] = [1, 2, 3, 4].map(group => matches.reduce((sum, line) => sum + Number(line[group]), 0));
    const mismatched = matches.reduce((sum, line) => sum + Number(line[5]), 0);
    match = `[forge] pgo: matched ${matched}/${total} fns (${hot} hot, ${cold} cold, ${mismatched} mismatched) em ${matches.length} módulos`;
  }
  if (!total || matched / total < 0.95 || hot <= 0 || cold <= 0) throw new Error(`PGO abaixo do critério (≥ 95%, hot > 0, cold > 0): ${match}`);
  let objects = [{ file: path.relative(root, binary), bytes: coldBytes(await fs.readFile(binary)) }].filter(entry => entry.bytes);
  if (!objects.length) {
    // O link do MSVC funde `.text$z` em `.text`: a seção fria só aparece nos objetos preservados.
    // Com LTO, basta o objeto do executável; sem LTO, cada crate tem o seu.
    const deps = path.join(output, target, 'release/deps');
    for (const name of (await fs.readdir(deps)).filter(name => (!whole || name.startsWith('twcanon-')) && name.endsWith('.o')).sort()) {
      const bytes = coldBytes(await fs.readFile(path.join(deps, name)));
      if (bytes) objects.push({ file: path.relative(root, path.join(deps, name)), bytes });
    }
  }
  const coldTotal = objects.reduce((sum, entry) => sum + entry.bytes, 0);
  if (!coldTotal) throw new Error('Seção fria vazia no executável PGO e nos seus objetos.');
  const section = { bytes: coldTotal, objects };
  pgoReport = { match, whole_program: whole ? programs.at(-1)[0] : null, match_rate: Number((matched / total).toFixed(4)), cold_section: section };
  console.log(`pgo-gate: ${match}; seção fria ${coldTotal} bytes em ${objects.length} arquivo(s)`);
  for (const entry of objects) console.log(`  ${entry.bytes}\t${entry.file}`);
}

await fs.writeFile(path.join(build, 'build.json'), JSON.stringify({
  binary: path.relative(root, binary), sha256: sha256(await fs.readFile(binary)),
  toolchain: capture('rustc', ['--version']), target,
  backend: {
    name: 'forge', version: forge.version, commit: forge.commit, host: hostTriple, toolchain: forge.toolchain,
    archive_sha256: library.archive, library_sha256: library.sha256,
  },
  scope, lto: lto(target),
  pgo: Boolean(profile), profile_sha256: profile?.sha256 ?? null, profile_files: profile?.files ?? null, pgo_gate: pgoReport,
  training: profile ? 'Synthetic utility/variant/collapse cases, three CLI passes, no persistent cache.' : null,
}, null, 2) + '\n');
console.log(binary);
