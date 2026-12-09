import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const native = fileURLToPath(new URL('../native/', import.meta.url));

// Projeto sintético do treino PGO e do benchmark: utilitários, variantes e colapsos comuns.
export const writeTraining = async directory => {
  await fs.mkdir(path.join(directory, 'src'), { recursive: true });
  const css = await fs.readFile(path.join(native, 'fixtures/default-theme.css'), 'utf8');
  await fs.writeFile(path.join(directory, 'src/index.css'), `${css}\n@tailwind utilities;\n`);
  const values = new Set(['flex-grow', 'flex-shrink-0', 'mt-2 mb-2', 'w-4 h-4', 'text-sm leading-6', 'bg-[#fff]', 'p-[16px]', 'hover:mt-2 hover:mb-2']);
  for (const prefix of ['', 'hover:', 'focus:', 'md:', 'dark:']) {
    for (const utility of ['p', 'px', 'm', 'mt', 'w', 'h', 'gap', 'rounded']) {
      for (const size of ['0', '1', '2', '4', '8', '[16px]', '[1rem]']) values.add(`${prefix}${utility}-${size}`);
    }
    for (const color of ['red-500', 'blue-600', 'white', 'black', '[#fff]', '[var(--brand)]']) {
      values.add(`${prefix}bg-${color} text-${color}/50 border-${color}`);
    }
  }
  await fs.writeFile(path.join(directory, 'src/training.tsx'), [...values].map(value => `cn(${JSON.stringify(value)});`).join('\n'));
};

// Uma passada do treino: `--check` sem cache encontra diferenças e termina com status 1.
export const trainingArgs = ['--check', '--no-cache'];
