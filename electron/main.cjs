'use strict';

// Electron main process for the Windows build of Käfigknacker.
// The built web app is served from a private, secure app:// scheme. That keeps
// the camera API (getUserMedia) available and allows a strict Content-Security-Policy.

const { app, BrowserWindow, Menu, dialog, protocol, session, shell, net } = require('electron');
const { autoUpdater } = require('electron-updater');
const fs = require('node:fs');
const path = require('node:path');

const APP_ID = 'de.kaefigknacker.app';
const APP_SCHEME = 'app';
const APP_HOST = 'kaefigknacker';
const APP_URL = `${APP_SCHEME}://${APP_HOST}/index.html`;
const DIST_DIR = path.resolve(__dirname, '..', 'dist');
const ICON_PATH = path.join(DIST_DIR, 'icons', 'icon-512.png');
const RELEASES_URL = 'https://github.com/chaotiKKK/kaefigknacker/releases/latest';
const LATEST_RELEASE_API = 'https://api.github.com/repos/chaotiKKK/kaefigknacker/releases/latest';
const UPDATE_FIRST_CHECK_MS = 4000;

const MIME_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

const CONTENT_SECURITY_POLICY = [
  "default-src 'self'",
  "script-src 'self'",
  // The app uses inline style attributes (for example for step progress bars).
  "style-src 'self' 'unsafe-inline'",
  // Scans are drawn from data: URLs; the CSS background uses a data: SVG.
  "img-src 'self' data: blob:",
  // The bundled font CSS inlines a small fallback font as a data: URL.
  "font-src 'self' data:",
  "media-src 'self' blob:",
  "connect-src 'self'",
  "worker-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'none'",
  "frame-src 'none'",
  "frame-ancestors 'none'",
].join('; ');

protocol.registerSchemesAsPrivileged([
  {
    scheme: APP_SCHEME,
    privileges: {
      standard: true,
      secure: true,
      supportFetchAPI: true,
      stream: true,
    },
  },
]);

let mainWindow = null;

function isAppUrl(value) {
  if (typeof value !== 'string' || value === '') return false;
  try {
    const url = new URL(value);
    return url.protocol === `${APP_SCHEME}:` && url.hostname === APP_HOST;
  } catch {
    return false;
  }
}

// Serve files from dist/ only. Unknown paths, directories and path traversal
// attempts get a plain 404 instead of touching anything outside dist/.
function registerAppProtocol() {
  const distRoot = path.resolve(DIST_DIR);
  const distPrefix = distRoot + path.sep;

  protocol.handle(APP_SCHEME, async (request) => {
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return new Response('Method Not Allowed', { status: 405 });
    }

    let url;
    try {
      url = new URL(request.url);
    } catch {
      return new Response('Bad Request', { status: 400 });
    }
    if (url.hostname !== APP_HOST) {
      return new Response('Not Found', { status: 404 });
    }

    let pathname;
    try {
      pathname = decodeURIComponent(url.pathname);
    } catch {
      return new Response('Bad Request', { status: 400 });
    }
    if (pathname === '/' || pathname === '') pathname = '/index.html';

    const filePath = path.resolve(distRoot, `.${pathname}`);
    if (!filePath.startsWith(distPrefix)) {
      return new Response('Not Found', { status: 404 });
    }

    try {
      const data = await fs.promises.readFile(filePath);
      const type = MIME_TYPES[path.extname(filePath).toLowerCase()] ?? 'application/octet-stream';
      return new Response(request.method === 'HEAD' ? null : data, {
        status: 200,
        headers: {
          'Content-Type': type,
          'Content-Security-Policy': CONTENT_SECURITY_POLICY,
          'X-Content-Type-Options': 'nosniff',
          'Referrer-Policy': 'no-referrer',
          'Cache-Control': 'no-store',
        },
      });
    } catch (error) {
      const code = error && typeof error === 'object' ? error.code : undefined;
      if (code === 'ENOENT' || code === 'EISDIR' || code === 'ENOTDIR') {
        return new Response('Not Found', { status: 404 });
      }
      return new Response('Internal Server Error', { status: 500 });
    }
  });
}

// Only the app's own pages may use the camera, and only video (no microphone).
// Every other permission request is denied.
function lockDownPermissions(ses) {
  ses.setPermissionRequestHandler((webContents, permission, callback, details) => {
    if (permission === 'media') {
      const origin = details?.securityOrigin || details?.requestingUrl || webContents.getURL();
      const types = Array.isArray(details?.mediaTypes) ? details.mediaTypes : [];
      callback(isAppUrl(origin) && types.includes('video') && !types.includes('audio'));
      return;
    }
    callback(false);
  });

  ses.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
    if (permission !== 'media') return false;
    if (details?.mediaType === 'audio') return false;
    const origin =
      details?.securityOrigin || requestingOrigin || details?.requestingUrl || webContents?.getURL() || '';
    return isAppUrl(origin);
  });
}

function openExternal(url) {
  try {
    const target = new URL(url);
    if (target.protocol === 'https:' || target.protocol === 'http:') {
      void shell.openExternal(target.toString());
    }
  } catch {
    /* ignore malformed URLs */
  }
}

function showAboutDialog() {
  const win = BrowserWindow.getFocusedWindow() || mainWindow;
  const options = {
    type: 'info',
    title: 'Über Käfigknacker',
    message: `Käfigknacker ${app.getVersion()}`,
    detail:
      'Lösungsbegleiter für das Logikrätsel Igel im Käfig.\n\n' +
      'Läuft vollständig offline. Kamerabilder und Fortschritt bleiben auf diesem Gerät.',
    buttons: ['OK'],
    noLink: true,
  };
  if (win) {
    void dialog.showMessageBox(win, options);
  } else {
    void dialog.showMessageBox(options);
  }
}

// ---------------------------------------------------------------------------
// Automatic updates
// ---------------------------------------------------------------------------

// The portable EXE has no installation to replace, so it only offers a manual
// check that points to the release page. The installed version updates itself
// through electron-updater and the GitHub Releases feed (app-update.yml).
const isPortable = Boolean(process.env.PORTABLE_EXECUTABLE_DIR);

let updateCheckInProgress = false;
let manualUpdateCheck = false;
let readyUpdate = null;
let updatePromptOpen = false;
let restartRequested = false;
let portableUpdateCheckInProgress = false;

function showMessage(options) {
  const win = mainWindow && !mainWindow.isDestroyed() ? mainWindow : BrowserWindow.getFocusedWindow();
  return win ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options);
}

function compareVersions(a, b) {
  const pa = String(a).replace(/^v/u, '').split('.').map((part) => parseInt(part, 10) || 0);
  const pb = String(b).replace(/^v/u, '').split('.').map((part) => parseInt(part, 10) || 0);
  for (let i = 0; i < Math.max(pa.length, pb.length, 3); i += 1) {
    const diff = (pa[i] || 0) - (pb[i] || 0);
    if (diff !== 0) return diff;
  }
  return 0;
}

async function askToRestart(info) {
  if (updatePromptOpen) return;
  updatePromptOpen = true;
  try {
    const { response } = await showMessage({
      type: 'info',
      title: 'Update bereit',
      message: `Käfigknacker ${info.version} ist bereit.`,
      detail:
        'Beim nächsten Beenden wird das Update installiert. Du kannst die App jetzt neu starten, um es sofort zu nutzen.',
      buttons: ['Jetzt neu starten', 'Später'],
      defaultId: 0,
      cancelId: 1,
      noLink: true,
    });
    if (response === 0) {
      restartRequested = true;
      autoUpdater.quitAndInstall(true, true);
    }
  } finally {
    updatePromptOpen = false;
  }
}

function reportUpdateError(error) {
  console.error(
    '[kaefigknacker] Update-Prüfung fehlgeschlagen:',
    error instanceof Error ? error.message : String(error),
  );
  const wasManual = manualUpdateCheck;
  const restartFailed = restartRequested;
  manualUpdateCheck = false;
  restartRequested = false;
  updateCheckInProgress = false;
  if (restartFailed) {
    void showMessage({
      type: 'warning',
      title: 'Update nicht installiert',
      message: 'Das Update konnte nicht installiert werden.',
      detail: 'Bitte beende Käfigknacker und starte die App erneut. Beim nächsten Start wird das Update erneut geladen.',
      buttons: ['OK'],
      noLink: true,
    });
    return;
  }
  if (!wasManual) return;
  void showMessage({
    type: 'warning',
    title: 'Update-Prüfung fehlgeschlagen',
    message: 'Käfigknacker konnte nicht nach Updates suchen.',
    detail: 'Prüfe deine Internetverbindung und versuche es später noch einmal. Die App funktioniert auch offline.',
    buttons: ['OK'],
    noLink: true,
  });
}

async function checkPortableUpdate() {
  if (portableUpdateCheckInProgress) return;
  portableUpdateCheckInProgress = true;
  try {
    const response = await net.fetch(LATEST_RELEASE_API, {
      headers: {
        Accept: 'application/vnd.github+json',
        'User-Agent': `Kaefigknacker/${app.getVersion()}`,
      },
    });
    if (!response.ok) throw new Error(`GitHub antwortet mit Status ${response.status}`);
    const release = await response.json();
    const latest = String(release?.tag_name || '').replace(/^v/u, '');
    if (latest !== '' && compareVersions(latest, app.getVersion()) > 0) {
      const { response: choice } = await showMessage({
        type: 'info',
        title: 'Neue Version verfügbar',
        message: `Käfigknacker ${latest} ist verfügbar.`,
        detail: `Du nutzt die portable Version ${app.getVersion()}. Sie aktualisiert sich nicht selbst. Auf der Release-Seite kannst du die neue Version herunterladen.`,
        buttons: ['Release-Seite öffnen', 'Später'],
        defaultId: 0,
        cancelId: 1,
        noLink: true,
      });
      if (choice === 0) {
        openExternal(typeof release?.html_url === 'string' ? release.html_url : RELEASES_URL);
      }
    } else {
      await showMessage({
        type: 'info',
        title: 'Keine Updates',
        message: `Käfigknacker ${app.getVersion()} ist aktuell.`,
        detail: 'Du nutzt bereits die neueste Version.',
        buttons: ['OK'],
        noLink: true,
      });
    }
  } catch (error) {
    console.error(
      '[kaefigknacker] Update-Prüfung fehlgeschlagen:',
      error instanceof Error ? error.message : String(error),
    );
    await showMessage({
      type: 'warning',
      title: 'Update-Prüfung fehlgeschlagen',
      message: 'Käfigknacker konnte nicht nach Updates suchen.',
      detail: 'Prüfe deine Internetverbindung und versuche es später noch einmal. Die App funktioniert auch offline.',
      buttons: ['OK'],
      noLink: true,
    });
  } finally {
    portableUpdateCheckInProgress = false;
  }
}

async function checkForUpdates(manual) {
  if (!app.isPackaged) {
    if (manual) {
      await showMessage({
        type: 'info',
        title: 'Entwicklungsversion',
        message: 'Updates sind nur in der installierten App aktiv.',
        detail: `Die Update-Prüfung nutzt die veröffentlichten Versionen auf GitHub: ${RELEASES_URL}`,
        buttons: ['OK'],
        noLink: true,
      });
    }
    return;
  }

  if (isPortable) {
    await checkPortableUpdate();
    return;
  }

  if (readyUpdate) {
    if (manual) await askToRestart(readyUpdate);
    return;
  }

  if (updateCheckInProgress) {
    if (manual) {
      await showMessage({
        type: 'info',
        title: 'Update-Prüfung',
        message: 'Käfigknacker prüft bereits auf Updates.',
        detail: 'Bitte warte einen Moment.',
        buttons: ['OK'],
        noLink: true,
      });
    }
    return;
  }

  updateCheckInProgress = true;
  manualUpdateCheck = Boolean(manual);
  try {
    await autoUpdater.checkForUpdates();
  } catch (error) {
    reportUpdateError(error);
  }
}

function setupInstalledUpdater() {
  if (!app.isPackaged || isPortable) return;

  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on('error', (error) => reportUpdateError(error));

  autoUpdater.on('update-not-available', () => {
    const wasManual = manualUpdateCheck;
    manualUpdateCheck = false;
    updateCheckInProgress = false;
    if (!wasManual) return;
    void showMessage({
      type: 'info',
      title: 'Keine Updates',
      message: `Käfigknacker ${app.getVersion()} ist aktuell.`,
      detail: 'Du nutzt bereits die neueste Version.',
      buttons: ['OK'],
      noLink: true,
    });
  });

  autoUpdater.on('update-available', (info) => {
    console.log(`[kaefigknacker] Update ${info.version} wird geladen …`);
  });

  autoUpdater.on('update-downloaded', (info) => {
    manualUpdateCheck = false;
    updateCheckInProgress = false;
    readyUpdate = info;
    void askToRestart(info);
  });

  const timer = setTimeout(() => {
    void checkForUpdates(false);
  }, UPDATE_FIRST_CHECK_MS);
  timer.unref?.();
}

function buildAppMenu() {
  const template = [
    {
      label: 'Datei',
      submenu: [{ label: 'Beenden', role: 'quit' }],
    },
    {
      label: 'Ansicht',
      submenu: [
        {
          label: 'Neu laden',
          accelerator: 'CmdOrCtrl+R',
          click: (_item, win) => {
            const target = win || BrowserWindow.getFocusedWindow();
            if (target) target.webContents.reload();
          },
        },
        { type: 'separator' },
        { label: 'Vollbild', accelerator: 'F11', role: 'togglefullscreen' },
      ],
    },
    {
      label: 'Hilfe',
      submenu: [
        { label: 'Nach Updates suchen…', click: () => void checkForUpdates(true) },
        { type: 'separator' },
        { label: 'Über Käfigknacker', click: () => showAboutDialog() },
      ],
    },
  ];
  return Menu.buildFromTemplate(template);
}

function createMainWindow() {
  const win = new BrowserWindow({
    width: 1360,
    height: 900,
    minWidth: 980,
    minHeight: 640,
    show: false,
    backgroundColor: '#0b0e0f',
    title: 'Käfigknacker',
    autoHideMenuBar: true,
    icon: fs.existsSync(ICON_PATH) ? ICON_PATH : undefined,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      spellcheck: false,
      devTools: !app.isPackaged,
    },
  });
  mainWindow = win;

  win.once('ready-to-show', () => win.show());
  win.on('closed', () => {
    if (mainWindow === win) mainWindow = null;
  });

  win.webContents.on('will-navigate', (event, url) => {
    if (!isAppUrl(url)) {
      event.preventDefault();
      openExternal(url);
    }
  });
  win.webContents.on('will-attach-webview', (event) => event.preventDefault());
  win.webContents.setWindowOpenHandler(({ url }) => {
    openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedUrl) => {
    // -3 is ERR_ABORTED, which happens on normal redirects/reloads.
    if (errorCode === -3) return;
    console.error(`[kaefigknacker] Laden fehlgeschlagen (${errorCode}): ${errorDescription} – ${validatedUrl}`);
    dialog.showErrorBox(
      'Käfigknacker konnte nicht starten',
      `Die App-Dateien konnten nicht geladen werden (${errorDescription}). Bitte installiere die App neu.`,
    );
    app.quit();
  });

  void win.loadURL(APP_URL);
  return win;
}

const hasSingleInstanceLock = app.requestSingleInstanceLock();

if (!hasSingleInstanceLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.show();
    mainWindow.focus();
  });

  app.whenReady().then(() => {
    app.setAppUserModelId(APP_ID);
    registerAppProtocol();
    lockDownPermissions(session.defaultSession);
    Menu.setApplicationMenu(buildAppMenu());
    createMainWindow();
    setupInstalledUpdater();

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
    });
  });

  app.on('window-all-closed', () => {
    app.quit();
  });
}
