// Build the web app, sync it into the Android project, build the signed
// release APK and copy it to release/Kaefigknacker-<version>.apk.
// Usage: npm run apk
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const androidDir = path.join(root, 'android');
const isWin = process.platform === 'win32';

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

function readVersion() {
  const gradle = fs.readFileSync(path.join(androidDir, 'app', 'build.gradle'), 'utf8');
  const m = gradle.match(/versionName\s+["']([^"']+)["']/);
  if (!m) throw new Error('versionName nicht in android/app/build.gradle gefunden');
  return m[1];
}

// 1. Fail early when the signing files are missing (no silent unsigned build).
for (const file of ['keystore.properties', 'keystore/kaefigknacker-release.jks']) {
  if (!fs.existsSync(path.join(androidDir, file))) {
    console.error(`Signatur-Datei fehlt: android/${file}`);
    console.error('Ohne Schlüssel kann keine installierbare Release-APK gebaut werden.');
    process.exit(1);
  }
}

const version = readVersion();
const sourceApk = path.join(androidDir, 'app', 'build', 'outputs', 'apk', 'release', 'app-release.apk');
const outDir = path.join(root, 'release');
const targetApk = path.join(outDir, `Kaefigknacker-${version}.apk`);

// 2. Web-App bauen und ins Android-Projekt kopieren.
run('npm', ['run', 'build']);
run('npx', ['cap', 'sync', 'android']);

// 3. Signierte Release-APK bauen.
const gradlew = isWin ? path.join(androidDir, 'gradlew.bat') : './gradlew';
run(gradlew, ['assembleRelease', '--console=plain'], androidDir);

if (!fs.existsSync(sourceApk)) {
  console.error('Gradle hat keine APK erzeugt: ' + sourceApk);
  process.exit(1);
}

// 4. Ergebnis nach release/ kopieren und Prüfsumme ausgeben.
fs.mkdirSync(outDir, { recursive: true });
fs.copyFileSync(sourceApk, targetApk);
const buf = fs.readFileSync(targetApk);
const sha = createHash('sha256').update(buf).digest('hex');
const sizeMb = (buf.length / (1024 * 1024)).toFixed(2);
console.log(`\nAPK bereit: release/Kaefigknacker-${version}.apk (${sizeMb} MB)`);
console.log(`SHA-256: ${sha}`);
