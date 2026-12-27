// Build the web app and package the Windows desktop app (installer + portable EXE).
// Usage: npm run win
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const version = pkg.version;
const builderOut = path.join(root, 'release-win');
const releaseDir = path.join(root, 'release');

function quote(arg) {
  return /[\s"]/u.test(arg) ? `"${arg.replace(/"/g, '\\"')}"` : arg;
}

function run(cmd, args, cwd = root) {
  // One quoted command line: works for .bat/.cmd shims on Windows and avoids
  // Node's DEP0190 warning about shell: true combined with an args array.
  const line = [cmd, ...args].map(quote).join(' ');
  const res = spawnSync(line, {
    cwd,
    stdio: 'inherit',
    shell: true,
    env: process.env,
  });
  if (res.status !== 0) {
    console.error(`\nFehlgeschlagen: ${cmd} ${args.join(' ')} (Exit ${res.status})`);
    process.exit(res.status ?? 1);
  }
}

if (process.platform !== 'win32') {
  console.error('Der Windows-Build läuft nur unter Windows.');
  process.exit(1);
}

if (!/^\d+\.\d+\.\d+$/u.test(String(version))) {
  console.error(`Ungültige Version in package.json: ${version}`);
  process.exit(1);
}

for (const file of ['electron/main.cjs', 'electron/build/icon.ico', 'android/app/build.gradle']) {
  if (!fs.existsSync(path.join(root, file))) {
    console.error(`Datei fehlt: ${file}`);
    process.exit(1);
  }
}

// Windows and Android releases share one version number.
const gradle = fs.readFileSync(path.join(root, 'android', 'app', 'build.gradle'), 'utf8');
const androidVersion = gradle.match(/versionName\s+["']([^"']+)["']/)?.[1];
if (!androidVersion) {
  console.error('versionName nicht in android/app/build.gradle gefunden');
  process.exit(1);
}
if (androidVersion !== version) {
  console.error(`Versionen weichen ab: package.json ${version}, android/app/build.gradle ${androidVersion}`);
  process.exit(1);
}

const artifacts = [
  { name: `Kaefigknacker-${version}-setup.exe`, label: 'Installer' },
  { name: `Kaefigknacker-${version}-portable.exe`, label: 'Portable' },
];

// 1. Web-App bauen.
run('npm', ['run', 'build']);

// 2. Installer und portable EXE mit Electron bauen.
fs.rmSync(builderOut, { recursive: true, force: true });
run('npx', ['electron-builder', '--win', '--x64', '--publish', 'never']);

// 3. Ergebnisse nach release/ kopieren und Prüfsummen ausgeben.
fs.mkdirSync(releaseDir, { recursive: true });
for (const artifact of artifacts) {
  const source = path.join(builderOut, artifact.name);
  if (!fs.existsSync(source)) {
    console.error(`electron-builder hat ${artifact.name} nicht erzeugt.`);
    process.exit(1);
  }
  const target = path.join(releaseDir, artifact.name);
  fs.copyFileSync(source, target);
  const buf = fs.readFileSync(target);
  const sha = createHash('sha256').update(buf).digest('hex');
  console.log(`\n${artifact.label} bereit: release/${artifact.name} (${(buf.length / (1024 * 1024)).toFixed(2)} MB)`);
  console.log(`SHA-256: ${sha}`);
}
