'use strict';

const $ = id => document.getElementById(id);
const form = $('addressForm');
const address = $('address');
const back = $('back');
const forward = $('forward');
const reload = $('reload');

function setStatus(state, detail) {
  const ready = state === 'connected';
  reload.disabled = !ready;
  address.placeholder = ready
    ? 'Search or enter website address'
    : (detail || (state === 'disconnected' ? 'Tor unavailable' : 'Starting Tor…'));
}

form.addEventListener('submit', async e => {
  e.preventDefault();
  try {
    const result = await window.bsdk.navigate(address.value);
    if (result?.url) address.value = result.url;
  } catch {
    // Keep the toolbar minimal; blocked/failed navigation does not render an error banner.
  }
});

back.addEventListener('click', () => window.bsdk.back());
forward.addEventListener('click', () => window.bsdk.forward());
reload.addEventListener('click', () => window.bsdk.reload());

window.bsdk.onTorStatus(s => setStatus(s.state, s.detail));
window.bsdk.onPageState(s => {
  address.value = s.url;
  document.title = s.title || 'bsdk Browser';
  back.disabled = !s.canGoBack;
  forward.disabled = !s.canGoForward;
});
window.bsdk.getState().then(s => setStatus(s.torReady ? 'connected' : 'starting'));
