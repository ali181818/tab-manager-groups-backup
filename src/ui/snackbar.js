/**
 * Material Design 3 Snackbar Notification System (with optional Undo button)
 */

let hostEl = null;
let dismissTimer = null;

function ensureHost() {
  if (!hostEl || !document.body.contains(hostEl)) {
    hostEl = document.createElement('div');
    hostEl.className = 'md-snackbar-host';
    hostEl.setAttribute('aria-live', 'polite');
    hostEl.setAttribute('aria-atomic', 'true');
    document.body.appendChild(hostEl);
  }
  return hostEl;
}

export function showSnackbar(message, options = {}) {
  const {
    actionLabel = '',
    onAction = null,
    tone = 'default', // 'default' | 'error'
    duration = actionLabel ? 5500 : 3400,
  } = options;

  const host = ensureHost();
  if (dismissTimer) {
    clearTimeout(dismissTimer);
    dismissTimer = null;
  }
  host.replaceChildren();

  const bar = document.createElement('div');
  bar.className = tone === 'error' ? 'md-snackbar md-snackbar--error' : 'md-snackbar';

  const msgSpan = document.createElement('span');
  msgSpan.textContent = message;
  bar.appendChild(msgSpan);

  if (actionLabel && typeof onAction === 'function') {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'md-snackbar__action';
    btn.textContent = actionLabel;
    btn.addEventListener('click', () => {
      if (dismissTimer) clearTimeout(dismissTimer);
      host.replaceChildren();
      onAction();
    });
    bar.appendChild(btn);
  }

  host.appendChild(bar);

  if (duration > 0) {
    dismissTimer = setTimeout(() => {
      host.replaceChildren();
      dismissTimer = null;
    }, duration);
  }
}
