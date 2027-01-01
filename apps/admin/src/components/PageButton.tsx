import React from 'react';
import { secondaryBtnSmall } from './formChrome';

/**
 * #4917 — a table's Previous / Next button: the Theme's Secondary Button, as
 * every neutral action. A bare `<button>` wears the browser's own grey, which no
 * Theme reaches. Its hover, focus and pressed states are `PAGE_BUTTON_CSS`,
 * mounted by `FormControlThemeStyles`.
 */
export function PageButton({ disabled, onClick, children }: {
  disabled: boolean; onClick: () => void; children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      className="gd-page-btn"
      disabled={disabled}
      onClick={onClick}
      style={{ ...secondaryBtnSmall, ...(disabled ? { cursor: 'not-allowed', opacity: 0.45 } : {}) }}
    >
      {children}
    </button>
  );
}
