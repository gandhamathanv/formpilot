/**
 * Pure DOM form filling, extracted from the content script so it can be
 * unit-tested in happy-dom.
 *
 * Filling uses the native value **setter** + dispatches `input`/`change`
 * events so React/Vue controlled inputs update. No browser/chrome API here —
 * only `document` + DOM. Importable from tests.
 */
import type { FieldDescriptor, PlannedField } from '../types';
import { labelText } from './detection';

/** Set a value on an input/textarea the way the browser does it (React-safe). */
export function setNativeValue(el: HTMLInputElement | HTMLTextAreaElement, value: string): void {
  const proto =
    el instanceof HTMLTextAreaElement ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype;
  const setter = Object.getOwnPropertyDescriptor(proto, 'value')?.set;
  if (setter) setter.call(el, value);
  else el.value = value;
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

/** Split a multi-select answer into individual values (case-insensitive). */
function wantedList(value: string): string[] {
  return value
    .split(/[,\n]|\s\/\s/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean);
}

/** Match an option's visible text against a wanted token (exact, then contains). */
function optionMatches(text: string, wanted: string[]): boolean {
  const t = text.toLowerCase().trim();
  return wanted.some((w) => t === w || t.includes(w) || w.includes(t));
}

/**
 * Fill one field. Returns true if a value was written. `radios` is required
 * for radio groups (the other inputs in the group).
 */
export function fillField(
  el: HTMLElement,
  f: FieldDescriptor,
  value: string,
  radios?: HTMLInputElement[],
): boolean {
  if (f.tag === 'select') {
    const sel = el as HTMLSelectElement;

    if (sel.multiple || f.multiple) {
      const wanted = wantedList(value);
      if (!wanted.length) return false;
      let any = false;
      for (const opt of Array.from(sel.options)) {
        const match = optionMatches(opt.text, wanted);
        if (match) {
          opt.selected = true;
          any = true;
        } else if (opt.selected) {
          opt.selected = false;
        }
      }
      if (!any) return false;
      sel.dispatchEvent(new Event('input', { bubbles: true }));
      sel.dispatchEvent(new Event('change', { bubbles: true }));
      return true;
    }

    const norm = value.toLowerCase().trim();
    const opt =
      Array.from(sel.options).find((o) => o.text.toLowerCase().trim() === norm) ??
      Array.from(sel.options).find((o) => o.text.toLowerCase().includes(norm));
    if (!opt) return false;
    sel.value = opt.value;
    sel.dispatchEvent(new Event('input', { bubbles: true }));
    sel.dispatchEvent(new Event('change', { bubbles: true }));
    return true;
  }

  if (f.tag === 'input') {
    const inp = el as HTMLInputElement;

    if (inp.type === 'checkbox') {
      const on = /yes|true|checked|1|on/i.test(value);
      inp.checked = on;
      inp.dispatchEvent(new Event('input', { bubbles: true }));
      inp.dispatchEvent(new Event('change', { bubbles: true }));
      return on;
    }

    if (inp.type === 'radio') {
      if (!radios) return false;
      const on = /yes|true|checked|1|on/i.test(value);
      const target =
        radios.find((r) => labelText(r).toLowerCase().includes(value.toLowerCase().trim())) ??
        (on ? radios[0] : null);
      if (!target) return false;
      target.checked = true;
      target.dispatchEvent(new Event('input', { bubbles: true }));
      target.dispatchEvent(new Event('change', { bubbles: true }));
      target.dispatchEvent(new Event('click', { bubbles: true }));
      return true;
    }

    // file inputs can never be scripted; everything else uses setNativeValue.
    if (inp.type === 'file') return false;
    setNativeValue(inp, value);
    return true;
  }

  setNativeValue(el as HTMLTextAreaElement, value);
  return true;
}

/** Map an answer kind to an HTML input type for the review panel. */
export function toInputType(kind: PlannedField['answerKind']): string {
  switch (kind) {
    case 'number':
      return 'number';
    case 'date':
      return 'date';
    case 'email':
      return 'email';
    case 'url':
      return 'url';
    case 'tel':
      return 'tel';
    default:
      return 'text';
  }
}