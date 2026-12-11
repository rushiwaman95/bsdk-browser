'use strict';

const $ = id => document.getElementById(id);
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
let appName = 'Browser';

function setStatus(state, detail) {
  const ready = state === 'connected';
  reload.disabled = !ready;
  newIdentity.disabled = !ready;
  address.placeholder = ready ? 'Search or enter address' : (detail || (state === 'disconnected' ? 'Tor unavailable' : 'Starting Tor…'));
  statusText.textContent = detail || (ready ? 'Connected through embedded Tor' : state === 'disconnected' ? 'Tor unavailable — browsing is blocked' : 'Starting embedded Tor… browsing is blocked until connected.');
  statusLine.classList.toggle('is-connected', ready);
  statusLine.classList.toggle('is-error', state === 'disconnected');
}

form.addEventListener('submit', async event => {
  event.preventDefault();
  const value = address.value.trim();
  if (!value) return;
  try {
    const result = await window.chrome.navigate(value);
    if (result?.url) address.value = result.url;
  } catch (error) {
    statusText.textContent = error?.message || 'Navigation failed. Check that Tor is connected.';
  }
});

back.addEventListener('click', () => window.chrome.back());
forward.addEventListener('click', () => window.chrome.forward());
reload.addEventListener('click', () => window.chrome.reload());
newIdentity.addEventListener('click', requestNewIdentity);

async function requestNewIdentity() {
  try {
    const message = await window.chrome.newIdentity();
    statusText.textContent = message || 'New Tor circuit requested.';
  } catch (error) {
    statusText.textContent = error?.message || 'Could not request a new Tor circuit.';
  }
  browserMenu.hidden = true;
}

menuButton.addEventListener('click', () => { browserMenu.hidden = !browserMenu.hidden; });
document.addEventListener('click', event => {
  if (!event.target.closest('.menu-wrap')) browserMenu.hidden = true;
});

browserMenu.addEventListener('click', event => {
  const action = event.target.closest('button')?.dataset.action;
  if (!action) return;
  if (action === 'new-identity') requestNewIdentity();
  if (action === 'home') window.chrome.navigate('https://duckduckgo.com/').catch(() => {});
  if (action === 'bookmarks') $('bookmarksBar').classList.toggle('hidden');
  if (action === 'about') statusText.textContent = `${appName} — Chromium shell routed through embedded Tor. Not Tor Browser.`;
  browserMenu.hidden = true;
});

document.querySelectorAll('.bookmarks-bar a[data-url]').forEach(link => {
  link.addEventListener('click', event => {
    event.preventDefault();
    window.chrome.navigate(link.dataset.url).then(result => { if (result?.url) address.value = result.url; }).catch(error => { statusText.textContent = error?.message || 'Navigation failed.'; });
  });
});

$('tabTitle').textContent = 'New tab';
window.chrome.onTorStatus(state => setStatus(state.state, state.detail));
window.chrome.onPageState(state => {
  address.value = state.url || '';
  const title = state.title || 'New tab';
  $('tabTitle').textContent = title.length > 24 ? `${title.slice(0, 22)}…` : title;
  document.title = `${title} - ${appName}`;
  back.disabled = !state.canGoBack;
  forward.disabled = !state.canGoForward;
});
window.chrome.onNavigationError(state => {
  statusText.textContent = state.description || 'The page could not be loaded.';
});
window.chrome.getState().then(state => setStatus(state.torReady ? 'connected' : 'starting'));

// Apply the app name (defined once in brand.json) to the UI.
window.chrome.getBrand().then(name => {
  appName = name;
  document.title = name;
  menuButton.title = `Customize and control ${name}`;
  $('aboutButton').textContent = `About ${name}`;
});

// Tell the main process how tall the browser UI really is, so the page view never covers it.
const frame = document.querySelector('.browser-frame');
const sendHeight = () => window.chrome.setChromeHeight(frame.offsetHeight);
new ResizeObserver(sendHeight).observe(frame);
sendHeight();

// The page view sits above the HTML, so hide it while the ⋮ menu is open.
new MutationObserver(() => window.chrome.setOverlay(!browserMenu.hidden))
  .observe(browserMenu, { attributes: true, attributeFilter: ['hidden'] });
