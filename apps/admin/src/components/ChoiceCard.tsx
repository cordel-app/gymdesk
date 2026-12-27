import React from 'react';
import { choiceCardStyle, secondaryTextColor } from './formChrome';

/**
 * #4821 — one option of a dialog's first step ("From a template" / "From
 * scratch"): a title and the sentence that explains it, as one button. Its
 * hover and focus are `CHOICE_CARD_CSS`, mounted by `FormControlThemeStyles`.
 */
export function ChoiceCard({ title, hint, onClick }: { title: string; hint: string; onClick: () => void }) {
  return (
    <button type="button" className="gd-choice-card" onClick={onClick} style={choiceCardStyle}>
      <span style={{ fontWeight: 600 }}>{title}</span>
      <span style={{ color: secondaryTextColor, fontSize: 13 }}>{hint}</span>
    </button>
  );
}
