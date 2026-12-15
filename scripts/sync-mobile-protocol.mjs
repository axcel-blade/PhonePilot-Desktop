// Copies the protocol schemas and fixtures into the PhonePilot-Mobile repository.
// Run with --check to only report whether they are the same.
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const mobile = join(root, '..', 'PhonePilot-Mobile');
const check = process.argv.includes('--check');
if (!existsSync(mobile)) {
  console.log(`PhonePilot-Mobile was not found next to this repository; nothing to do.`);
  process.exit(check ? 0 : 1);
}

// Line endings are ignored, because Git may change them on checkout.
const read = (file) => readFileSync(file, 'utf8').replaceAll('\r\n', '\n');
const folders = {
  schemas: 'packages/protocol/src/schemas',
  fixtures: 'packages/protocol/fixtures',
};
const files = {};
for (const [target, source] of Object.entries(folders)) {
  for (const name of readdirSync(join(root, source)).sort()) {
    files[`${target}/${name}`] = read(join(root, source, name));
  }
}
files['SHA256SUMS'] = Object.entries(files)
  .map(([name, text]) => `${createHash('sha256').update(text).digest('hex')}  ${name}\n`)
  .join('');

let different = 0;
for (const [name, text] of Object.entries(files)) {
  const target = join(mobile, 'protocol', name);
  if (existsSync(target) && read(target) === text) continue;
  different++;
  if (!check) {
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, text);
  }
}
if (check && different > 0) {
  console.error(`${different} protocol files differ in PhonePilot-Mobile. Run "pnpm sync:mobile".`);
  process.exit(1);
}
console.log(check ? 'The protocol copies match.' : `Updated ${different} protocol files.`);
