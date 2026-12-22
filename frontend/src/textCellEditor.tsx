import { forwardRef, useImperativeHandle, useRef, useState } from 'react';
import type { ICellEditorParams, ReactCellEditorHandle } from '@agility-workbench/react-grid';
import { editText } from './tableEdits';

/**
 * Edits a cell as text in Postgres's input syntax. Leaving the text unchanged
 * cancels the edit, so opening and closing a NULL cell leaves it NULL rather
 * than an empty string. Typing over a cell starts from the key pressed.
 */
export const TextCellEditor = forwardRef<ReactCellEditorHandle, ICellEditorParams>(function TextCellEditor(params, ref) {
  const initial = editText(params.value);
  const [text, setText] = useState(params.charPress ?? initial);
  const inputRef = useRef<HTMLInputElement>(null);

  useImperativeHandle(ref, () => ({
    getValue: () => text,
    // The text goes to Postgres as it is: skip the column's number or date parser.
    isParsed: () => true,
    isCancelAfterEnd: () => text === initial && params.charPress == null,
    focus: () => {
      const input = inputRef.current;
      if (!input) {
        return;
      }
      input.focus();
      if (params.charPress == null) {
        input.select();
      } else {
        input.setSelectionRange(input.value.length, input.value.length);
      }
    },
  }), [text, initial, params.charPress]);

  return (
    <input
      ref={inputRef}
      className="text-cell-editor"
      value={text}
      placeholder={params.value === null ? 'NULL' : undefined}
      spellCheck={false}
      onChange={(event) => setText(event.target.value)}
    />
  );
});
