/**
 * Pure DOM field detection, extracted from the content script so it can be
 * unit-tested against a simulated DOM (happy-dom).
 *
 * No browser/chrome API here — only `document`. Importable from tests.
 */
import type { FieldDescriptor } from '../types';

export interface ScanResult {
  fields: FieldDescriptor[];
  /** ref -> DOM element (first radio for a radio group). */
  els: Map<string, HTMLElement>;
  /** ref -> radio inputs (when the field is a radio group). */
  radios: Map<string, HTMLInputElement[]>;
}

export const SKIP_TYPES = new Set([
  'hidden',
  'submit',
  'button',
  'reset',
  'image',
  'password',
]);

export function visible(el: HTMLElement): boolean {
  const r = el.getBoundingClientRect();
  if (r.width === 0 || r.height === 0) return false;
  if (el.closest('[hidden], [aria-hidden="true"]')) return false;
  const style = getComputedStyle(el);
  return style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) > 0;
}

export function labelText(el: HTMLElement): string {
  const parts: string[] = [];
  const id = el.id;
  if (id) {
    const l = document.querySelector(`label[for="${CSS.escape(id)}"]`)?.textContent?.trim();
    if (l) parts.push(l);
  }
  const wrap = el.closest('label')?.textContent?.trim();
  if (wrap && !parts.includes(wrap)) parts.push(wrap);
  const aria = el.getAttribute('aria-label')?.trim();
  if (aria) parts.push(aria);
  const by = el.getAttribute('aria-labelledby');
  if (by) {
    for (const r of by.split(/\s+/)) {
      const t = document.getElementById(r)?.textContent?.trim();
      if (t) parts.push(t);
    }
  }
  if ((el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && el.placeholder) {
    parts.push(`(${el.placeholder})`);
  }
  return parts.join(' · ');
}

export function sectionName(el: HTMLElement): string | undefined {
  let p: HTMLElement | null = el.parentElement;
  for (let i = 0; p && i < 6; i++, p = p.parentElement) {
    const h = p.querySelector(':scope > legend, :scope > h1, :scope > h2, :scope > h3, :scope > h4');
    const t = h?.textContent?.trim();
    if (t) return t.slice(0, 120);
  }
  return undefined;
}

export function scanFields(): ScanResult {
  const fields: FieldDescriptor[] = [];
  const els = new Map<string, HTMLElement>();
  const radios = new Map<string, HTMLInputElement[]>();
  const radioGroups = new Set<string>();

  let seq = 0;
  const all = Array.from(document.querySelectorAll<HTMLElement>('input, textarea, select'));

  for (const el of all) {
    if (!visible(el)) continue;
    if (el instanceof HTMLInputElement) {
      const t = (el.type || 'text').toLowerCase();
      if (SKIP_TYPES.has(t)) continue;

      // Group radios by name into a single field.
      if (t === 'radio' && el.name) {
        if (radioGroups.has(el.name)) continue;
        radioGroups.add(el.name);
        const group = all.filter(
          (x): x is HTMLInputElement =>
            x instanceof HTMLInputElement && x.type === 'radio' && x.name === el.name && visible(x),
        );
        const ref = `applier-${seq++}`;
        el.setAttribute('data-applier-ref', ref);
        els.set(ref, el);
        radios.set(ref, group);
        fields.push({
          ref,
          tag: 'input',
          type: 'radio',
          label: labelText(el),
          required: el.required,
          options: group.map((g) => labelText(g)),
          section: sectionName(el),
          name: el.name,
        });
        continue;
      }

      const ref = `applier-${seq++}`;
      el.setAttribute('data-applier-ref', ref);
      els.set(ref, el);
      fields.push({
        ref,
        tag: 'input',
        type: t,
        label: labelText(el),
        placeholder: el.placeholder || undefined,
        required: el.required,
        section: sectionName(el),
        name: el.name || undefined,
      });
    } else if (el instanceof HTMLSelectElement) {
      const ref = `applier-${seq++}`;
      el.setAttribute('data-applier-ref', ref);
      els.set(ref, el);
      fields.push({
        ref,
        tag: 'select',
        type: '',
        label: labelText(el),
        required: el.required,
        options: Array.from(el.options)
          .map((o) => o.text.trim())
          .filter((t) => t && !/^\s*$/.test(t)),
        multiple: el.multiple || undefined,
        section: sectionName(el),
        name: el.name || undefined,
      });
    } else if (el instanceof HTMLTextAreaElement) {
      const ref = `applier-${seq++}`;
      el.setAttribute('data-applier-ref', ref);
      els.set(ref, el);
      fields.push({
        ref,
        tag: 'textarea',
        type: '',
        label: labelText(el),
        placeholder: el.placeholder || undefined,
        required: el.required,
        section: sectionName(el),
        name: el.name || undefined,
      });
    }
  }

  return { fields, els, radios };
}