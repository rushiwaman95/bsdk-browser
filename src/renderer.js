
'use strict';

const $ = (id) => document.getElementById(id);

const api = window.bsdk;

if (!api) {
  throw new Error('BSdk preload API is unavailable.');
}

const form = $('addressForm');
const address = $('address');
const back = $('back');
const forward = $('forward');
const reload = $('reload');
const newIdentity = $('newIdentity');

const menuButton = $('menuButton');
const browserMenu = $('browserMenu');
const statusText = $('statusText');
const statusLine = $('statusLine');
const bookmarksBar = $('bookmarksBar');

let appName = 'bsdk Browser';
let torConnected = false;

function showMessage(message, isError = false) {
  statusText.textContent = message;
  statusLine.classList.toggle('is-error', isError);
}

function setTorStatus(state, detail = '') {
  torConnected = state === 'connected';

  reload.disabled = !torConnected;
  newIdentity.disabled = !torConnected;
  address.disabled = !torConnected;

  if (state === 'connected') {
    address.placeholder = 'Search or enter address';

    showMessage(
      detail || 'Connected through embedded Tor'
    );

    statusLine.classList.add('is-connected');
    statusLine.classList.remove('is-error');
  } else {
    address.placeholder =
      detail || 'Starting Tor…';

    showMessage(
      detail ||
      (state === 'disconnected'
        ? 'Tor unavailable — browsing is blocked'
        : 'Starting embedded Tor… browsing is blocked.')
    );

    statusLine.classList.remove('is-connected');

    if (state === 'disconnected') {
      statusLine.classList.add('is-error');
    }
  }
}

async function navigate(url) {
  if (!torConnected) {
    showMessage('Tor is not connected. Browsing is blocked.', true);
    return;
  }

  try {
    const result = await api.navigate(url);

    if (result?.url) {
      address.value = result.url;
    }

    showMessage('Page navigation requested.');
  } catch (error) {
    showMessage(
      error?.message || 'Navigation failed.',
      true
    );
  }
}

// Address bar
form.addEventListener('submit', async (event) => {
  event.preventDefault();

  const value = address.value.trim();

  if (!value) return;

  await navigate(value);
});

// Navigation buttons
back.addEventListener('click', async () => {
  try {
    await api.back();
  } catch (error) {
    showMessage(error.message, true);
  }
});

forward.addEventListener('click', async () => {
  try {
    await api.forward();
  } catch (error) {
    showMessage(error.message, true);
  }
});

reload.addEventListener('click', async () => {
  try {
    await api.reload();
  } catch (error) {
    showMessage(error.message, true);
  }
});

// New Tor identity
async function requestNewIdentity() {
  if (!torConnected) return;

  newIdentity.disabled = true;
  showMessage('Requesting a new Tor circuit…');

  try {
    const message = await api.newIdentity();

    showMessage(
      message || 'New Tor circuit requested.'
    );
  } catch (error) {
    showMessage(
      error?.message || 'Could not request a new Tor circuit.',
      true
    );
  } finally {
    newIdentity.disabled = !torConnected;
  }

  browserMenu.hidden = true;
}

newIdentity.addEventListener('click', requestNewIdentity);

// Browser menu
menuButton.addEventListener('click', () => {
  browserMenu.hidden = !browserMenu.hidden;
});

document.addEventListener('click', (event) => {
  if (!event.target.closest('.menu-wrap')) {
    browserMenu.hidden = true;
  }
});

browserMenu.addEventListener('click', async (event) => {
  const button = event.target.closest('button[data-action]');

  if (!button) return;

  const action = button.dataset.action;

  switch (action) {
    case 'new-identity':
      await requestNewIdentity();
      return;

    case 'home':
      await navigate('https://duckduckgo.com/');
      break;

    case 'bookmarks':
      bookmarksBar.classList.toggle('hidden');
      break;

    case 'theme-light':
      await changeTheme('light');
      break;

    case 'theme-dark':
      await changeTheme('dark');
      break;

    case 'theme-system':
      await changeTheme('system');
      break;

    case 'about':
      showMessage(
        `${appName} — Chromium routed through embedded Tor. Not Tor Browser.`
      );
      break;
  }

  browserMenu.hidden = true;
});

// Theme settings
async function changeTheme(theme) {
  try {
    await api.setTheme(theme);
    updateThemeMenu(theme);
  } catch (error) {
    showMessage(
      error?.message || 'Could not change theme.',
      true
    );
  }
}

function updateThemeMenu(theme) {
  document.querySelectorAll('.menu-theme').forEach((button) => {
    const selected = button.dataset.action === `theme-${theme}`;

    button.setAttribute(
      'aria-checked',
      String(selected)
    );
  });
}

// Bookmarks
document.querySelectorAll('.bookmarks-bar a[data-url]')
  .forEach((link) => {
    link.addEventListener('click', async (event) => {
      event.preventDefault();
      await navigate(link.dataset.url);
    });
  });

// Tor status updates
api.onTorStatus((data) => {
  setTorStatus(data.state, data.detail);
});

// Page navigation updates
api.onPageState((state) => {
  address.value = state.url || '';

  const title = state.title || 'New tab';

  $('tabTitle').textContent =
    title.length > 24
      ? `${title.slice(0, 22)}…`
      : title;

  document.title = `${title} - ${appName}`;

  back.disabled = !state.canGoBack;
  forward.disabled = !state.canGoForward;
});

// Navigation failures
api.onNavigationError((data) => {
  showMessage(
    `Navigation failed: ${data.description || 'Unknown error'}`,
    true
  );
});

// Theme updates
api.onTheme((theme) => {
  document.documentElement.dataset.theme =
    theme.dark ? 'dark' : 'light';

  updateThemeMenu(theme.setting);
});

// Application initialization
async function initialize() {
  try {
    const [brand, theme, state] = await Promise.all([
      api.getBrand(),
      api.getTheme(),
      api.getState()
    ]);

    appName = brand || appName;

    document.title = appName;
    menuButton.title = `Customize and control ${appName}`;

    $('aboutButton').textContent = `About ${appName}`;

    document.documentElement.dataset.theme =
      theme.dark ? 'dark' : 'light';

    updateThemeMenu(theme.setting);

    setTorStatus(
      state.torReady ? 'connected' : 'starting'
    );
  } catch (error) {
    setTorStatus(
      'disconnected',
      error?.message || 'Browser initialization failed.'
    );
  }
}

// Keep browser page below the toolbar
const frame = document.querySelector('.browser-frame');

if (frame && typeof ResizeObserver !== 'undefined') {
  const observer = new ResizeObserver(() => {
    api.setChromeHeight(frame.offsetHeight);
  });

  observer.observe(frame);

  api.setChromeHeight(frame.offsetHeight);
}

// Hide page view when browser menu is open
if (browserMenu && typeof MutationObserver !== 'undefined') {
  const observer = new MutationObserver(() => {
    api.setOverlay(!browserMenu.hidden);
  });

  observer.observe(browserMenu, {
    attributes: true,
    attributeFilter: ['hidden']
  });
}

initialize();
