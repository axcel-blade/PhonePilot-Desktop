// Makes the Windows installer in release/. See "Make the installer" in docs/BUILDING.md.
// Use --folder to stop after making the program folder, without the installer.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { Data, NtExecutable, NtExecutableResource, Resource } from 'resedit';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const desktop = join(root, 'apps', 'desktop');
const release = join(root, 'release');
const output = join(release, 'PhonePilot');
const app = join(output, 'resources', 'app');
const readJson = (file) => JSON.parse(readFileSync(file, 'utf8'));
const { version } = readJson(join(root, 'package.json'));
const run = (file, args) => execFileSync(file, args, { cwd: root, stdio: 'inherit' });

const scrcpy = join(root, 'tools', 'scrcpy');
for (const name of ['scrcpy.exe', 'scrcpy-server', 'adb.exe']) {
  if (!existsSync(join(scrcpy, name))) {
    fail(`tools/scrcpy/${name} is missing. Unpack the Windows 64-bit version of scrcpy there.`);
  }
}

console.log('Building...');
run(process.execPath, [join(root, 'node_modules', 'typescript', 'bin', 'tsc'), '-b']);
execFileSync(process.execPath, [join(desktop, 'node_modules', 'vite', 'bin', 'vite.js'), 'build'], {
  cwd: desktop,
  stdio: 'inherit',
});
rmSync(output, { recursive: true, force: true });
mkdirSync(output, { recursive: true });
run('dotnet', [
  ...['publish', 'helpers/bluetooth-win', '-c', 'Release', '-r', 'win-x64', '--self-contained'],
  ...['-o', join(output, 'resources', 'bluetooth'), '--nologo'],
]);

console.log('Copying the program...');
const electron = join(desktop, 'node_modules', 'electron', 'dist');
cpSync(electron, output, {
  recursive: true,
  filter: (file) =>
    !file.endsWith('default_app.asar') &&
    (!file.startsWith(join(electron, 'locales') + '\\') || file.endsWith('en-US.pak')),
});
renameSync(join(output, 'LICENSE'), join(output, 'LICENSE.electron.txt'));
cpSync(join(root, 'LICENSE'), join(output, 'LICENSE.txt'));
brand(join(output, 'electron.exe'), join(output, 'PhonePilot.exe'));

const isCode = (file) => !['.ts', '.cts', '.mts', '.map', '.tsbuildinfo'].includes(extname(file));
const copyCode = (from, to) =>
  cpSync(from, to, { recursive: true, dereference: true, filter: isCode });
copyCode(join(desktop, 'dist'), join(app, 'dist'));
rmSync(join(app, 'dist', 'renderer-types'), { recursive: true, force: true });
copyCode(join(desktop, 'assets'), join(app, 'assets'));
writeFileSync(
  join(app, 'package.json'),
  JSON.stringify({
    name: 'phonepilot',
    productName: 'PhonePilot',
    version,
    type: 'module',
    main: 'dist/main/main.js',
  }),
);
cpSync(scrcpy, join(output, 'resources', 'scrcpy'), { recursive: true });
// The only libraries that are built into the pages instead of copied with their licence.
for (const name of ['react', 'react-dom']) {
  cpSync(
    join(desktop, 'node_modules', name, 'LICENSE'),
    join(output, 'resources', 'licenses', `${name}.txt`),
  );
}
copyDependencies();

if (process.argv.includes('--folder')) {
  console.log(`Made ${output}`);
  process.exit(0);
}
console.log('Making the installer...');
run(findInnoSetup(), ['/Qp', `/DVersion=${version}`, join(root, 'scripts', 'installer.iss')]);
const installer = join(release, `PhonePilot-Setup-${version}.exe`);
const hash = createHash('sha256').update(readFileSync(installer)).digest('hex');
console.log(`Made ${installer}\nSHA-256: ${hash}`);

/** Copies what the program needs at run time, in the flat layout that Node.js looks through. */
function copyDependencies() {
  const modules = join(app, 'node_modules');
  const placed = new Map(); // name -> version at the top level
  const visit = (name, fromFolder, ownerTarget) => {
    const source = findPackage(name, fromFolder);
    const info = readJson(join(source, 'package.json'));
    let target = join(modules, name);
    if (placed.has(name)) {
      if (placed.get(name) === info.version) return;
      target = join(ownerTarget, 'node_modules', name); // another version, only for its owner
      if (existsSync(target)) return;
    } else {
      placed.set(name, info.version);
    }
    if (name.startsWith('@phonepilot/')) {
      copyCode(join(source, 'dist'), join(target, 'dist'));
      const { type, main, exports } = info;
      writeFileSync(
        join(target, 'package.json'),
        JSON.stringify({ name, version, type, main, exports }),
      );
    } else {
      cpSync(source, target, {
        recursive: true,
        filter: (file) => isCode(file) && !file.slice(source.length).includes('node_modules'),
      });
    }
    for (const dependency of Object.keys(info.dependencies ?? {})) {
      visit(dependency, source, target);
    }
  };
  for (const name of Object.keys(readJson(join(desktop, 'package.json')).dependencies)) {
    visit(name, desktop, app);
  }
  // Not used by the desktop app itself: AI clients start it from here.
  visit('@phonepilot/mcp-server', desktop, app);
}

function findPackage(name, from) {
  if (name.startsWith('@phonepilot/')) return join(root, 'packages', name.split('/')[1]);
  for (let folder = realpathSync(from); ; folder = dirname(folder)) {
    const candidate = join(folder, 'node_modules', name);
    if (existsSync(join(candidate, 'package.json'))) return realpathSync(candidate);
    if (folder === dirname(folder)) fail(`${name} was not found. Run "pnpm install".`);
  }
}

/** Gives the program its own name and icon, which Windows shows in Task Manager and the firewall. */
function brand(from, to) {
  const exe = NtExecutable.from(readFileSync(from), { ignoreCert: true });
  const resources = NtExecutableResource.from(exe);
  const icon = Data.IconFile.from(readFileSync(join(desktop, 'assets', 'icon.ico')));
  const [group] = Resource.IconGroupEntry.fromEntries(resources.entries);
  Resource.IconGroupEntry.replaceIconsForResource(
    resources.entries,
    group.id,
    group.lang,
    icon.icons.map((item) => item.data),
  );
  const [info] = Resource.VersionInfo.fromEntries(resources.entries);
  const language = info.getAllLanguagesForStringValues()[0];
  info.setFileVersion(`${version}.0`);
  info.setProductVersion(`${version}.0`);
  info.setStringValues(language, {
    ProductName: 'PhonePilot',
    FileDescription: 'PhonePilot',
    CompanyName: 'Axcel Blade',
    InternalName: 'PhonePilot',
    OriginalFilename: 'PhonePilot.exe',
    LegalCopyright: '© 2026 Axcel Blade. MIT License.',
  });
  info.outputToResourceEntries(resources.entries);
  resources.outputResource(exe);
  writeFileSync(to, Buffer.from(exe.generate()));
  rmSync(from);
}

function findInnoSetup() {
  const found = [
    process.env['ISCC'],
    ...[
      process.env['LOCALAPPDATA'] && join(process.env['LOCALAPPDATA'], 'Programs'),
      process.env['ProgramFiles(x86)'],
    ].map((folder) => folder && join(folder, 'Inno Setup 6', 'ISCC.exe')),
  ].find((file) => file && existsSync(file));
  return found ?? fail('Inno Setup 6 was not found. Get it from jrsoftware.org, or set ISCC.');
}

function fail(message) {
  console.error(message);
  process.exit(1);
}
