'use strict';
const $ = id => document.getElementById(id);
const form = $('addressForm'), address = $('address'), message = $('message');
function setStatus(state, detail) {
  const tor = $('tor'); tor.className = `tor ${state}`;
  $('torText').textContent = detail || ({connected:'Tor connected',starting:'Starting Tor…',disconnected:'Tor unavailable',stopping:'Shutting down…'}[state] || state);
  const ready = state === 'connected'; $('newIdentity').disabled = !ready; $('go').disabled = !ready;
  message.textContent = ready ? 'Connected through Tor. This is an experimental browser, not a Tor Browser replacement.' : (detail || 'Traffic is blocked until Tor connects.');
}
function say(text, error=false) { message.textContent = text; message.className = error ? 'message error' : 'message'; }
form.addEventListener('submit', async e => { e.preventDefault(); try { const result = await window.bsdk.navigate(address.value); address.value = result.url; say(''); } catch (err) { say(err.message, true); } });
$('back').addEventListener('click', () => window.bsdk.back());
$('forward').addEventListener('click', () => window.bsdk.forward());
$('reload').addEventListener('click', () => window.bsdk.reload());
$('newIdentity').addEventListener('click', async () => { $('newIdentity').disabled = true; try { say(await window.bsdk.newIdentity()); } catch (e) { say(e.message, true); } finally { $('newIdentity').disabled = false; } });
window.bsdk.onTorStatus(s => setStatus(s.state, s.detail));
window.bsdk.onPageState(s => { address.value = s.url; document.title = `${s.title || 'bsdk Browser'}`; $('back').disabled = !s.canGoBack; $('forward').disabled = !s.canGoForward; });
window.bsdk.onNavigationError(e => say(`Could not load page (${e.code}): ${e.description}`, true));
window.bsdk.getState().then(s => { if (!s.torReady) setStatus('starting', 'Starting embedded Tor…'); });
