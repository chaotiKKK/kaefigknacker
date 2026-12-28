// Build the web app and package the Windows desktop app (installer + portable EXE).
// Usage: npm run win
//
// The installed version updates itself through electron-updater. The build also
// produces latest.yml and the .blockmap file; both must be uploaded to the same
// GitHub Release as the installer.
//
// Code signing is optional but strongly recommended. Windows shows an "unknown
// publisher" warning for unsigned builds. Any of these setups signs the build:
//   WIN_CSC_LINK / CSC_LINK + WIN_CSC_KEY_PASSWORD / CSC_KEY_PASSWORD
//       PFX/P12 file (path, URL or base64) with its password
//   KAEFIGKNACKER_WIN_CERT_SHA1=<thumbprint>
//       certificate with private key in the Windows certificate store (for
//       example a cloud-signing or hardware-token certificate)
//   KAEFIGKNACKER_WIN_CERT_SUBJECT=<subject>
//       certificate in the Windows certificate store, selected by subject
//   KAEFIGKNACKER_AZURE_ACCOUNT, KAEFIGKNACKER_AZURE_PROFILE,
//   KAEFIGKNACKER_AZURE_ENDPOINT, KAEFIGKNACKER_AZURE_PUBLISHER
//       Azure Artifact Signing (formerly Trusted Signing); also needs
//       AZURE_TENANT_ID, AZURE_CLIENT_ID and AZURE_CLIENT_SECRET
//
// When signing is configured, the build fails unless installer, portable EXE
// and app EXE carry a valid, trusted Authenticode signature.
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

function readAuthenticodeSignatures(paths) {
  const script = path.join(root, 'scripts', 'check_win_signature.ps1');
  const res = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', script, ...paths], {
    encoding: 'utf8',
  });
  if (res.status !== 0) {
    console.error('Signaturprüfung fehlgeschlagen: ' + String(res.stderr || res.stdout || `Exit ${res.status}`).trim());
    process.exit(res.status ?? 1);
  }
  try {
    const parsed = JSON.parse(res.stdout.trim());
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    console.error('Signaturprüfung lieferte kein gültiges Ergebnis: ' + res.stdout);
    process.exit(1);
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

const env = (name) => (process.env[name] || '').trim();
const azure = {
  account: env('KAEFIGKNACKER_AZURE_ACCOUNT'),
  profile: env('KAEFIGKNACKER_AZURE_PROFILE'),
  endpoint: env('KAEFIGKNACKER_AZURE_ENDPOINT'),
  publisher: env('KAEFIGKNACKER_AZURE_PUBLISHER'),
};
const azureRequested = Object.values(azure).some(Boolean);
if (azureRequested && !Object.values(azure).every(Boolean)) {
  console.error(
    'Azure-Signatur unvollständig: KAEFIGKNACKER_AZURE_ACCOUNT, KAEFIGKNACKER_AZURE_PROFILE, ' +
      'KAEFIGKNACKER_AZURE_ENDPOINT und KAEFIGKNACKER_AZURE_PUBLISHER müssen alle gesetzt sein.',
  );
  process.exit(1);
}

const certSha1 = env('KAEFIGKNACKER_WIN_CERT_SHA1');
const certSubject = env('KAEFIGKNACKER_WIN_CERT_SUBJECT');
const hasPfx = Boolean(env('WIN_CSC_LINK') || env('CSC_LINK'));
const signingConfigured = azureRequested || hasPfx || Boolean(certSha1 || certSubject);

const builderArgs = ['electron-builder', '--win', '--x64', '--publish', 'never'];
if (azureRequested) {
  builderArgs.push(
    `-c.win.azureSignOptions.codeSigningAccountName=${azure.account}`,
    `-c.win.azureSignOptions.certificateProfileName=${azure.profile}`,
    `-c.win.azureSignOptions.endpoint=${azure.endpoint}`,
    `-c.win.azureSignOptions.publisherName=${azure.publisher}`,
  );
} else if (certSha1) {
  builderArgs.push(`-c.win.signtoolOptions.certificateSha1=${certSha1}`);
} else if (certSubject) {
  builderArgs.push(`-c.win.signtoolOptions.certificateSubjectName=${certSubject}`);
}

const artifacts = [
  { name: `Kaefigknacker-${version}-setup.exe`, label: 'Installer' },
  { name: `Kaefigknacker-${version}-setup.exe.blockmap`, label: 'Update-Blockmap' },
  { name: 'latest.yml', label: 'Update-Info' },
  { name: `Kaefigknacker-${version}-portable.exe`, label: 'Portable' },
];

// 1. Web-App bauen.
run('npm', ['run', 'build']);

// 2. Installer und portable EXE mit Electron bauen.
if (!signingConfigured) {
  console.log(
    '\nHinweis: Keine Code-Signatur konfiguriert. Windows zeigt für diesen Build die Warnung „Unbekannter Herausgeber“.',
  );
}
fs.rmSync(builderOut, { recursive: true, force: true });
run('npx', builderArgs);

// 3. Signatur prüfen, bevor etwas nach release/ kopiert wird.
const signedFiles = [
  path.join(builderOut, `Kaefigknacker-${version}-setup.exe`),
  path.join(builderOut, `Kaefigknacker-${version}-portable.exe`),
  path.join(builderOut, 'win-unpacked', 'Kaefigknacker.exe'),
];
const signatures = readAuthenticodeSignatures(signedFiles);
console.log('');
for (const sig of signatures) {
  console.log(`Signatur ${path.basename(sig.path)}: ${sig.status}${sig.subject ? ` – ${sig.subject}` : ''}`);
}
if (signingConfigured) {
  const invalid = signatures.filter((sig) => sig.status !== 'Valid' || !sig.subject);
  if (invalid.length > 0) {
    console.error('\nSignatur konfiguriert, aber nicht gültig oder nicht vertrauenswürdig. Es wurde nichts nach release/ kopiert.');
    process.exit(1);
  }
  console.log('Alle Windows-Dateien sind gültig und vertrauenswürdig signiert.');
} else if (signatures.some((sig) => sig.status !== 'NotSigned')) {
  console.error('\nUnerwarteter Signaturstatus, obwohl keine Signatur konfiguriert ist.');
  process.exit(1);
}

// 4. Ergebnisse nach release/ kopieren und Prüfsummen ausgeben.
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
