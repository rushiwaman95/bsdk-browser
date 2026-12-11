'use strict';

const {
  app,
  BrowserWindow,
  WebContentsView,
  ipcMain,
  session,
  Menu,
  nativeTheme
} = require('electron');

const path = require('node:path');
const fs = require('node:fs');
const net = require('node:net');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');

const brand = require('../brand.json');

app.name = brand.name;

// Keep profile and Tor state under LocalAppData.
if (process.env.LOCALAPPDATA) {
  app.setPath(
    'userData',
    path.join(process.env.LOCALAPPDATA, brand.slug)
  );
}

// Chromium privacy and networking settings.
app.commandLine.appendSwitch(
  'force-webrtc-ip-handling-policy',
  'disable_non_proxied_udp'
);

app.commandLine.appendSwitch('disable-quic');

app.commandLine.appendSwitch(
  'disable-features',
  'WebRtcHideLocalIpsWithMdns,AsyncDns,DnsOverHttps'
);

app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('no-pings');

const SOCKS_PORT = 9050;
const CONTROL_PORT = 9051;

let chromeHeight = 142;

let win;
let pageView;
let browserSession;
let torProcess;

let torReady = false;
let closing = false;
let lastNewnym = 0;

let restartTimer = null;
let restartAttempts = 0;

const MAX_RESTART_DELAY = 60000;

// ---------- Theme ----------

let themeSetting = 'system';

const settingsFile = () =>
  path.join(app.getPath('userData'), 'settings.json');

function loadSettings() {
  try {
    const settings = JSON.parse(
      fs.readFileSync(settingsFile(), 'utf8')
    );

    const theme = settings.theme;

    if (['system', 'light', 'dark'].includes(theme)) {
      themeSetting = theme;
    }
  } catch {
    // First run: use default settings.
  }
}

function saveSettings() {
  try {
    fs.mkdirSync(app.getPath('userData'), {
      recursive: true
    });

    fs.writeFileSync(
      settingsFile(),
      JSON.stringify({ theme: themeSetting }, null, 2)
    );
  } catch (error) {
    console.error('Could not save settings:', error.message);
  }
}

const isDark = () =>
  themeSetting === 'system'
    ? nativeTheme.shouldUseDarkColors
    : themeSetting === 'dark';

const overlayFor = (dark) => ({
  color: dark ? '#202124' : '#dee1e6',
  symbolColor: dark ? '#e8eaed' : '#3c4043',
  height: 40
});

function applyTheme() {
  if (!win || win.isDestroyed()) return;

  const dark = isDark();

  try {
    win.setBackgroundColor(
      dark ? '#202124' : '#dee1e6'
    );
  } catch {}

  try {
    win.setTitleBarOverlay(overlayFor(dark));
  } catch {}

  try {
    pageView?.setBackgroundColor(
      dark ? '#202124' : '#ffffff'
    );
  } catch {}

  if (!win.webContents.isDestroyed()) {
    win.webContents.send('theme', {
      setting: themeSetting,
      dark
    });
  }
}

// ---------- Tor Runtime ----------

function torRoot() {
  return app.isPackaged
    ? path.join(process.resourcesPath, 'tor')
    : path.join(__dirname, '..', 'resources', 'tor');
}

function findFile(root, filename) {
  if (!fs.existsSync(root)) return null;

  const stack = [root];

  while (stack.length) {
    const dir = stack.pop();

    let entries;

    try {
      entries = fs.readdirSync(dir, {
        withFileTypes: true
      });
    } catch {
      continue;
    }

    for (const entry of entries) {
      const filePath = path.join(dir, entry.name);

      if (
        entry.isFile() &&
        entry.name.toLowerCase() === filename.toLowerCase()
      ) {
        return filePath;
      }

      if (
        entry.isDirectory() &&
        !entry.name.startsWith('.')
      ) {
        stack.push(filePath);
      }
    }
  }

  return null;
}

function sendStatus(state, detail = '') {
  if (
    win &&
    !win.isDestroyed() &&
    !win.webContents.isDestroyed()
  ) {
    win.webContents.send('tor-status', {
      state,
      detail
    });
  }
}

function waitForPort(port, timeoutMs = 1500) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({
      host: '127.0.0.1',
      port
    });

    const timer = setTimeout(() => {
      socket.destroy();
      reject(new Error('Tor control port timeout'));
    }, timeoutMs);

    socket.once('connect', () => {
      clearTimeout(timer);
      socket.destroy();
      resolve();
    });

    socket.once('error', (error) => {
      clearTimeout(timer);
      reject(error);
    });
  });
}

// ---------- Tor SAFECOOKIE Authentication ----------

async function controlCommand(command) {
  await waitForPort(CONTROL_PORT);

  return new Promise((resolve, reject) => {
    const socket = net.createConnection({
      host: '127.0.0.1',
      port: CONTROL_PORT
    });

    socket.setEncoding('utf8');

    let buffer = '';
    let stage = 0;
    let cookie;

    const clientNonce = crypto.randomBytes(32);

    const timeout = setTimeout(() => {
      socket.destroy();
      reject(new Error('Tor control command timed out'));
    }, 5000);

    const finish = (error, value) => {
      clearTimeout(timeout);
      socket.destroy();

      if (error) {
        reject(error);
      } else {
        resolve(value);
      }
    };

    socket.on('data', (chunk) => {
      buffer += chunk;

      const lines = buffer.split('\r\n');
      buffer = lines.pop();

      for (const line of lines) {
        if (stage === 0 && line.startsWith('250-AUTH')) {
          const methods =
            line.match(/METHODS=([^ ]+)/)?.[1] || '';

          const cookiePath =
            line.match(/COOKIEFILE="?([^" ]+)/)?.[1];

          if (!methods.split(',').includes('SAFECOOKIE') || !cookiePath) {
            return finish(
              new Error('Tor SAFECOOKIE authentication unavailable')
            );
          }

          try {
            cookie = fs.readFileSync(cookiePath);
          } catch {
            return finish(
              new Error('Cannot read Tor control cookie')
            );
          }

          if (cookie.length !== 32) {
            return finish(
              new Error('Invalid Tor control cookie')
            );
          }

          stage = 1;

          socket.write(
            `AUTHCHALLENGE SAFECOOKIE ${clientNonce.toString('hex')}\r\n`
          );

        } else if (
          stage === 1 &&
          line.startsWith('250 AUTHCHALLENGE')
        ) {
          const serverHash =
            line.match(/SERVERHASH=([0-9A-Fa-f]+)/)?.[1];

          const serverNonce =
            line.match(/SERVERNONCE=([0-9A-Fa-f]+)/)?.[1];

          if (!serverHash || !serverNonce) {
            return finish(
              new Error('Invalid Tor SAFECOOKIE challenge')
            );
          }

          const nonce = Buffer.concat([
            clientNonce,
            Buffer.from(serverNonce, 'hex')
          ]);

          const expected = crypto
            .createHmac('sha256', cookie)
            .update(
              'Tor safe cookie authentication server-to-controller hash'
            )
            .update(nonce)
            .digest();

          const received = Buffer.from(serverHash, 'hex');

          if (
            received.length !== expected.length ||
            !crypto.timingSafeEqual(expected, received)
          ) {
            return finish(
              new Error('Tor SAFECOOKIE server verification failed')
            );
          }

          const clientHash = crypto
            .createHmac('sha256', cookie)
            .update(
              'Tor safe cookie authentication controller-to-server hash'
            )
            .update(nonce)
            .digest('hex');

          stage = 2;

          socket.write(`AUTHENTICATE ${clientHash}\r\n`);

        } else if (stage === 2 && line.startsWith('250 OK')) {
          stage = 3;
          socket.write(`${command}\r\n`);

        } else if (stage === 3 && line.startsWith('250')) {
          finish(null, line);
          return;

        } else if (/^(5\d\d|515)/.test(line)) {
          finish(
            new Error(`Tor control error: ${line}`)
          );
          return;
        }
      }
    });

    socket.on('error', (error) => finish(error));

    socket.on('connect', () => {
      socket.write('PROTOCOLINFO 1\r\n');
    });
  });
}

// ---------- Tor Automatic Restart ----------

function scheduleTorRestart() {
  if (closing || restartTimer) return;

  const torExe = findFile(torRoot(), 'tor.exe');

  if (!torExe) {
    sendStatus(
      'disconnected',
      'Tor executable is missing. Automatic restart unavailable.'
    );
    return;
  }

  restartAttempts++;

  const delay = Math.min(
    5000 * Math.pow(2, restartAttempts - 1),
    MAX_RESTART_DELAY
  );

  sendStatus(
    'disconnected',
    `Tor stopped. Restarting in ${Math.round(delay / 1000)} seconds...`
  );

  console.error(
    `Tor restart attempt ${restartAttempts} in ${delay}ms`
  );

  restartTimer = setTimeout(async () => {
    restartTimer = null;

    if (closing || torReady) return;

    sendStatus(
      'starting',
      'Restarting embedded Tor...'
    );

    try {
      await startTor();

      restartAttempts = 0;

      sendStatus(
        'connected',
        'Tor reconnected successfully.'
      );

    } catch (error) {
      console.error(
        'Tor restart failed:',
        error.message
      );

      sendStatus(
        'disconnected',
        `Tor restart failed: ${error.message}`
      );

      scheduleTorRestart();
    }
  }, delay);

  restartTimer.unref?.();
}

// ---------- Start Tor ----------

async function startTor() {
  if (closing) {
    throw new Error('Application is shutting down.');
  }

  const root = torRoot();
  const torExe = findFile(root, 'tor.exe');

  if (!torExe) {
    throw new Error(
      'Bundled Tor runtime is missing. This build is incomplete.'
    );
  }

  const dataDir = path.join(
    app.getPath('userData'),
    'TorData'
  );

  fs.mkdirSync(dataDir, {
    recursive: true
  });

  const torDir = path.dirname(torExe);

  const geoip = findFile(root, 'geoip');
  const geoip6 = findFile(root, 'geoip6');

  const torrc = path.join(dataDir, 'torrc');

  const config = [
    `DataDirectory "${dataDir.replace(/\\/g, '/')}"`,
    `SocksPort 127.0.0.1:${SOCKS_PORT} IsolateSOCKSAuth`,
    `ControlPort 127.0.0.1:${CONTROL_PORT}`,
    'CookieAuthentication 1',
    'SafeSocks 1',
    'TestSocks 1',
    'ClientOnly 1',
    'AvoidDiskWrites 1',
    'ClientUseIPv6 0',
    'Log notice stdout',

    geoip
      ? `GeoIPFile "${geoip.replace(/\\/g, '/')}"` : '',

    geoip6
      ? `GeoIPv6File "${geoip6.replace(/\\/g, '/')}"` : ''

  ].filter(Boolean).join('\r\n');

  fs.writeFileSync(torrc, config, {
    mode: 0o600
  });

  sendStatus(
    'starting',
    'Starting embedded Tor...'
  );

  torReady = false;

  return new Promise((resolve, reject) => {
    let settled = false;
    let logBuffer = '';

    const tor = spawn(
      torExe,
      ['-f', torrc],
      {
        cwd: torDir,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe']
      }
    );

    torProcess = tor;

    const lastBootstrap = () => {
      return (
        logBuffer.match(/Bootstrapped [^\r\n]*/g) || []
      ).pop() || 'no progress';
    };

    const timer = setTimeout(() => {
      if (settled) return;

      settled = true;
      torReady = false;

      const message =
        `Tor bootstrap timed out after 180 seconds (${lastBootstrap()})`;

      sendStatus('disconnected', message);

      reject(new Error(message));

      // Kill the failed Tor process.
      if (!tor.killed) {
        tor.kill();
      }
    }, 180000);

    const onData = (data) => {
      const output = data.toString();

      logBuffer = (
        logBuffer + output
      ).slice(-12000);

      if (
        !settled &&
        /Bootstrapped 100%/.test(logBuffer)
      ) {
        settled = true;

        clearTimeout(timer);

        torReady = true;
        restartAttempts = 0;

        sendStatus(
          'connected',
          'Tor connected successfully.'
        );

        resolve();

      } else if (!settled) {
        sendStatus(
          'starting',
          `Starting embedded Tor... ${lastBootstrap()}`
        );
      }
    };

    tor.stdout.on('data', onData);
    tor.stderr.on('data', onData);

    tor.once('error', (error) => {
      torReady = false;

      if (!settled) {
        settled = true;
        clearTimeout(timer);
        reject(error);
      }

      sendStatus(
        'disconnected',
        `Tor process error: ${error.message}`
      );

      if (!closing) {
        scheduleTorRestart();
      }
    });

    tor.once('exit', (code) => {
      torReady = false;

      if (torProcess === tor) {
        torProcess = null;
      }

      clearTimeout(timer);

      if (closing) return;

      const lastError =
        logBuffer
          .split(/\r?\n/)
          .filter((line) => /\[(err|warn)\]/.test(line))
          .pop() || '';

      const message =
        `Tor stopped (exit ${code}) ${lastError}`.trim();

      console.error(message);

      // Prevent new requests after Tor stops.
      browserSession
        ?.closeAllConnections()
        .catch(() => {});

      sendStatus('disconnected', message);

      if (!settled) {
        settled = true;
        reject(new Error(message));
      }

      scheduleTorRestart();
    });
  });
}

// ---------- Browser ----------

function normalizeAddress(input) {
  const value = String(input || '').trim();

  if (!value) {
    throw new Error('Enter a website address.');
  }

  const candidate =
    /^[a-zA-Z][a-zA-Z\d+.-]*:\/\//.test(value)
      ? value
      : (
          value.includes('.') || value === 'localhost'
            ? `https://${value}`
            : `https://duckduckgo.com/?q=${encodeURIComponent(value)}`
        );

  const url = new URL(candidate);

  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error(
      'Only HTTP and HTTPS websites are allowed.'
    );
  }

  return url.toString();
}

function layoutPage() {
  if (
    !win ||
    win.isDestroyed() ||
    !pageView
  ) {
    return;
  }

  const [width, height] = win.getContentSize();

  pageView.setBounds({
    x: 0,
    y: chromeHeight,
    width,
    height: Math.max(0, height - chromeHeight)
  });
}

async function navigate(raw) {
  if (!torReady) {
    throw new Error(
      'Tor is not connected. Browsing is blocked.'
    );
  }

  if (!pageView || pageView.webContents.isDestroyed()) {
    throw new Error('Browser page is unavailable.');
  }

  const url = normalizeAddress(raw);

  try {
    await pageView.webContents.loadURL(url);
  } catch (error) {
    if (
      error?.code !== 'ERR_ABORTED' &&
      error?.errno !== -3
    ) {
      throw error;
    }
  }

  return {
    url: pageView.webContents.getURL() || url,
    title: pageView.webContents.getTitle()
  };
}

// ---------- Create Browser Window ----------

function createWindow() {
  const dark = isDark();

  win = new BrowserWindow({
    width: 1280,
    height: 850,
    minWidth: 760,
    minHeight: 560,

    autoHideMenuBar: true,

    titleBarStyle: 'hidden',
    titleBarOverlay: overlayFor(dark),

    backgroundColor: dark
      ? '#202124'
      : '#dee1e6',

    title: brand.name,

    icon: path.join(
      __dirname,
      'assets',
      'icon.png'
    ),

    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),

      additionalArguments: [
        dark ? '--theme-dark' : '--theme-light'
      ],

      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true
    }
  });

  win.removeMenu();

  win.loadFile(
    path.join(__dirname, 'index.html')
  );

  pageView = new WebContentsView({
    webPreferences: {
      session: browserSession,

      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,

      javascript: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false
    }
  });

  pageView.setBackgroundColor(
    dark ? '#202124' : '#ffffff'
  );

  win.contentView.addChildView(pageView);

  layoutPage();

  win.on('resize', layoutPage);
  win.on('maximize', layoutPage);
  win.on('unmaximize', layoutPage);

  win.maximize();

  pageView.webContents.setWindowOpenHandler(() => ({
    action: 'deny'
  }));

  pageView.webContents.on(
    'will-navigate',
    (event, url) => {
      if (!/^https?:\/\//i.test(url)) {
        event.preventDefault();
      }
    }
  );

  pageView.webContents.on(
    'will-attach-webview',
    (event) => event.preventDefault()
  );

  const sendPageState = () => {
    if (
      !win ||
      win.isDestroyed() ||
      !pageView ||
      pageView.webContents.isDestroyed()
    ) {
      return;
    }

    win.webContents.send('page-state', {
      url: pageView.webContents.getURL(),

      title: pageView.webContents.getTitle(),

      canGoBack:
        pageView.webContents.canGoBack(),

      canGoForward:
        pageView.webContents.canGoForward()
    });
  };

  pageView.webContents.on(
    'did-navigate',
    sendPageState
  );

  pageView.webContents.on(
    'did-navigate-in-page',
    sendPageState
  );

  pageView.webContents.on(
    'page-title-updated',
    sendPageState
  );

  pageView.webContents.on(
    'did-fail-load',
    (_event, code, description, url, isMainFrame) => {
      if (isMainFrame && code !== -3) {
        win?.webContents.send(
          'navigation-error',
          {
            code,
            description,
            url
          }
        );
      }
    }
  );
}

// ---------- IPC Handlers ----------

ipcMain.handle('get-brand', () => brand.name);

ipcMain.handle('get-theme', () => ({
  setting: themeSetting,
  dark: isDark()
}));

ipcMain.handle('set-theme', (_event, setting) => {
  if (!['system', 'light', 'dark'].includes(setting)) {
    throw new Error('Invalid theme setting.');
  }

  themeSetting = setting;

  saveSettings();
  applyTheme();

  return {
    setting: themeSetting,
    dark: isDark()
  };
});

ipcMain.handle('get-state', () => ({
  torReady
}));

ipcMain.on('chrome-height', (_event, height) => {
  const value = Math.round(Number(height));

  if (
    Number.isFinite(value) &&
    value > 0 &&
    value < 600
  ) {
    chromeHeight = value;
    layoutPage();
  }
});

ipcMain.on('overlay-open', (_event, open) => {
  if (
    pageView &&
    !pageView.webContents.isDestroyed()
  ) {
    pageView.setVisible(!open);
  }
});

ipcMain.handle('navigate', async (_event, url) => {
  return navigate(url);
});

ipcMain.handle('back', () => {
  if (
    torReady &&
    pageView &&
    !pageView.webContents.isDestroyed() &&
    pageView.webContents.canGoBack()
  ) {
    pageView.webContents.goBack();
  }
});

ipcMain.handle('forward', () => {
  if (
    torReady &&
    pageView &&
    !pageView.webContents.isDestroyed() &&
    pageView.webContents.canGoForward()
  ) {
    pageView.webContents.goForward();
  }
});

ipcMain.handle('reload', () => {
  if (
    torReady &&
    pageView &&
    !pageView.webContents.isDestroyed()
  ) {
    pageView.webContents.reload();
  }
});

ipcMain.handle('new-identity', async () => {
  if (!torReady) {
    throw new Error('Tor is not connected.');
  }

  if (Date.now() - lastNewnym < 10000) {
    throw new Error(
      'Please wait 10 seconds before requesting another identity.'
    );
  }

  await controlCommand('SIGNAL NEWNYM');

  lastNewnym = Date.now();

  if (
    pageView &&
    !pageView.webContents.isDestroyed()
  ) {
    pageView.webContents.reload();
  }

  return 'New Tor circuit requested. Existing website accounts may still identify you.';
});

// ---------- Application Startup ----------

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);

  loadSettings();

  nativeTheme.on('updated', applyTheme);

  browserSession = session.fromPartition(
    `${brand.slug}-private`,
    {
      cache: false
    }
  );

  // Install Tor proxy before loading websites.
  // No direct internet fallback is configured.
  await browserSession.setProxy({
    proxyRules: `socks5://127.0.0.1:${SOCKS_PORT}`,
    proxyBypassRules: '<-loopback>'
  });

  await browserSession.closeAllConnections();

  browserSession.setPermissionRequestHandler(
    (_webContents, _permission, callback) => {
      callback(false);
    }
  );

  browserSession.webRequest.onBeforeRequest(
    (details, callback) => {
      const allowedProtocol =
        /^(https?|wss?):\/\//i.test(details.url);

      // Fail closed while Tor is unavailable.
      callback({
        cancel: !torReady || !allowedProtocol
      });
    }
  );

  createWindow();

  try {
    await startTor();
  } catch (error) {
    torReady = false;

    console.error(
      'Initial Tor startup failed:',
      error.message
    );

    sendStatus(
      'disconnected',
      error.message
    );

    // Retry if startup failed without an exit event.
    scheduleTorRestart();
  }

}).catch((error) => {
  console.error(
    'Failed to initialize application:',
    error
  );

  app.exit(1);
});

// ---------- Application Shutdown ----------

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') {
    app.quit();
  }
});

app.on('before-quit', (event) => {
  if (closing) return;

  closing = true;

  event.preventDefault();

  torReady = false;

  if (restartTimer) {
    clearTimeout(restartTimer);
    restartTimer = null;
  }

  sendStatus(
    'stopping',
    'Clearing browsing data...'
  );

  (async () => {
    try {
      if (browserSession) {
        await browserSession.clearStorageData();
        await browserSession.clearCache();
        await browserSession.clearAuthCache();
        await browserSession.closeAllConnections();
      }
    } catch (error) {
      console.error(
        'Browser cleanup warning:',
        error.message
      );
    }

    // Terminate the embedded Tor process.
    if (torProcess && !torProcess.killed) {
      torProcess.kill();
    }

    app.exit(0);
  })();
});
