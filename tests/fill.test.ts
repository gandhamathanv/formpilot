// @vitest-environment happy-dom
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { fillField, setNativeValue, toInputType } from '../src/lib/fill';
import type { FieldDescriptor, AnswerKind } from '../src/types';

// happy-dom has no layout engine — patch visible() checks so detection-filtered
// fields would pass (not used directly here, but keeps the env consistent).
beforeAll(() => {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    width: 100,
    height: 20,
    top: 0,
    left: 0,
    right: 100,
    bottom: 20,
    x: 0,
    y: 0,
    toJSON: () => ({}),
  } as DOMRect);
  vi.spyOn(window, 'getComputedStyle').mockImplementation((el: Element) => {
    const s = (el as HTMLElement).style;
    return {
      visibility: s.visibility || 'visible',
      display: s.display || 'block',
      opacity: s.opacity === '' ? '1' : s.opacity,
    } as CSSStyleDeclaration;
  });
});

function setup(html: string): void {
  document.documentElement.innerHTML = `<head></head><body>${html}</body>`;
}

/** Build a FieldDescriptor with sensible defaults. */
function desc(over: Partial<FieldDescriptor> & { tag: FieldDescriptor['tag']; type: string }): FieldDescriptor {
  return {
    ref: 'r',
    label: '',
    required: false,
    ...over,
  };
}

/** Count input+change events fired on an element. */
function countEvents(el: HTMLElement): { input: number; change: number } {
  const c = { input: 0, change: 0 };
  el.addEventListener('input', () => c.input++);
  el.addEventListener('change', () => c.change++);
  return c;
}

describe('fillField — text-family inputs (setNativeValue)', () => {
  // text-like types accept arbitrary strings; typed inputs sanitize to a valid
  // representation (or '' if invalid), exactly as a real browser does.
  const cases: [string, string, string][] = [
    ['text', 'green-tea', 'green-tea'],
    ['email', 'jane@x.com', 'jane@x.com'],
    ['tel', '+1-555-0100', '+1-555-0100'],
    ['url', 'https://x.com', 'https://x.com'],
    ['password', 's3cret', 's3cret'],
    ['search', 'react', 'react'],
    ['number', '42', '42'],
    ['date', '2026-01-15', '2026-01-15'],
    ['time', '14:30', '14:30'],
    ['datetime-local', '2026-01-15T14:30', '2026-01-15T14:30'],
    ['month', '2026-01', '2026-01'],
    ['week', '2026-W03', '2026-W03'],
    ['color', '#00ff00', '#00ff00'],
  ];
  for (const [type, input, expected] of cases) {
    it(`fills an <input type=${type}> via the native setter and fires input+change`, () => {
      setup(`<input id="i" type="${type}" />`);
      const el = document.getElementById('i') as HTMLInputElement;
      const ev = countEvents(el);
      const ok = fillField(el, desc({ tag: 'input', type }), input);
      expect(ok).toBe(true);
      expect(el.value).toBe(expected);
      expect(ev.input).toBe(1);
      expect(ev.change).toBe(1);
    });
  }

  it('fills a <textarea> and fires input+change', () => {
    setup(`<textarea id="t"></textarea>`);
    const el = document.getElementById('t') as HTMLTextAreaElement;
    const ev = countEvents(el);
    expect(fillField(el, desc({ tag: 'textarea', type: '' }), 'multi\nline')).toBe(true);
    expect(el.value).toBe('multi\nline');
    expect(ev.input).toBe(1);
    expect(ev.change).toBe(1);
  });
});

describe('fillField — single select', () => {
  const HTML = `<select id="s">
    <option value="">Pick…</option>
    <option value="us">United States</option>
    <option value="ca">Canada</option>
    <option value="mx">Mexico</option>
  </select>`;

  it('matches by exact visible text (case-insensitive)', () => {
    setup(HTML);
    const el = document.getElementById('s') as HTMLSelectElement;
    const ev = countEvents(el);
    expect(fillField(el, desc({ tag: 'select', type: '' }), 'canada')).toBe(true);
    expect(el.value).toBe('ca');
    expect(ev.input).toBe(1);
    expect(ev.change).toBe(1);
  });

  it('falls back to a contains match', () => {
    setup(HTML);
    const el = document.getElementById('s') as HTMLSelectElement;
    expect(fillField(el, desc({ tag: 'select', type: '' }), 'Mex')).toBe(true);
    expect(el.value).toBe('mx');
  });

  it('returns false when nothing matches (leaves the value alone)', () => {
    setup(HTML);
    const el = document.getElementById('s') as HTMLSelectElement;
    el.value = 'us';
    const ev = countEvents(el);
    expect(fillField(el, desc({ tag: 'select', type: '' }), 'Atlantis')).toBe(false);
    expect(el.value).toBe('us'); // untouched
    expect(ev.input).toBe(0);
    expect(ev.change).toBe(0);
  });
});

describe('fillField — multi select', () => {
  const HTML = `<select id="s" multiple>
    <option value="ts">TypeScript</option>
    <option value="py">Python</option>
    <option value="go">Go</option>
    <option value="rs">Rust</option>
    <option value="rb">Ruby</option>
  </select>`;

  it('selects several comma-separated values and deselects others', () => {
    setup(HTML);
    const el = document.getElementById('s') as HTMLSelectElement;
    // Pre-select a couple so we can verify deselection.
    (el.options[1] as HTMLOptionElement).selected = true; // Python
    (el.options[4] as HTMLOptionElement).selected = true; // Ruby
    const ev = countEvents(el);
    expect(fillField(el, desc({ tag: 'select', type: '', multiple: true }), 'TypeScript, Go, Rust')).toBe(true);
    const chosen = Array.from(el.selectedOptions).map((o) => o.value);
    expect(chosen).toEqual(['ts', 'go', 'rs']);
    expect(ev.input).toBe(1);
    expect(ev.change).toBe(1);
  });

  it('accepts newline-separated values', () => {
    setup(HTML);
    const el = document.getElementById('s') as HTMLSelectElement;
    expect(fillField(el, desc({ tag: 'select', type: '', multiple: true }), 'Python\nRust')).toBe(true);
    expect(Array.from(el.selectedOptions).map((o) => o.value)).toEqual(['py', 'rs']);
  });

  it('uses contains matching for partial tokens', () => {
    setup(HTML);
    const el = document.getElementById('s') as HTMLSelectElement;
    expect(fillField(el, desc({ tag: 'select', type: '', multiple: true }), 'type, pyth')).toBe(true);
    expect(Array.from(el.selectedOptions).map((o) => o.value)).toEqual(['ts', 'py']);
  });

  it('returns false when no token matches any option', () => {
    setup(HTML);
    const el = document.getElementById('s') as HTMLSelectElement;
    const ev = countEvents(el);
    expect(fillField(el, desc({ tag: 'select', type: '', multiple: true }), 'Cobol, Fortran')).toBe(false);
    expect(Array.from(el.selectedOptions)).toHaveLength(0);
    expect(ev.input).toBe(0);
  });

  it('detects multiple from the element itself when the descriptor omits it', () => {
    setup(HTML);
    const el = document.getElementById('s') as HTMLSelectElement;
    // descriptor.multiple undefined — fill should still use el.multiple.
    expect(fillField(el, desc({ tag: 'select', type: '' }), 'Go, Ruby')).toBe(true);
    expect(Array.from(el.selectedOptions).map((o) => o.value)).toEqual(['go', 'rb']);
  });
});

describe('fillField — radio group', () => {
  const HTML = `<form>
    <label><input type="radio" name="relocate" value="yes" /> Yes</label>
    <label><input type="radio" name="relocate" value="no" /> No</label>
    <label><input type="radio" name="relocate" value="maybe" /> Not sure</label>
  </form>`;

  function radios(): HTMLInputElement[] {
    return Array.from(
      document.querySelectorAll<HTMLInputElement>('input[type=radio][name=relocate]'),
    );
  }

  it('checks the radio whose label contains the value', () => {
    setup(HTML);
    const r = radios();
    const first = r[0]!;
    const second = r[1]!;
    const third = r[2]!;
    const ev = countEvents(third);
    expect(fillField(first, desc({ tag: 'input', type: 'radio' }), 'not sure', radios())).toBe(true);
    expect(third.checked).toBe(true);
    expect(second.checked).toBe(false);
    expect(ev.input).toBe(1);
    expect(ev.change).toBe(1);
  });

  it('falls back to the first radio for a truthy value', () => {
    setup(HTML);
    const first = radios()[0]!;
    expect(fillField(first, desc({ tag: 'input', type: 'radio' }), 'yes', radios())).toBe(true);
    expect(first.checked).toBe(true);
  });

  it('returns false for a falsy value when no label matches', () => {
    setup(HTML);
    const first = radios()[0]!;
    expect(fillField(first, desc({ tag: 'input', type: 'radio' }), 'banana', radios())).toBe(false);
    expect(radios().some((r) => r.checked)).toBe(false);
  });

  it('returns false when the radios array is missing', () => {
    setup(HTML);
    const first = radios()[0]!;
    expect(fillField(first, desc({ tag: 'input', type: 'radio' }), 'yes')).toBe(false);
  });
});

describe('fillField — checkbox', () => {
  it('checks on for yes/true/1/on-like values', () => {
    for (const v of ['yes', 'Yes', 'true', 'TRUE', '1', 'on', 'checked']) {
      setup(`<input id="c" type="checkbox" />`);
      const el = document.getElementById('c') as HTMLInputElement;
      const ev = countEvents(el);
      expect(fillField(el, desc({ tag: 'input', type: 'checkbox' }), v)).toBe(true);
      expect(el.checked).toBe(true);
      expect(ev.input).toBe(1);
      expect(ev.change).toBe(1);
    }
  });

  it('unchecks for no/false/0/off-like values and returns false (nothing written)', () => {
    for (const v of ['no', 'false', '0', 'off', '', 'maybe']) {
      setup(`<input id="c" type="checkbox" checked />`);
      const el = document.getElementById('c') as HTMLInputElement;
      expect(fillField(el, desc({ tag: 'input', type: 'checkbox' }), v)).toBe(false);
      expect(el.checked).toBe(false);
    }
  });
});

describe('fillField — file input', () => {
  it('never fills a file input and returns false', () => {
    setup(`<input id="f" type="file" />`);
    const el = document.getElementById('f') as HTMLInputElement;
    const ev = countEvents(el);
    expect(fillField(el, desc({ tag: 'input', type: 'file' }), '/fake/path.pdf')).toBe(false);
    expect(el.value).toBe('');
    expect(ev.input).toBe(0);
  });
});

describe('setNativeValue', () => {
  it('sets value and fires input+change on an input', () => {
    setup(`<input id="i" />`);
    const el = document.getElementById('i') as HTMLInputElement;
    const ev = countEvents(el);
    setNativeValue(el, 'hello');
    expect(el.value).toBe('hello');
    expect(ev.input).toBe(1);
    expect(ev.change).toBe(1);
  });
});

describe('toInputType', () => {
  const cases: [AnswerKind, string][] = [
    ['number', 'number'],
    ['date', 'date'],
    ['email', 'email'],
    ['url', 'url'],
    ['tel', 'tel'],
    ['text', 'text'],
    ['longText', 'text'],
    ['boolean', 'text'],
    ['select', 'text'],
  ];
  for (const [kind, expected] of cases) {
    it(`maps ${kind} -> ${expected}`, () => {
      expect(toInputType(kind)).toBe(expected);
    });
  }
});