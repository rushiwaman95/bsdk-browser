'use strict';
const { app, BrowserWindow, WebContentsView, ipcMain, session, Menu, nativeTheme } = require('electron');
const path = require('node:path');
const fs = require('node:fs');
const net = require('node:net');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const brand = require('../brand.json'); // single source of truth for the app name

app.name = brand.name;
// Keep all profile and Tor state under the current user's LocalAppData; no admin rights needed.
if (process.env.LOCALAPPDATA) app.setPath('userData', path.join(process.env.LOCALAPPDATA, brand.slug));
app.commandLine.appendSwitch('force-webrtc-ip-handling-policy', 'disable_non_proxied_udp');
app.commandLine.appendSwitch('disable-quic');
app.commandLine.appendSwitch('disable-features', 'WebRtcHideLocalIpsWithMdns,AsyncDns,DnsOverHttps');
app.commandLine.appendSwitch('disable-background-networking');
app.commandLine.appendSwitch('no-pings');

const SOCKS_PORT = 9050;
const CONTROL_PORT = 9051;
let chromeHeight = 142; // real value is sent by the UI (see renderer.js)
let win, pageView, browserSession, torProcess, torReady = false, closing = false, lastNewnym = 0;

// ---------- Theme (light / dark / follow device) ----------
let themeSetting = 'system'; // 'system' | 'light' | 'dark'
const settingsFile = () => path.join(app.getPath('userData'), 'settings.json');
function loadSettings() {
  try {
    const t = JSON.parse(fs.readFileSync(settingsFile(), 'utf8')).theme;
    if (['system', 'light', 'dark'].includes(t)) themeSetting = t;
  } catch { /* first run: keep defaults */ }
}
function saveSettings() {
  try {
    fs.mkdirSync(app.getPath('userData'), { recursive: true });
    fs.writeFileSync(settingsFile(), JSON.stringify({ theme: themeSetting }));
  } catch { /* not critical */ }
}
const isDark = () => (themeSetting === 'system' ? nativeTheme.shouldUseDarkColors : themeSetting === 'dark');
const overlayFor = dark => ({ color: dark ? '#202124' : '#dee1e6', symbolColor: dark ? '#e8eaed' : '#3c4043', height: 40 });
function applyTheme() {
  if (!win || win.isDestroyed()) return;
  const dark = isDark();
  try { win.setBackgroundColor(dark ? '#202124' : '#dee1e6'); } catch { /* ignore */ }
  try { win.setTitleBarOverlay(overlayFor(dark)); } catch { /* ignore */ }
  try { pageView?.setBackgroundColor(dark ? '#202124' : '#ffffff'); } catch { /* ignore */ }
  win.webContents.send('theme', { setting: themeSetting, dark });
}

// ---------- Tor ----------
function torRoot() {
  return app.isPackaged ? path.join(process.resourcesPath, 'tor') : path.join(__dirname, '..', 'resources', 'tor');
}
function findFile(root, filename) {
  if (!fs.existsSync(root)) return null;
  const stack = [root];
  while (stack.length) {
    const dir = stack.pop();
    let entries;
    try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const p = path.join(dir, e.name);
      if (e.isFile() && e.name.toLowerCase() === filename.toLowerCase()) return p;
      if (e.isDirectory() && !e.name.startsWith('.')) stack.push(p);
    }
  }
  return null;
}
function sendStatus(state, detail = '') {
  if (win && !win.isDestroyed()) win.webContents.send('tor-status', { state, detail });
}
function waitForPort(port, timeoutMs = 1500) {
  return new Promise((resolve, reject) => {
    const socket = net.connect({ host: '127.0.0.1', port });
    const timer = setTimeout(() => { socket.destroy(); reject(new Error('Tor control port timeout')); }, timeoutMs);
    socket.once('connect', () => { clearTimeout(timer); socket.destroy(); resolve(); });
    socket.once('error', e => { clearTimeout(timer); reject(e); });
  });
}

// Tor SAFECOOKIE authentication per the Tor control specification.
async function controlCommand(command) {
  await waitForPort(CONTROL_PORT);
  return new Promise((resolve, reject) => {
    const socket = net.createConnection({ host: '127.0.0.1', port: CONTROL_PORT });
    socket.setEncoding('utf8');
    let buffer = '', stage = 0, cookie;
    const clientNonce = crypto.randomBytes(32);
    const timeout = setTimeout(() => { socket.destroy(); reject(new Error('Tor control command timed out')); }, 5000);
    const finish = (err, value) => { clearTimeout(timeout); socket.destroy(); err ? reject(err) : resolve(value); };
    socket.on('data', chunk => {
      buffer += chunk;
      const lines = buffer.split('\r\n'); buffer = lines.pop();
      for (const line of lines) {
        if (stage === 0 && line.startsWith('250-AUTH')) {
          const methods = line.match(/METHODS=([^ ]+)/)?.[1] || '';
          const cookiePath = line.match(/COOKIEFILE="?([^" ]+)/)?.[1];
          if (!methods.split(',').includes('SAFECOOKIE') || !cookiePath) return finish(new Error('Tor SAFECOOKIE authentication unavailable'));
          try { cookie = fs.readFileSync(cookiePath); } catch { return finish(new Error('Cannot read Tor control cookie')); }
          if (cookie.length !== 32) return finish(new Error('Invalid Tor control cookie'));
          stage = 1; socket.write(`AUTHCHALLENGE SAFECOOKIE ${clientNonce.toString('hex')}\r\n`);
        } else if (stage === 1 && line.startsWith('250 AUTHCHALLENGE')) {
          const serverHash = line.match(/SERVERHASH=([0-9A-Fa-f]+)/)?.[1];
          const serverNonce = line.match(/SERVERNONCE=([0-9A-Fa-f]+)/)?.[1];
          if (!serverHash || !serverNonce) return finish(new Error('Invalid Tor SAFECOOKIE challenge'));
          const nonce = Buffer.concat([clientNonce, Buffer.from(serverNonce, 'hex')]);
          const expected = crypto.createHmac('sha256', cookie).update('Tor safe cookie authentication server-to-controller hash').update(nonce).digest('hex');
          if (!crypto.timingSafeEqual(Buffer.from(expected, 'hex'), Buffer.from(serverHash, 'hex'))) return finish(new Error('Tor SAFECOOKIE server verification failed'));
          const clientHash = crypto.createHmac('sha256', cookie).update('Tor safe cookie authentication controller-to-server hash').update(nonce).digest('hex');
          stage = 2; socket.write(`AUTHENTICATE ${clientHash}\r\n`);
        } else if (stage === 2 && line.startsWith('250 OK')) {
          stage = 3; socket.write(`${command}\r\n`);
        } else if (stage === 3 && line.startsWith('250')) {
          finish(null, line); return;
        } else if (/^(5\d\d|515)/.test(line)) finish(new Error(`Tor control error: ${line}`));
      }
    });
    socket.on('error', e => finish(e));
    socket.on('connect', () => socket.write('PROTOCOLINFO 1\r\n'));
  });
}

async function startTor() {
  const root = torRoot();
  const torExe = findFile(root, 'tor.exe');
  if (!torExe) throw new Error('Bundled Tor runtime is missing. This build is incomplete.');
  const dataDir = path.join(app.getPath('userData'), 'TorData');
  fs.mkdirSync(dataDir, { recursive: true });
  const torDir = path.dirname(torExe);
  const geoip = findFile(root, 'geoip');
  const geoip6 = findFile(root, 'geoip6');
  const torrc = path.join(dataDir, 'torrc');
  const config = [
    `DataDirectory "${dataDir.replace(/\\/g, '/') }"`,
    `SocksPort 127.0.0.1:${SOCKS_PORT} IsolateSOCKSAuth`,
    `ControlPort 127.0.0.1:${CONTROL_PORT}`,
    'CookieAuthentication 1',
    'SafeSocks 1', 'TestSocks 1', 'ClientOnly 1', 'AvoidDiskWrites 1',
    'ClientUseIPv6 0', 'Log notice stdout',
    geoip ? `GeoIPFile "${geoip.replace(/\\/g, '/') }"` : '',
    geoip6 ? `GeoIPv6File "${geoip6.replace(/\\/g, '/') }"` : ''
  ].filter(Boolean).join('\r\n');
  fs.writeFileSync(torrc, config, { mode: 0o600 });
  sendStatus('starting', 'Starting embedded Tor…');
  return new Promise((resolve, reject) => {
    let settled = false, logBuffer = '';
    torProcess = spawn(torExe, ['-f', torrc], { cwd: torDir, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const lastBootstrap = () => (logBuffer.match(/Bootstrapped [^\r\n]*/g) || []).pop() || 'no progress';
    const timer = setTimeout(() => { if (!settled) { settled = true; reject(new Error(`Tor bootstrap timed out after 180 seconds (${lastBootstrap()})`)); } }, 180000);
    const onData = data => {
      const s = data.toString(); logBuffer = (logBuffer + s).slice(-12000);
      if (!settled && /Bootstrapped 100%/.test(logBuffer)) {
        settled = true; clearTimeout(timer); torReady = true; sendStatus('connected', 'Tor connected'); resolve();
      } else if (!settled) {
        sendStatus('starting', `Starting embedded Tor… ${lastBootstrap()}`);
      }
    };
    torProcess.stdout.on('data', onData); torProcess.stderr.on('data', onData);
    torProcess.once('error', e => { if (!settled) { settled = true; clearTimeout(timer); reject(e); } });
    torProcess.once('exit', code => {
      torReady = false;
      if (closing) return;
      const lastErr = logBuffer.split(/\r?\n/).filter(l => /\[(err|warn)\]/.test(l)).pop() || '';
      const msg = `Tor stopped (exit ${code}) ${lastErr}`.trim();
      browserSession?.closeAllConnections().catch(() => {});
      sendStatus('disconnected', msg);
      if (!settled) { settled = true; clearTimeout(timer); reject(new Error(msg)); }
    });
  });
}

// ---------- Browser ----------
function normalizeAddress(input) {
  const value = String(input || '').trim();
  if (!value) throw new Error('Enter a website address.');
  const candidate = /^[a-zA-Z][a-zA-Z\d+.-]*:\/\//.test(value) ? value : (value.includes('.') || value === 'localhost' ? `https://${value}` : `https://duckduckgo.com/?q=${encodeURIComponent(value)}`);
  const url = new URL(candidate);
  if (!['http:', 'https:'].includes(url.protocol)) throw new Error('Only HTTP and HTTPS websites are allowed.');
  return url.toString();
}
function layoutPage() {
  if (!win || !pageView) return;
  const [width, height] = win.getContentSize();
  pageView.setBounds({ x: 0, y: chromeHeight, width, height: Math.max(0, height - chromeHeight) });
}
async function navigate(raw) {
  if (!torReady) throw new Error('Tor is not connected. Browsing is blocked.');
  const url = normalizeAddress(raw);
  try {
    await pageView.webContents.loadURL(url);
  } catch (err) {
    if (err?.code !== 'ERR_ABORTED' && err?.errno !== -3) throw err;
  }
  return { url: pageView.webContents.getURL() || url, title: pageView.webContents.getTitle() };
}

function createWindow() {
  const dark = isDark();
  win = new BrowserWindow({
    width: 1280, height: 850, minWidth: 760, minHeight: 560,
    autoHideMenuBar: true,
    titleBarStyle: 'hidden',
    titleBarOverlay: overlayFor(dark),
    backgroundColor: dark ? '#202124' : '#dee1e6',
    title: brand.name,
    icon: path.join(__dirname, 'assets', 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      additionalArguments: [dark ? '--theme-dark' : '--theme-light'],
      contextIsolation: true, nodeIntegration: false, sandbox: true
    }
  });
  win.removeMenu();
  win.loadFile(path.join(__dirname, 'index.html'));
  pageView = new WebContentsView({ webPreferences: { session: browserSession, contextIsolation: true, nodeIntegration: false, sandbox: true, javascript: true, webSecurity: true, allowRunningInsecureContent: false, webviewTag: false } });
  pageView.setBackgroundColor(dark ? '#202124' : '#ffffff');
  win.contentView.addChildView(pageView); layoutPage();
  win.on('resize', layoutPage);
  win.on('maximize', layoutPage); win.on('unmaximize', layoutPage);
  win.maximize(); // start maximized, like a normal browser (delete this line to start windowed)
  pageView.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  pageView.webContents.on('will-navigate', (event, url) => { if (!/^https?:\/\//i.test(url)) event.preventDefault(); });
  pageView.webContents.on('will-attach-webview', e => e.preventDefault());
  const sendPageState = (_e, url) => win?.webContents.send('page-state', { url, title: pageView.webContents.getTitle(), canGoBack: pageView.webContents.canGoBack(), canGoForward: pageView.webContents.canGoForward() });
  pageView.webContents.on('did-navigate', sendPageState);
  pageView.webContents.on('did-navigate-in-page', sendPageState);
  pageView.webContents.on('did-fail-load', (_e, code, description, url, isMainFrame) => { if (isMainFrame && code !== -3) win?.webContents.send('navigation-error', { code, description, url }); });
}

ipcMain.handle('get-brand', () => brand.name);
ipcMain.handle('get-theme', () => ({ setting: themeSetting, dark: isDark() }));
ipcMain.handle('set-theme', (_e, setting) => {
  if (!['system', 'light', 'dark'].includes(setting)) return;
  themeSetting = setting; saveSettings(); applyTheme();
});
ipcMain.on('chrome-height', (_e, h) => {
  const n = Math.round(Number(h));
  if (Number.isFinite(n) && n > 0 && n < 600) { chromeHeight = n; layoutPage(); }
});
ipcMain.on('overlay-open', (_e, open) => {
  if (pageView && !pageView.webContents.isDestroyed()) pageView.setVisible(!open);
});
ipcMain.handle('navigate', async (_e, url) => navigate(url));
ipcMain.handle('back', () => { if (torReady && pageView.webContents.canGoBack()) pageView.webContents.goBack(); });
ipcMain.handle('forward', () => { if (torReady && pageView.webContents.canGoForward()) pageView.webContents.goForward(); });
ipcMain.handle('reload', () => { if (torReady) pageView.webContents.reload(); });
ipcMain.handle('new-identity', async () => {
  if (!torReady) throw new Error('Tor is not connected.');
  if (Date.now() - lastNewnym < 10000) throw new Error('Please wait 10 seconds before requesting another identity.');
  await controlCommand('SIGNAL NEWNYM'); lastNewnym = Date.now();
  if (pageView && !pageView.webContents.isDestroyed()) pageView.webContents.reload();
  return 'New Tor circuit requested. Existing website accounts may still identify you.';
});
ipcMain.handle('get-state', () => ({ torReady }));

app.whenReady().then(async () => {
  Menu.setApplicationMenu(null);
  loadSettings();
  nativeTheme.on('updated', applyTheme); // follows Windows light/dark when "Use device theme" is selected
  browserSession = session.fromPartition(`${brand.slug}-private`, { cache: false });
  // Install the proxy before creating/loading any remote web contents. No DIRECT fallback is configured.
  await browserSession.setProxy({ proxyRules: `socks5://127.0.0.1:${SOCKS_PORT}`, proxyBypassRules: '<-loopback>' });
  await browserSession.closeAllConnections();
  browserSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
  browserSession.webRequest.onBeforeRequest((details, callback) => {
    const ok = /^(https?|wss?):\/\//i.test(details.url);
    // Fail closed: while Tor is bootstrapping or has exited, cancel all website requests.
    callback({ cancel: !torReady || !ok });
  });
  createWindow();
  try { await startTor(); }
  catch (e) { torReady = false; sendStatus('disconnected', e.message); }
}).catch(err => {
  console.error('Failed to initialize application:', err);
  app.exit(1);
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', async event => {
  if (closing) return;
  closing = true; event.preventDefault(); torReady = false;
  sendStatus('stopping', 'Clearing browsing data…');
  try {
    if (browserSession) {
      await browserSession.clearStorageData();
      await browserSession.clearCache();
      await browserSession.clearAuthCache();
      await browserSession.closeAllConnections();
    }
  } catch (e) { /* Continue shutdown even if cleanup reports an error. */ }
  if (torProcess && !torProcess.killed) torProcess.kill();
  app.exit(0);
});
