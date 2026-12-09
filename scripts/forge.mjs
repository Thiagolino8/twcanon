import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const native = path.join(root, 'native');
const toolchain = (await fs.readFile(path.join(native, 'rust-toolchain.toml'), 'utf8')).match(/^channel = "(.+)"$/m)[1];

// Arquivos oficiais da release v0.1.10; os hashes vêm do manifest.json e do SHA256SUMS.txt publicados.
export const forge = {
  version: 'v0.1.10',
  commit: '6694d0ed6e7ad830e4a8ea6d6ddc3b33aedb2134',
  toolchain,
  archives: {
    'aarch64-apple-darwin': '774fa31a2d416062dbde959a3955ac2f0f8f0c26a86d2223d6ab2049286ba825',
    'aarch64-unknown-linux-gnu': '4a73ff791cccd591cb50ab8eb2d0b92fd28044d4b4fd47aba71c6658e140a4b4',
    'x86_64-pc-windows-msvc': 'aefe120cc727f285b3da885840199aafe3754218ae8b72f526f7e038d5001e2a',
    'x86_64-unknown-linux-gnu': 'f60adb6b3b7697d621ac3382e4b6426c4827ce35602b68d8bfb3b8d735cdbf9d',
  },
};

export const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

export const capture = (command, argv, options = {}) => {
  const child = spawnSync(command, argv, { cwd: native, encoding: 'utf8', maxBuffer: 256 * 1024 * 1024, ...options });
  if (child.error) throw child.error;
  if (child.status !== 0) throw new Error(child.stderr);
  return child.stdout.trim();
};

export const run = (command, argv, options = {}) => {
  const child = spawnSync(command, argv, { cwd: native, stdio: 'inherit', ...options });
  if (child.error) throw child.error;
  if (child.status !== 0) throw new Error(`${command} terminou com status ${child.status}.`);
};

export const host = () => capture('rustc', ['-vV']).match(/^host: (.+)$/m)[1];

// Baixa o arquivo do host, confere o SHA-256 e extrai só o backend do toolchain fixado.
// FORGE_BACKEND substitui o download por um backend local; o hash dele vai para build.json.
export const backend = async (hostTriple = host()) => {
  if (process.env.FORGE_BACKEND) {
    const file = path.resolve(process.env.FORGE_BACKEND);
    return { file, archive: null, sha256: sha256(await fs.readFile(file)) };
  }
  const expected = forge.archives[hostTriple];
  if (!expected) throw new Error(`Forge ${forge.version} não publica backend para o host ${hostTriple}.`);
  const library = hostTriple.includes('-windows-') ? 'rustc_codegen_forge.dll'
    : hostTriple.includes('-apple-') ? 'librustc_codegen_forge.dylib' : 'librustc_codegen_forge.so';
  const directory = path.join(root, 'build/forge', `${forge.version}-${hostTriple}`);
  const archive = `forge-${forge.version}-${hostTriple}.tar.gz`;
  const archivePath = path.join(directory, archive);
  await fs.mkdir(directory, { recursive: true });
  if (!existsSync(archivePath)) {
    const response = await fetch(`https://github.com/0xtlt/forge/releases/download/${forge.version}/${archive}`);
    if (!response.ok) throw new Error(`Download do Forge falhou: ${response.status} ${response.url}`);
    await fs.writeFile(`${archivePath}.tmp`, Buffer.from(await response.arrayBuffer()));
    await fs.rename(`${archivePath}.tmp`, archivePath);
  }
  if (sha256(await fs.readFile(archivePath)) !== expected) {
    await fs.rm(archivePath, { force: true });
    throw new Error(`SHA-256 inesperado em ${archive}.`);
  }
  const member = `backend/${toolchain}/${library}`;
  const file = path.join(directory, member);
  // Caminhos relativos evitam que o GNU tar do Windows leia `C:` como host remoto.
  run('tar', ['-xzf', archive, `./${member}`], { cwd: directory });
  return { file, archive: expected, sha256: sha256(await fs.readFile(file)) };
};

// Forge v0.1.10 no MSVC: com LTO, o link falha por `__imp_` de estáticos de outros crates (LNK2019).
// Nesse alvo o perfil release roda sem LTO; os demais mantêm `lto = "fat"`.
export const lto = target => !target.includes('-windows-');

// Ambiente do Cargo com todo o código Rust do alvo compilado pelo Forge. Com --target explícito,
// build scripts e proc-macros são código do host e seguem no LLVM.
export const forgeEnv = (target, library, extra = {}, flags = []) => {
  const environment = { ...process.env };
  for (const name of Object.keys(environment)) {
    if (name.startsWith('FORGE_') || name === 'RUSTFLAGS' || name === 'CARGO_ENCODED_RUSTFLAGS' || name === 'CARGO_PROFILE_RELEASE_LTO') delete environment[name];
  }
  if (target.includes('-windows-')) environment.FORGE_EXPERIMENTAL_WINDOWS = '1';
  if (!lto(target)) environment.CARGO_PROFILE_RELEASE_LTO = 'off';
  return {
    ...environment,
    RUSTC_BOOTSTRAP: '1',
    CARGO_ENCODED_RUSTFLAGS: [`-Zcodegen-backend=${library}`, ...flags].join('\u001f'),
    ...extra,
  };
};

// Executa e grava o stderr completo em `log`; o terminal recebe só o que não é diagnóstico do Forge.
export const runLogged = (command, argv, options, log) => new Promise((resolve, reject) => {
  const child = spawn(command, argv, { cwd: native, ...options, stdio: ['ignore', 'inherit', 'pipe'] });
  const chunks = [];
  let pending = '';
  child.stderr.on('data', chunk => {
    chunks.push(chunk);
    const lines = (pending + chunk.toString('utf8')).split('\n');
    pending = lines.pop();
    for (const line of lines) {
      if (!line.startsWith('[forge] ') || /\] (pgo:|.*whole program)/.test(line)) process.stderr.write(`${line}\n`);
    }
  });
  child.on('error', reject);
  child.on('close', async status => {
    if (pending) process.stderr.write(`${pending}\n`);
    const text = Buffer.concat(chunks).toString('utf8');
    await fs.writeFile(log, text);
    if (status === 0) resolve(text);
    else reject(new Error(`${command} terminou com status ${status}; log em ${log}.`));
  });
});

// Critério de escopo: cada crate Rust das dependências normais do alvo (resolver real do Cargo,
// sem proc-macros e o que só elas usam) precisa registrar a fase `backend` no FORGE_TIMINGS_LOG;
// o executável, também `link`.
export const verifyScope = async (target, timingsLog) => {
  const libraries = edges => new Set(capture('cargo', ['tree', '--locked', '-e', edges, '--target', target, '--prefix', 'none', '--format', '{lib}'])
    .split('\n').map(line => line.replace(/ \(\*\)$/, '').trim()).filter(Boolean));
  const expected = libraries('normal,no-proc-macro');
  const hostOnly = [...libraries('normal')].filter(name => !expected.has(name)).sort();
  expected.add('twcanon');
  const phases = new Set((await fs.readFile(timingsLog, 'utf8')).split('\n')
    .map(line => line.split('\t')).filter(fields => fields[0] === 'phase').map(fields => `${fields[1]}\t${fields[2]}`));
  const missing = [...expected].filter(name => !phases.has(`${name}\tbackend`));
  if (!phases.has('twcanon\tlink')) missing.push('twcanon (link)');
  if (missing.length) throw new Error(`Crates sem fase do Forge: ${missing.join(', ')}.`);
  return { crates: [...expected].sort(), host_only: hostOnly };
};

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const [command, ...args] = process.argv.slice(2);
  const targetIndex = args.indexOf('--target');
  const target = targetIndex < 0 ? host() : args[targetIndex + 1];
  if (command === 'backend' && !args.length) {
    console.log((await backend()).file);
  } else if (command === 'test' && (args.length === 0 || (args.length === 2 && targetIndex === 0 && target))) {
    // Testes com as flags do release; diretório novo para que todo crate passe pelo backend.
    const { file } = await backend();
    const directory = path.join(native, 'target/forge-test');
    const timings = path.join(root, 'build/forge-test-timings.tsv');
    await fs.rm(directory, { recursive: true, force: true });
    await fs.mkdir(path.dirname(timings), { recursive: true });
    await fs.rm(timings, { force: true });
    // No MSVC, o Forge v0.1.10 recusa o código de limpeza do unwind no harness de testes. Lá os
    // testes rodam com `panic=abort`, o mesmo do executável publicado: cada teste em processo próprio.
    const abort = target.includes('-windows-');
    const testEnv = abort ? { __CARGO_TEST_CHANNEL_OVERRIDE_DO_NOT_USE_THIS: 'nightly' } : {};
    run('cargo', ['test', ...(abort ? ['-Zpanic-abort-tests'] : []), '--release', '--locked', '--target', target, '--target-dir', directory], {
      env: forgeEnv(target, file, { FORGE_TIMINGS_LOG: timings, ...testEnv }, abort ? ['-Cpanic=abort'] : []),
    });
    const metadata = JSON.parse(capture('cargo', ['metadata', '--locked', '--no-deps', '--format-version=1']));
    const units = metadata.packages[0].targets.filter(entry => entry.kind.some(kind => ['lib', 'bin', 'test'].includes(kind)))
      .map(entry => entry.name.replaceAll('-', '_'));
    const phases = (await fs.readFile(timings, 'utf8')).split('\n');
    const missing = units.filter(name => !phases.some(line => line.startsWith(`phase\t${name}\tbackend\t`)));
    if (missing.length) throw new Error(`Unidades de teste sem fase do Forge: ${missing.join(', ')}.`);
    console.log(`Testes Rust compilados com Forge ${forge.version} para ${target}: ${units.length} unidades do projeto.`);
  } else {
    throw new Error('Uso: node scripts/forge.mjs backend | test [--target <triple>]');
  }
}
