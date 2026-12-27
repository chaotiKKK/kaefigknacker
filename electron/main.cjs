'use strict';

// Electron main process for the Windows build of Käfigknacker.
// The built web app is served from a private, secure app:// scheme. That keeps
// the camera API (getUserMedia) available and allows a strict Content-Security-Policy.

const { app, BrowserWindow, Menu, dialog, protocol, session, shell } = require('electron');
const fs = require('node:fs');
const path = require('node:path');

const APP_ID = 'de.kaefigknacker.app';
const APP_SCHEME = 'app';
const APP_HOST = 'kaefigknacker';
const APP_URL = `${APP_SCHEME}://${APP_HOST}/index.html`;
const DIST_DIR = path.resolve(__dirname, '..', 'dist');
const ICON_PATH = path.join(DIST_DIR, 'icons', 'icon-512.png');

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
      submenu: [{ label: 'Über Käfigknacker', click: () => showAboutDialog() }],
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

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createMainWindow();
    });
  });

  app.on('window-all-closed', () => {
    app.quit();
  });
}
