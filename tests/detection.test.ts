// @vitest-environment happy-dom
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { scanFields } from '../src/lib/detection';

// happy-dom has no layout engine, so getBoundingClientRect returns zeros and
// getComputedStyle returns '' for unset props (a real browser returns computed
// defaults like opacity:1). Patch both so `visible()` behaves as in a browser:
// inline `display:none`/`visibility:hidden` still reject, defaults pass.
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

const FORM_HTML = `
<form>
  <input type="hidden" name="csrf" value="x" />
  <section>
    <h3>Personal Information</h3>
    <label for="first">First Name</label><input id="first" name="first_name" type="text" required />
    <label for="last">Last Name</label><input id="last" name="last_name" type="text" />
    <label for="email">Email address</label><input id="email" name="email" type="email" required />
  </section>
  <fieldset>
    <legend>Additional Information</legend>
    <p>How many years have you used this product?</p>
    <input type="number" name="years_using_tool" aria-label="years using the tool" />
    <p>Are you willing to relocate?</p>
    <label><input type="radio" name="relocate" value="yes" /> Yes</label>
    <label><input type="radio" name="relocate" value="no" /> No</label>
    <label for="attachment">Attachment</label><input id="attachment" name="attachment" type="file" />
  </fieldset>
  <label for="comments">Comments</label>
  <textarea id="comments" name="comments" placeholder="Tell us why..."></textarea>
  <label for="source">How did you hear about us?</label>
  <select id="source" name="source">
    <option value="">Select an option</option>
    <option>Search engine</option>
    <option>Referral</option>
  </select>
  <input type="password" name="pw" />
  <input type="submit" value="Submit" />
  <div hidden><input type="text" name="honeypot" /></div>
</form>`;

function setup(html: string): void {
  document.documentElement.innerHTML = `<head></head><body>${html}</body>`;
}

describe('scanFields (field detection)', () => {
  it('finds exactly the fillable, visible fields', () => {
    setup(FORM_HTML);
    const { fields } = scanFields();
    const summary = fields.map((f) => `${f.tag}:${f.type || f.tag}(${f.name})`);
    expect(summary).toEqual([
      'input:text(first_name)',
      'input:text(last_name)',
      'input:email(email)',
      'input:number(years_using_tool)',
      'input:radio(relocate)',
      'input:file(attachment)',
      'textarea:textarea(comments)',
      'select:select(source)',
    ]);
  });

  it('skips hidden, password, submit, and [hidden]-ancestor inputs', () => {
    setup(FORM_HTML);
    const names = scanFields().fields.map((f) => f.name);
    expect(names).not.toContain('csrf');
    expect(names).not.toContain('pw');
    expect(names).not.toContain('honeypot');
  });

  it('groups radios by name into a single field with all options', () => {
    setup(FORM_HTML);
    const { fields, radios } = scanFields();
    const radio = fields.find((f) => f.type === 'radio')!;
    expect(radio.name).toBe('relocate');
    expect(radio.options).toEqual(['Yes', 'No']);
    const group = radios.get(radio.ref)!;
    expect(group).toHaveLength(2);
    expect(group.every((r) => r.type === 'radio' && r.name === 'relocate')).toBe(true);
    // Only one field for the whole group.
    expect(fields.filter((f) => f.type === 'radio')).toHaveLength(1);
  });

  it('captures select options and label text', () => {
    setup(FORM_HTML);
    const { fields } = scanFields();
    const sel = fields.find((f) => f.tag === 'select')!;
    expect(sel.options).toEqual(['Select an option', 'Search engine', 'Referral']);
    const first = fields.find((f) => f.name === 'first_name')!;
    expect(first.label).toContain('First Name');
  });

  it('detects fieldset section names', () => {
    setup(FORM_HTML);
    const { fields } = scanFields();
    const tool = fields.find((f) => f.name === 'years_using_tool')!;
    expect(tool.section).toBe('Additional Information');
    const attachment = fields.find((f) => f.type === 'file')!;
    expect(attachment.section).toBe('Additional Information');
  });

  it('tags file inputs as scanned type file (background marks them manual)', () => {
    setup(FORM_HTML);
    const { fields } = scanFields();
    const f = fields.find((f) => f.type === 'file')!;
    expect(f.tag).toBe('input');
    expect(f.type).toBe('file');
  });

  it('assigns a unique ref and data-applier-ref to each element', () => {
    setup(FORM_HTML);
    const { fields, els } = scanFields();
    const refs = fields.map((f) => f.ref);
    expect(new Set(refs).size).toBe(refs.length);
    for (const f of fields) {
      expect(els.has(f.ref)).toBe(true);
      const el = els.get(f.ref)!;
      expect(el.getAttribute('data-applier-ref')).toBe(f.ref);
    }
  });
});

describe('scanFields — extra input types', () => {
  it('detects a single checkbox as its own boolean field', () => {
    setup(`<label><input id="tos" type="checkbox" name="tos" /> I agree</label>`);
    const { fields } = scanFields();
    expect(fields).toHaveLength(1);
    const c = fields[0]!;
    expect(c.tag).toBe('input');
    expect(c.type).toBe('checkbox');
    expect(c.name).toBe('tos');
  });

  it('keeps multiple checkboxes with the same name as SEPARATE fields (not grouped like radios)', () => {
    setup(`<form>
      <label><input type="checkbox" name="days" value="mon" /> Mon</label>
      <label><input type="checkbox" name="days" value="tue" /> Tue</label>
      <label><input type="checkbox" name="days" value="wed" /> Wed</label>
    </form>`);
    const { fields } = scanFields();
    expect(fields).toHaveLength(3);
    expect(fields.every((f) => f.type === 'checkbox')).toBe(true);
    expect(fields.every((f) => f.name === 'days')).toBe(true);
  });

  it('detects a multi-select and sets multiple:true with all options', () => {
    setup(`<select id="skills" multiple name="skills">
      <option value="ts">TypeScript</option>
      <option value="py">Python</option>
      <option value="go">Go</option>
    </select>`);
    const { fields } = scanFields();
    const sel = fields.find((f) => f.tag === 'select')!;
    expect(sel.multiple).toBe(true);
    expect(sel.options).toEqual(['TypeScript', 'Python', 'Go']);
  });

  it('single select has multiple undefined', () => {
    setup(`<select id="country"><option>US</option><option>CA</option></select>`);
    const { fields } = scanFields();
    expect(fields[0]!.multiple).toBeUndefined();
  });

  for (const type of ['date', 'tel', 'url', 'time', 'datetime-local', 'month', 'week', 'color', 'range', 'search']) {
    it(`detects <input type=${type}> with that type`, () => {
      setup(`<input id="i" type="${type}" />`);
      const { fields } = scanFields();
      expect(fields).toHaveLength(1);
      expect(fields[0]!.tag).toBe('input');
      expect(fields[0]!.type).toBe(type);
    });
  }

  it('groups radios by name even when separated by other markup', () => {
    setup(`<form>
      <fieldset><legend>Availability</legend>
        <label><input type="radio" name="start" value="asap" /> ASAP</label>
      </fieldset>
      <div><label><input type="radio" name="start" value="1m" /> 1 month</label></div>
    </form>`);
    const { fields } = scanFields();
    const radios = fields.filter((f) => f.type === 'radio');
    expect(radios).toHaveLength(1);
    expect(radios[0]!.options).toEqual(['ASAP', '1 month']);
  });
});