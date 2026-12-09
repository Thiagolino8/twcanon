# twcanon

CLI nativa para canonicalizar classes do Tailwind CSS 4.3.4 em projetos JS/TS e React. Converte grafias equivalentes, combina utilitários compatíveis e ordena classes de acordo com o tema CSS do projeto.

```tsx
cn("flex-grow w-4 h-4");
// após twcanon:
cn("size-4 grow");
```

O motor e o parser de código são Rust. JavaScript participa da instalação via npm; a execução da CLI usa diretamente o binário, sem Node, N-API ou subprocesso JavaScript. O código próprio proíbe `unsafe`.

## Instalação

```sh
npm install --save-dev twcanon
# ou
pnpm add -D twcanon
# ou
bun add -d twcanon
```

Permita dependências opcionais e o script de instalação. Se o gerenciador bloquear scripts, execute:

```sh
node node_modules/twcanon/install.mjs
```

Node 22 ou superior é necessário para instalar. O pacote escolhe o binário da plataforma e verifica versão, arquitetura e SHA-256 antes de ativá-lo. Essa verificação detecta corrupção; depende da integridade dos próprios pacotes npm.

## Uso

Execute na raiz do projeto:

```sh
twcanon --check                 # verifica src/, sem escrever
twcanon                         # corrige src/
twcanon --check src/components   # limita aos caminhos informados
twcanon --css src/theme.css      # CSS de entrada alternativo
twcanon --no-cache --check       # ignora cache persistente
```

O CSS padrão é `src/index.css`. Os caminhos são arquivos ou diretórios dentro de `src/`; globs devem ser expandidos pelo shell. Alvos inexistentes não produzem alterações. `--serial` é aceito por compatibilidade. Use `--` antes de um caminho que comece com `-`.

```json
{
  "scripts": {
    "lint:classes": "twcanon --check",
    "fix:classes": "twcanon"
  }
}
```

| Saída | Significado |
| --- | --- |
| `0` | Nenhuma diferença, ou correções concluídas |
| `1` | `--check` encontrou classes a corrigir |
| `2` | Erro de configuração, sintaxe ou I/O |

## Contrato

- Examina `.js`, `.jsx`, `.ts` e `.tsx` em `src/`. Ignora `.d.ts`, `.gen.ts`, links simbólicos encontrados durante a varredura e os arquivos gerados `src/lib/tailwind-merge.ts`, `src/lib/tailwind-merge-data.ts` e `src/types/icon.ts`.
- Extrai strings e templates sem interpolação de `class`/`className` em JSX e dos argumentos literais de chamadas diretas a `cn`, `twMerge` e `mergeClassName`. Expressões dinâmicas, chaves de objetos e chamadas por propriedade ficam intactas.
- Carrega imports CSS locais e de pacotes, `@theme`, prefixos, `@utility`, `@custom-variant` e `@apply`. O projeto deve instalar o Tailwind e os pacotes CSS que seu stylesheet importar. `@config` e `@plugin` que executariam JavaScript produzem erro explícito.
- Usa `rem = 16`, combinação de utilitários e conversão de propriedades lógicas para físicas, conforme o fluxo para o qual foi desenvolvido. Avalie essa conversão se o projeto depender de escrita RTL ou vertical.
- Mantém cache em `.cache/twcanon.json`, invalidado pelo executável, conteúdo do CSS e resolução dos imports. `CI` ou `--no-cache` desativam leitura e escrita desse cache. É seguro remover o diretório; valores acumulados não têm poda automática.
- Planeja as alterações e valida sintaxe e acesso de escrita antes de gravar. Cada arquivo é substituído por rename atômico. O lote inteiro não é atômico: uma falha de I/O informa quais arquivos já foram alterados.
- Recusa correção em arquivos somente leitura e em caminhos com symlink abaixo do diretório atual. A substituição não preserva identidade de hardlinks, proprietário ou atributos estendidos. Existe uma janela entre a checagem e o rename; evite editar os mesmos arquivos simultaneamente.
- Recusa texto não UTF-8 e surrogate UTF-16 isolado com indicação de arquivo e linha. Não substitui dados inválidos silenciosamente.

## Compatibilidade

O comportamento de referência é Tailwind CSS **4.3.4** e, para expressões regulares, Node **24.21.0 / V8 13.6.233.17-node.53**, com `--regexp-interpret-all` e a representação de strings fixada nas fixtures. Isso não implica suporte automático a outras versões do Tailwind.

A suíte diferencial preserva os resultados da referência. Casos amostrados não provam equivalência geral. O contrato do motor de regex e seus limites estão em [docs/compatibility.md](docs/compatibility.md).

Há pacotes para Linux x64/arm64 (glibc e musl), macOS x64/arm64 e Windows x64. Os binários x64 exigem CPU x86-64-v2 (SSE4.2 e POPCNT). As releases só são publicadas após build e teste de instalação de todos os alvos. Os binários Linux usam mimalloc para reduzir o custo de alocação na canonicalização; em execuções pequenas ou com cache quente, o allocator pode usar mais memória. Linux glibc requer 2.39 ou superior nos artefatos gerados pelo CI; os binários musl são treinados e testados também em Alpine. A versão mínima de macOS usada para compilação é 13.0.

Windows ARM64 saiu da distribuição na 0.1.4: o Forge só compila `aarch64-pc-windows-msvc` em modo experimental e sem unwind. `twcanon-windows-arm64` deixou de constar em `optionalDependencies`; versões anteriores continuam no npm. Com o alvo, saiu também o contorno de `build.mjs` que trocava `link.exe` por `rust-lld` no PGO LLVM de Windows ARM64.

## Compilação com Forge

Desde a 0.1.4, todo binário distribuído é compilado pelo backend [Forge](https://github.com/0xtlt/forge) **v0.1.10** (commit `6694d0ed6e7ad830e4a8ea6d6ddc3b33aedb2134`), carregado no rustc 1.99.1 via `-Zcodegen-backend` a partir de `backend/1.99.1/` do arquivo oficial. Os scripts baixam o arquivo do host e conferem o SHA-256 fixado em `scripts/forge.mjs`; `FORGE_BACKEND=<caminho>` usa um backend local.

- **Escopo**: todo crate Rust das dependências normais do executável para o alvo, segundo `cargo tree -e normal,no-proc-macro --target <alvo>`, mais o próprio `twcanon`. O build confere no `FORGE_TIMINGS_LOG` a fase `backend` de cada um e a fase `link` do executável, em diretório de target novo, e falha se faltar algum.
- **Fora do Forge**: std/core/alloc vêm pré-compilados na sysroot do Rust; build scripts e proc-macros, com o que só eles usam, são código do host e seguem no LLVM; o C do mimalloc (Linux) é compilado pelo compilador C da plataforma. `build/build.json` registra a lista verificada e os crates só do host.
- **PGO nativo**: `FORGE_PGO_GEN=<dir>` instrumenta o build de treino; o treino grava `.fprof`; o build final usa `FORGE_PGO_USE=<dir>`, nunca os dois juntos. O build falha se a linha `[forge] pgo: matched X/Y fns (H hot, C cold, M mismatched)` do módulo inteiro do executável (no Windows x64, a soma das linhas de todos os crates) tiver X/Y < 95%, H = 0 ou C = 0, ou se a seção fria (`.text.unlikely*`, `__text_cold` ou `.text$z`) estiver vazia no binário e nos seus objetos.
- **aarch64**: o Forge v0.1.10 não implementa o intrínseco `llvm.aarch64.fjcvtzs`, usado por `oxc_ecmascript` 0.157.0 em `ToInt32`. O crate está vendorizado em `native/vendor/oxc_ecmascript/` com um patch que usa em todos os alvos o algoritmo genérico do próprio crate, o mesmo já usado em x86-64. Origem, hash e patch são conferidos por `scripts/vendor.mjs`.
- **Windows x64**: suporte experimental do Forge, ativado por `FORGE_EXPERIMENTAL_WINDOWS=1`. Duas concessões por defeitos do Forge v0.1.10 no MSVC, só nesse alvo: o release roda sem LTO (`CARGO_PROFILE_RELEASE_LTO=off`), porque com LTO o link falha (`LNK2019` em `__imp_` de estáticos de outros crates); e os testes Rust rodam com `panic=abort` (`-Zpanic-abort-tests`, um processo por teste), porque o Forge recusa o código de limpeza do unwind MSVC. O executável publicado já usa `panic = "abort"` em todos os alvos. Sem LTO, o gate de PGO soma as linhas de match de todos os crates do alvo e procura a seção fria nos objetos de cada um.
- **macOS x64**: o Forge não publica backend para host Intel. O CI compila em cruzado no macOS arm64, treina o PGO e roda os testes sob Rosetta 2, e testa a instalação em um runner Intel.
- **x86-64-v2**: código x86-64 do Forge exige SSE4.2 e POPCNT.

## Desenvolvimento

Requisitos: Rust **1.99.1**, Node **22+**, Python **3** e ferramentas de link da plataforma. O host precisa ter backend Forge publicado: Linux x64/arm64 (glibc), macOS arm64 ou Windows x64. O toolchain está fixado em `native/rust-toolchain.toml`. Não há dependências JS de desenvolvimento para instalar.

```sh
node scripts/fixtures.mjs        # confere hashes e extrai fixtures comprimidas
node scripts/check.mjs           # fmt, Clippy, instalador, testes Rust e CLI com Forge
node scripts/forge.mjs test      # só os testes Rust, com Forge e o perfil release
node scripts/build.mjs           # release com Forge, sem PGO
node scripts/build.mjs --pgo     # release com Forge e PGO nativo
node scripts/bench.mjs a=<bin> b=<bin>  # mediana do workload de treino por binário
node scripts/pack.mjs            # dois tarballs locais em artifacts/
node scripts/test-package.mjs artifacts
```

O PGO gera perfis novos para o checkout e o alvo e treina sem cache. `build/build.json` registra hash do binário, versão, commit e hashes do backend, hash do perfil e a linha de match. Os builds de release do CI usam PGO; não há promessa de ganho fixo de desempenho para qualquer projeto.

O binário fica em `native/target/forge/<alvo>/release/`. Para testá-lo na suíte CLI, informe `TWCANON_BINARY` com o caminho absoluto do executável; `check.mjs` faz isso a partir de `build/build.json`. A biblioteca tem nome interno `tailwind_canonical_native`; sua distribuição por Cargo está desativada. A interface publicada é a CLI.

## Publicação

O fluxo está em [docs/releasing.md](docs/releasing.md). O CI monta sete pacotes nativos e o pacote principal, testa instalação em cada plataforma e publica os nativos antes do principal. Publicação usa Trusted Publishing do npm, sem token armazenado no repositório.

Código sob MIT. Os componentes derivados de Tailwind, V8, Unicode e as dependências Rust conservam seus avisos em `licenses/` e `native/vendor/`.
