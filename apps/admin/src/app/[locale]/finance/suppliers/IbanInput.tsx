'use client';

/** #4883 — the IBAN of a supplier's bank account, in boxes of four characters that take a paste of the whole code. */
import React, { useRef, useState } from 'react';
import { flushSync } from 'react-dom';
import { useTranslations } from 'next-intl';
import { formControlStyle, formErrorStyle, formFieldLabelStyle, formHelpTextStyle } from '@/components/formChrome';
import { emptyIbanGroups, isDigitsOnlyGroup, joinIbanGroups, pasteIban, typeIbanGroup } from './ibanGroups';

export function IbanInput({ id, label, help, disabled, autoFocus, onChange, onEnter }: {
  /** The first box's id; the others add their number to it. */
  id: string;
  label: string;
  help?: string;
  disabled?: boolean;
  autoFocus?: boolean;
  /** The whole IBAN, without spaces. */
  onChange: (iban: string) => void;
  onEnter?: () => void;
}) {
  const t = useTranslations('suppliers_page');
  const [groups, setGroups] = useState(emptyIbanGroups);
  const [pasteRefused, setPasteRefused] = useState(false);
  const boxes = useRef<(HTMLInputElement | null)[]>([]);

  function update(next: string[]) {
    setGroups(next);
    setPasteRefused(false);
    onChange(joinIbanGroups(next));
  }

  function focusBox(index: number, caret: 'start' | 'end') {
    const box = boxes.current[index];
    if (!box) return;
    box.focus();
    const at = caret === 'start' ? 0 : box.value.length;
    box.setSelectionRange(at, at);
  }

  function paste(index: number, text: string, before = '', after = '') {
    const result = pasteIban(groups, index, text, before, after);
    if (!result) { setPasteRefused(true); return; }
    // The paste may add boxes and fill the one the caret goes to, so both are drawn first.
    flushSync(() => update(result.groups));
    focusBox(result.focus, 'end');
  }

  function change(index: number, input: HTMLInputElement) {
    const text = input.value;
    // Several characters at once are a paste that arrived without its event, as some keyboards do.
    if (text.length > 4 && text.length - groups[index].length > 1) { paste(index, text); return; }
    // A full box takes no fifth character.
    if (text.length > 4) return;
    const next = typeIbanGroup(groups, index, text);
    const atEnd = input.selectionStart === text.length;
    update(next);
    if (atEnd && next[index].length === 4 && groups[index].length < 4) focusBox(index + 1, 'start');
  }

  function keyDown(index: number, e: React.KeyboardEvent<HTMLInputElement>) {
    const { selectionStart, selectionEnd, value } = e.currentTarget;
    const collapsed = selectionStart === selectionEnd;
    if (e.key === 'Enter' && onEnter) { e.preventDefault(); onEnter(); }
    else if ((e.key === 'ArrowLeft' || e.key === 'Backspace') && collapsed && selectionStart === 0 && index > 0) {
      e.preventDefault();
      focusBox(index - 1, 'end');
    } else if (e.key === 'ArrowRight' && collapsed && selectionStart === value.length && index < groups.length - 1) {
      e.preventDefault();
      focusBox(index + 1, 'start');
    }
  }

  return (
    <div role="group" aria-labelledby={`${id}-label`}>
      <label id={`${id}-label`} htmlFor={id} style={formFieldLabelStyle}>{label}</label>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
        {groups.map((group, i) => (
          <input
            key={i} ref={(el) => { boxes.current[i] = el; }} id={i === 0 ? id : `${id}-${i + 1}`} value={group}
            aria-label={t('bank_iban_group', { number: i + 1, total: groups.length })}
            inputMode={isDigitsOnlyGroup(groups, i) ? 'numeric' : 'text'} placeholder={i === 0 ? 'ES00' : undefined}
            disabled={disabled} autoFocus={autoFocus && i === 0} autoComplete="off" autoCapitalize="characters" spellCheck={false}
            onChange={(e) => change(i, e.currentTarget)}
            onKeyDown={(e) => keyDown(i, e)}
            onPaste={(e) => {
              e.preventDefault();
              const { selectionStart, selectionEnd, value } = e.currentTarget;
              paste(i, e.clipboardData.getData('text'), value.slice(0, selectionStart ?? 0), value.slice(selectionEnd ?? value.length));
            }}
            style={{ ...formControlStyle, width: 64, padding: '8px 4px', textAlign: 'center' }}
          />
        ))}
      </div>
      {pasteRefused && <p role="alert" style={formErrorStyle}>{t('bank_iban_paste_error')}</p>}
      {help && <p style={formHelpTextStyle}>{help}</p>}
    </div>
  );
}
