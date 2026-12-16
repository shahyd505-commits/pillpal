// Optional app lock: a PIN, plus Face ID / fingerprint where the phone supports it.
// Everything stays on the device. The PIN is never stored, only a salted PBKDF2 hash of it.
// This hides the app from someone holding your unlocked phone; it does not encrypt the data.

import { icon } from './icons.js';

const KEY = 'pillpal-lock';
const WAIT_KEY = 'pillpal-lock-wait';
const MAX_TRIES = 5;
const WAIT_MS = 30000;

let cfg = read();
let locked = false;
let hiddenAt = 0;
let tries = 0;
let entry = '';
let onErase = () => {};

function read() {
  try { return JSON.parse(localStorage.getItem(KEY) || 'null'); } catch { return null; }
}
function write() {
  if (cfg) localStorage.setItem(KEY, JSON.stringify(cfg));
  else localStorage.removeItem(KEY);
}

const toHex = (buf) => [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
const fromB64 = (s) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const toB64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf)));

async function hash(pin, salt) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(pin), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt: fromB64(salt), iterations: 150000 }, key, 256);
  return toHex(bits);
}

export const isEnabled = () => !!cfg?.hash;
export const bioId = () => cfg?.bio || null;
export const lockAfter = () => cfg?.after ?? 0;
export const isLocked = () => locked;

export function setAfter(seconds) { if (cfg) { cfg.after = seconds; write(); } }
export function setBio(id) { if (cfg) { cfg.bio = id; write(); } }
export function reset() { cfg = null; write(); localStorage.removeItem(WAIT_KEY); unlock(); }

export async function setPin(pin) {
  const salt = toB64(crypto.getRandomValues(new Uint8Array(16)));
  cfg = { ...(cfg || { after: 0 }), salt, hash: await hash(pin, salt), len: pin.length };
  write();
}

export async function checkPin(pin) {
  if (!cfg) return true;
  return (await hash(pin, cfg.salt)) === cfg.hash;
}

/** True when the phone has Face ID, Touch ID, a fingerprint reader or Windows Hello. */
export async function bioAvailable() {
  try {
    return !!window.PublicKeyCredential && window.isSecureContext
      && await PublicKeyCredential.isUserVerifyingPlatformAuthenticatorAvailable();
  } catch { return false; }
}

/** Registers a key with the phone's own biometric unlock. Must be called from a tap. */
export async function registerBio() {
  const cred = await navigator.credentials.create({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      rp: { name: 'Pillpal' },
      user: { id: crypto.getRandomValues(new Uint8Array(16)), name: 'Pillpal', displayName: 'Pillpal' },
      pubKeyCredParams: [{ type: 'public-key', alg: -7 }, { type: 'public-key', alg: -257 }],
      authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' },
      timeout: 60000,
      attestation: 'none',
    },
  });
  return toB64(cred.rawId);
}

async function bioCheck() {
  if (!cfg?.bio) return false;
  const res = await navigator.credentials.get({
    publicKey: {
      challenge: crypto.getRandomValues(new Uint8Array(32)),
      allowCredentials: [{ type: 'public-key', id: fromB64(cfg.bio) }],
      userVerification: 'required',
      timeout: 60000,
    },
  });
  if (!res || toB64(res.rawId) !== cfg.bio) return false;
  // Byte 32 of authenticator data holds the flags; 0x04 means the user was verified (face, finger or device passcode).
  const flags = new Uint8Array(res.response.authenticatorData)[32];
  return (flags & 0x04) !== 0;
}

// ---------- lock screen ----------

function screen() {
  let el = document.getElementById('lock-screen');
  if (el) return el;
  el = document.createElement('div');
  el.id = 'lock-screen';
  el.setAttribute('role', 'dialog');
  el.setAttribute('aria-modal', 'true');
  el.setAttribute('aria-label', 'Pillpal is locked');
  el.innerHTML = `
    <div class="lock-inner">
      <span class="brand-mark big">${icon('pill')}</span>
      <h2>Pillpal is locked</h2>
      <p class="lock-msg" aria-live="polite">Enter your PIN</p>
      <div class="pin-dots" aria-hidden="true"></div>
      <div class="keypad">
        ${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `<button type="button" data-key="${n}">${n}</button>`).join('')}
        <button type="button" data-key="bio" class="key-bio" aria-label="Unlock with Face ID or fingerprint">${icon('scan-face')}</button>
        <button type="button" data-key="0">0</button>
        <button type="button" data-key="del" aria-label="Delete">${icon('delete')}</button>
      </div>
      <button type="button" class="link" data-key="forgot">Forgot PIN?</button>
    </div>`;
  el.addEventListener('click', (e) => {
    const k = e.target.closest('[data-key]')?.dataset.key;
    if (k) press(k);
  });
  document.addEventListener('keydown', (e) => {
    if (!locked) return;
    if (/^\d$/.test(e.key)) press(e.key);
    else if (e.key === 'Backspace') press('del');
    else if (e.key === 'Enter') submit();
  });
  document.body.append(el);
  return el;
}

function paint(msg) {
  const el = screen();
  el.querySelector('.pin-dots').innerHTML = Array.from({ length: Math.max(4, entry.length) }, (_, i) => `<span class="${i < entry.length ? 'on' : ''}"></span>`).join('');
  if (msg !== undefined) el.querySelector('.lock-msg').textContent = msg;
  el.querySelector('.key-bio').style.visibility = cfg?.bio ? 'visible' : 'hidden';
}

function waitLeft() { return Math.max(0, Number(localStorage.getItem(WAIT_KEY) || 0) - Date.now()); }

async function press(k) {
  if (k === 'forgot') {
    paint('Your PIN can\'t be recovered. The only way back in is to erase everything on this device.');
    if (confirm('Forgot your PIN? The only way to reset it is to erase all Pillpal data on this device. Continue to Erase everything?')) onErase();
    return;
  }
  if (k === 'bio') {
    try { if (await bioCheck()) return unlock(); paint('Not recognised. Enter your PIN'); } catch { paint('Face ID / fingerprint was cancelled. Enter your PIN'); }
    return;
  }
  if (waitLeft()) return paint(`Too many tries. Wait ${Math.ceil(waitLeft() / 1000)} seconds`);
  if (k === 'del') entry = entry.slice(0, -1);
  else if (entry.length < 8) entry += k;
  paint();
  // PINs are 4 to 8 digits; check automatically once the length matches the saved one.
  if (entry.length >= 4 && entry.length === (cfg?.len || 4)) submit();
}

async function submit() {
  if (entry.length < 4) return;
  const ok = await checkPin(entry);
  entry = '';
  if (ok) { tries = 0; return unlock(); }
  tries++;
  if (tries >= MAX_TRIES) { tries = 0; localStorage.setItem(WAIT_KEY, String(Date.now() + WAIT_MS)); return paint('Too many tries. Wait 30 seconds'); }
  const el = screen().querySelector('.pin-dots');
  el.classList.remove('shake'); void el.offsetWidth; el.classList.add('shake');
  paint(`Wrong PIN. ${MAX_TRIES - tries} tr${MAX_TRIES - tries === 1 ? 'y' : 'ies'} left`);
}

export function lockNow() {
  if (!isEnabled()) return;
  locked = true;
  entry = '';
  document.documentElement.classList.add('locked');
  screen().hidden = false;
  paint('Enter your PIN');
  for (const d of document.querySelectorAll('dialog[open]')) if (d.id !== 'erase-dialog') d.close();
}

function unlock() {
  locked = false;
  document.documentElement.classList.remove('locked');
  const el = document.getElementById('lock-screen');
  if (el) el.hidden = true;
}

export function init(opts = {}) {
  onErase = opts.onErase || onErase;
  if (isEnabled()) lockNow();
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) hiddenAt = Date.now();
    else if (isEnabled() && !locked && hiddenAt && Date.now() - hiddenAt >= lockAfter() * 1000) lockNow();
  });
}
