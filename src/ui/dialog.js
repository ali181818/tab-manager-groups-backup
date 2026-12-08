/**
 * Accessible Material Design 3 Modal & Confirmation Dialog System
 *
 * Supports:
 * - Standard confirmations with clear safety descriptions
 * - Double-guard confirmation checkbox for high-impact actions (e.g. large restores)
 * - Custom interactive dialog bodies (forms, selective restore trees, export options)
 * - Escape key dismissal, backdrop click guard (configurable), focus management
 */

import { createIcon } from './icons.js';

let activeBackdrop = null;
let activeCleanup = null;

export function closeActiveDialog() {
  if (activeCleanup) {
    activeCleanup();
    activeCleanup = null;
  }
  if (activeBackdrop) {
    activeBackdrop.remove();
    activeBackdrop = null;
  }
}

/**
 * Opens a Material Design 3 dialog and resolves when closed.
 *
 * @param {object} config
 * @param {string} config.title
 * @param {string} [config.subtitle]
 * @param {string} [config.icon]
 * @param {'primary'|'warning'|'danger'|'success'} [config.tone]
 * @param {boolean} [config.wide]
 * @param {boolean} [config.dismissible]
 * @param {HTMLElement|HTMLElement[]|string} [config.body]
 * @param {string} [config.requireCheckboxLabel] - Adds an explicit safety checkbox that gates primary confirmation
 * @param {string} [config.cancelLabel]
 * @param {string} [config.confirmLabel]
 * @param {'filled'|'tonal'|'danger'|'danger-filled'|'success-tonal'} [config.confirmStyle]
 * @param {Array<{id: string, label: string, style?: string, onClick?: Function}>} [config.extraActions]
 * @param {Function} [config.onConfirm] - Optional validator/extractor returning payload (return false to prevent close)
 */
export function showDialog(config) {
  closeActiveDialog();

  return new Promise((resolve) => {
    const {
      title,
      subtitle = '',
      icon = 'info',
      tone = 'primary',
      wide = false,
      dismissible = true,
      body = null,
      requireCheckboxLabel = '',
      cancelLabel = 'Cancel',
      confirmLabel = 'Confirm',
      confirmStyle = 'filled',
      extraActions = [],
      onConfirm = null,
      onMount = null,
    } = config;

    const previouslyFocused = document.activeElement;

    const backdrop = document.createElement('div');
    backdrop.className = 'md-dialog-backdrop';
    backdrop.setAttribute('role', 'presentation');

    const dialog = document.createElement('div');
    dialog.className = wide ? 'md-dialog md-dialog--wide' : 'md-dialog';
    dialog.setAttribute('role', 'dialog');
    dialog.setAttribute('aria-modal', 'true');
    dialog.setAttribute('aria-labelledby', 'md-dialog-title');

    // Header
    const header = document.createElement('div');
    header.className = 'md-dialog__header';

    const iconWrap = document.createElement('div');
    iconWrap.className = `md-dialog__icon md-dialog__icon--${tone}`;
    iconWrap.appendChild(createIcon(icon, 'md-icon--lg'));
    header.appendChild(iconWrap);

    const titleCol = document.createElement('div');
    const titleEl = document.createElement('h2');
    titleEl.id = 'md-dialog-title';
    titleEl.className = 'md-dialog__title';
    titleEl.textContent = title;
    titleCol.appendChild(titleEl);

    if (subtitle) {
      const subEl = document.createElement('p');
      subEl.className = 'md-dialog__subtitle';
      subEl.textContent = subtitle;
      titleCol.appendChild(subEl);
    }
    header.appendChild(titleCol);
    dialog.appendChild(header);

    // Body
    const bodyEl = document.createElement('div');
    bodyEl.className = 'md-dialog__body';

    if (typeof body === 'string') {
      const p = document.createElement('p');
      p.textContent = body;
      bodyEl.appendChild(p);
    } else if (Array.isArray(body)) {
      for (const node of body) {
        if (node) bodyEl.appendChild(node);
      }
    } else if (body instanceof HTMLElement) {
      bodyEl.appendChild(body);
    }

    let guardCheckbox = null;
    if (requireCheckboxLabel) {
      const checkRow = document.createElement('label');
      checkRow.className = 'md-checkbox-row';
      guardCheckbox = document.createElement('input');
      guardCheckbox.type = 'checkbox';
      const txtWrap = document.createElement('div');
      txtWrap.className = 'md-checkbox-row__text';
      const txtTitle = document.createElement('span');
      txtTitle.className = 'md-checkbox-row__title';
      txtTitle.textContent = requireCheckboxLabel;
      txtWrap.appendChild(txtTitle);
      checkRow.append(guardCheckbox, txtWrap);
      bodyEl.appendChild(checkRow);
    }

    dialog.appendChild(bodyEl);

    // Actions
    const actionsEl = document.createElement('div');
    actionsEl.className = extraActions.length > 0
      ? 'md-dialog__actions md-dialog__actions--split'
      : 'md-dialog__actions';

    const finish = (result) => {
      document.removeEventListener('keydown', onKeyDown);
      backdrop.remove();
      if (activeBackdrop === backdrop) {
        activeBackdrop = null;
        activeCleanup = null;
      }
      if (previouslyFocused && typeof previouslyFocused.focus === 'function') {
        previouslyFocused.focus();
      }
      resolve(result);
    };

    const leftGroup = document.createElement('div');
    leftGroup.style.display = 'flex';
    leftGroup.style.gap = '8px';

    for (const extra of extraActions) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = `md-btn md-btn--${extra.style || 'text'}`;
      btn.textContent = extra.label;
      btn.addEventListener('click', () => {
        if (extra.onClick) extra.onClick();
        finish({ confirmed: false, action: extra.id });
      });
      leftGroup.appendChild(btn);
    }

    const rightGroup = document.createElement('div');
    rightGroup.style.display = 'flex';
    rightGroup.style.gap = '10px';
    rightGroup.style.marginLeft = 'auto';

    if (cancelLabel) {
      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'md-btn md-btn--text';
      cancelBtn.textContent = cancelLabel;
      cancelBtn.addEventListener('click', () => finish({ confirmed: false, action: 'cancel' }));
      rightGroup.appendChild(cancelBtn);
    }

    let confirmBtn = null;
    if (confirmLabel) {
      confirmBtn = document.createElement('button');
      confirmBtn.type = 'button';
      confirmBtn.className = `md-btn md-btn--${confirmStyle}`;
      confirmBtn.textContent = confirmLabel;
      if (guardCheckbox) {
        confirmBtn.disabled = true;
        guardCheckbox.addEventListener('change', () => {
          confirmBtn.disabled = !guardCheckbox.checked;
        });
      }
      confirmBtn.addEventListener('click', async () => {
        if (onConfirm) {
          const payload = await onConfirm({ dialog, bodyEl, confirmBtn });
          if (payload === false) return;
          finish({ confirmed: true, action: 'confirm', value: payload });
          return;
        }
        finish({ confirmed: true, action: 'confirm' });
      });
      rightGroup.appendChild(confirmBtn);
    }

    if (extraActions.length > 0) {
      actionsEl.append(leftGroup, rightGroup);
    } else {
      actionsEl.append(rightGroup);
    }
    dialog.appendChild(actionsEl);

    backdrop.appendChild(dialog);
    document.body.appendChild(backdrop);
    activeBackdrop = backdrop;

    const onKeyDown = (e) => {
      if (e.key === 'Escape' && dismissible) {
        e.preventDefault();
        finish({ confirmed: false, action: 'escape' });
      }
    };
    document.addEventListener('keydown', onKeyDown);
    activeCleanup = () => {
      document.removeEventListener('keydown', onKeyDown);
    };

    if (dismissible) {
      backdrop.addEventListener('click', (e) => {
        if (e.target === backdrop) {
          finish({ confirmed: false, action: 'backdrop' });
        }
      });
    }

    if (typeof onMount === 'function') {
      onMount({ dialog, bodyEl, confirmBtn });
    }

    // Focus first input or confirm/cancel button cleanly
    const firstFocusable = dialog.querySelector('input:not([disabled]), select:not([disabled]), textarea:not([disabled]), button:not([disabled])');
    if (firstFocusable) {
      firstFocusable.focus();
    }
  });
}

/**
 * Helper for creating a styled M3 callout element for dialog bodies.
 */
export function createCallout(tone, iconName, text) {
  const box = document.createElement('div');
  box.className = `md-callout md-callout--${tone}`;
  box.appendChild(createIcon(iconName));
  const span = document.createElement('span');
  span.textContent = text;
  box.appendChild(span);
  return box;
}
