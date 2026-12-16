import { browser } from 'wxt/browser';
import type { FieldDescriptor, PlannedField } from '../types';
import { sendMsg } from '../lib/msg';
import { scanFields, type ScanResult } from '../lib/detection';
import { fillField, toInputType } from '../lib/fill';

/**
 * Content script. Runs in EVERY frame (allFrames: true) so it can see forms
 * inside cross-origin iframes (embedded form widgets, etc).
 *
 * - ALL frames are passive **workers**: they answer `applier:frameScan`
 *   (return their fields) and `applier:frameFill` (fill by ref).
 * - The TOP frame is additionally the **orchestrator**: it owns the ⚡ pill,
 *   the review panel, and triggers a tab-wide scan+plan. Rendering the panel
 *   in the top frame keeps it correctly positioned even inside a tall,
 *   non-scrolling embed iframe (where a fixed element pinned to the iframe's
 *   own box would land off-screen).
 */
export default defineContentScript({
  matches: ['http://*/*', 'https://*/*'],
  runAt: 'document_idle',
  allFrames: true,
  main() {
    const isTop = window.self === window.top;

    let pill: HTMLButtonElement | null = null;
    let running = false;

    const mountPill = () => {
      if (pill || document.getElementById('applier-pill')) return;
      pill = document.createElement('button');
      pill.id = 'applier-pill';
      pill.type = 'button';
      pill.textContent = '⚡ FormPilot';
      pill.title = 'Scan and fill this form';
      Object.assign(pill.style, pillStyle);
      pill.addEventListener('click', () => void run());
      document.documentElement.appendChild(pill);
    };

    const run = async () => {
      if (!isTop || running) return;
      running = true;
      try {
        mountPill();
        if (pill) pill.textContent = '⚡ Working…';
        const res = await sendMsg<
          { plan: PlannedField[]; fields: FieldDescriptor[] } & { ok: true }
        >({ type: 'applier:planTab' });
        if (!res.fields.length) {
          toast('FormPilot saw no form fields on this page (or its iframes).');
          return;
        }
        renderPlan(res.fields, res.plan);
      } catch (e) {
        toast(`FormPilot: ${String((e as Error)?.message ?? e)}`);
      } finally {
        running = false;
        if (pill) pill.textContent = '⚡ FormPilot';
      }
    };

    // Every frame listens for background-driven worker calls + the popup run.
    browser.runtime.onMessage.addListener(
      (msg: unknown, _sender, sendResponse: (r: unknown) => void) => {
        const type = (msg as { type?: string })?.type;
        if (type === 'applier:frameScan') {
          sendResponse({ ok: true, fields: scanFields().fields });
          return;
        }
        if (type === 'applier:frameFill') {
          const items = (msg as { items: { ref: string; answer: string }[] }).items;
          sendResponse({ ok: true, filled: fillByRefs(items) });
          return;
        }
        if (type === 'applier:run') {
          // Only the top frame orchestrates; children acknowledge and bow out.
          if (isTop) {
            run()
              .then(() => sendResponse({ ok: true }))
              .catch((e) =>
                sendResponse({ ok: false, error: String((e as Error)?.message ?? e) }),
              );
            return true; // async
          }
          sendResponse({ ok: true });
        }
      },
    );

    // The pill + panel live only in the top frame.
    if (isTop) mountPill();
  },
});

// -------------------------------------------------------------- fill (worker)

/**
 * Worker-side fill: re-scan this frame's DOM (refs are stable per document
 * order), fill every ref we have an answer for. Returns how many filled.
 */
function fillByRefs(items: { ref: string; answer: string }[]): number {
  const scan = scanFields();
  let filled = 0;
  for (const it of items) {
    const desc = scan.fields.find((d) => d.ref === it.ref);
    const el = scan.els.get(it.ref);
    if (!desc || !el) continue;
    if (fillField(el, desc, it.answer, scan.radios.get(it.ref))) filled++;
  }
  return filled;
}

// -------------------------------------------------------------- review panel (top frame)

/** Strip the `f12:` frame prefix the background added → { frameId, ref }. */
function parseFrameRef(ref: string): { frameId: number; ref: string } | null {
  const m = /^f(\d+):(.+)$/.exec(ref);
  return m ? { frameId: Number(m[1]), ref: m[2] as string } : null;
}

function renderPlan(fields: FieldDescriptor[], plan: PlannedField[]): void {
  document.getElementById('applier-panel-host')?.remove();
  const host = document.createElement('div');
  host.id = 'applier-panel-host';
  host.style.cssText =
    'all:initial;position:fixed;z-index:2147483647;top:0;right:0;width:100%;height:100%;';
  const shadow = host.attachShadow({ mode: 'open' });
  shadow.innerHTML = `
    <style>${panelCSS}</style>
    <div class="scrim"></div>
    <div class="panel" role="dialog" aria-label="FormPilot review">
      <header>
        <strong>FormPilot</strong>
        <span class="muted">${plan.length} field${plan.length === 1 ? '' : 's'}</span>
        <button class="x" title="Close">✕</button>
      </header>
      <div class="body"></div>
      <footer>
        <span class="muted legend"><b style="color:#2d7d46">■</b> memory<b style="color:#1f6feb">■</b> AI<b style="color:#9a6700">■</b> ask me</span>
        <span class="grow"></span>
        <button class="btn ghost cancel">Cancel</button>
        <button class="btn primary apply">Fill form</button>
      </footer>
    </div>`;

  const body = shadow.querySelector<HTMLDivElement>('.body')!;
  const manualRows: {
    f: PlannedField;
    input: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
  }[] = [];

  for (const f of plan) {
    const desc = fields.find((d) => d.ref === f.ref);
    const row = document.createElement('div');
    row.className = 'row';
    const label = document.createElement('label');
    label.textContent = desc?.label || f.questionDisplay;
    const badge = document.createElement('span');
    badge.className = `badge ${f.isManual ? 'manual' : f.source ?? 'ask'}`;
    badge.textContent = f.isManual ? 'manual' : f.source === 'memory' ? 'memory' : f.source === 'ai' ? 'AI' : 'ask me';
    row.append(label, badge);

    if (f.needsUser) {
      let input: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
      if (f.answerKind === 'boolean' && desc?.tag !== 'select') {
        input = document.createElement('input');
        input.type = 'text';
        input.placeholder = f.answer ?? 'Yes / No';
      } else if (f.answerKind === 'longText') {
        input = document.createElement('textarea');
        input.placeholder = f.answer ?? '';
      } else if (f.answerKind === 'select') {
        input = document.createElement('select');
        const opts = desc?.options ?? [];
        const blank = document.createElement('option');
        blank.value = '';
        blank.textContent = '— pick —';
        input.append(blank);
        for (const o of opts) {
          const op = document.createElement('option');
          op.value = o;
          op.textContent = o;
          input.append(op);
        }
        if (f.answer) input.value = f.answer;
      } else {
        input = document.createElement('input');
        input.type = toInputType(f.answerKind);
        input.placeholder = f.answer ?? '';
      }
      input.className = 'field';
      if (f.answer) (input as HTMLInputElement).value = f.answer;
      row.append(input);
      manualRows.push({ f, input });
    } else {
      const preview = document.createElement('div');
      preview.className = 'preview';
      preview.textContent = f.answer ?? '';
      row.append(preview);
    }
    body.append(row);
  }

  const close = () => host.remove();
  shadow.querySelector('.x')!.addEventListener('click', close);
  shadow.querySelector('.cancel')!.addEventListener('click', close);

  shadow.querySelector('.apply')!.addEventListener('click', async () => {
    // Collect user-typed/corrected answers for learning.
    const learned: { question: string; questionDisplay: string; answer: string }[] = [];
    for (const { f, input } of manualRows) {
      const val = (input as HTMLInputElement).value.trim();
      if (val && val !== f.answer) {
        learned.push({ question: f.question, questionDisplay: f.questionDisplay, answer: val });
        f.answer = val;
      }
    }

    // Fan every auto + confirmed value out to the frame that owns each ref.
    const items: { frameId: number; ref: string; answer: string }[] = [];
    for (const f of plan) {
      if (f.isManual || !f.answer) continue;
      const parsed = parseFrameRef(f.ref);
      if (parsed) items.push({ frameId: parsed.frameId, ref: parsed.ref, answer: f.answer });
    }

    let filled = 0;
    try {
      const res = await sendMsg<{ filled: number } & { ok: true }>({
        type: 'applier:fillFrames',
        items,
      });
      filled = res.filled;
    } catch (e) {
      toast(`FormPilot fill failed: ${String((e as Error)?.message ?? e)}`);
      return;
    }

    if (learned.length) {
      try {
        await sendMsg({ type: 'applier:saveAnswers', items: learned });
      } catch {
        /* best-effort save */
      }
    }
    close();
    toast(
      `FormPilot filled ${filled} field${filled === 1 ? '' : 's'}${learned.length ? ` · learned ${learned.length}` : ''}`,
    );
  });

  document.documentElement.append(host);
}

// -------------------------------------------------------------- chrome

const pillStyle: Partial<CSSStyleDeclaration> = {
  position: 'fixed',
  bottom: '20px',
  right: '20px',
  zIndex: '2147483646',
  padding: '10px 14px',
  borderRadius: '999px',
  border: 'none',
  background: '#111827',
  color: '#fff',
  font: '600 13px system-ui, sans-serif',
  cursor: 'pointer',
  boxShadow: '0 6px 20px rgba(0,0,0,.25)',
};

let toastTimer: number | undefined;
function toast(text: string): void {
  let t = document.getElementById('applier-toast') as HTMLDivElement | null;
  if (!t) {
    t = document.createElement('div');
    t.id = 'applier-toast';
    Object.assign(t.style, {
      position: 'fixed',
      bottom: '20px',
      left: '50%',
      transform: 'translateX(-50%)',
      zIndex: '2147483647',
      padding: '10px 16px',
      borderRadius: '8px',
      background: '#111827',
      color: '#fff',
      font: '13px system-ui, sans-serif',
      boxShadow: '0 6px 20px rgba(0,0,0,.25)',
    } as Partial<CSSStyleDeclaration>);
    document.documentElement.append(t);
  }
  t.textContent = text;
  t.style.opacity = '1';
  const tt = t;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => {
    tt.style.transition = 'opacity .4s';
    tt.style.opacity = '0';
  }, 3500);
}

const panelCSS = `
  .scrim{position:fixed;inset:0;background:rgba(15,23,42,.45)}
  .panel{position:fixed;top:50%;right:24px;transform:translateY(-50%);width:min(440px,94vw);max-height:86vh;
    display:flex;flex-direction:column;background:#fff;border-radius:14px;box-shadow:0 24px 60px rgba(0,0,0,.3);
    font:14px system-ui,-apple-system,sans-serif;color:#0f172a}
  header{display:flex;align-items:center;gap:8px;padding:14px 16px;border-bottom:1px solid #e5e7eb}
  header strong{font-size:15px}.muted{color:#6b7280;font-size:12px}
  .x{margin-left:auto;border:none;background:transparent;font-size:16px;cursor:pointer;color:#6b7280}
  .body{overflow:auto;padding:8px 8px 8px 0}
  .row{display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:8px 16px;border-bottom:1px solid #f1f5f9}
  .row label{flex:1 1 200px;font-size:13px;line-height:1.3}
  .badge{font-size:10px;font-weight:600;text-transform:uppercase;padding:2px 7px;border-radius:999px;letter-spacing:.03em}
  .badge.memory{background:#dcfce7;color:#166534}
  .badge.ai{background:#dbeafe;color:#1e40af}
  .badge.ask,.badge.manual{background:#fef3c7;color:#92400e}
  .field{flex:1 1 200px;padding:7px 9px;border:1px solid #d1d5db;border-radius:7px;font:inherit;font-size:13px;background:#fff}
  .field:focus{outline:none;border-color:#2563eb;box-shadow:0 0 0 3px rgba(37,99,235,.15)}
  .preview{flex:1 1 200px;font-size:13px;color:#475569;background:#f8fafc;border-radius:7px;padding:7px 9px;line-height:1.35;
    max-height:90px;overflow:auto;white-space:pre-wrap}
  footer{display:flex;align-items:center;gap:8px;padding:12px 16px;border-top:1px solid #e5e7eb}
  .grow{flex:1}.legend{display:flex;gap:10px}.legend b{margin:0 3px 0 4px}
  .btn{border:none;padding:8px 14px;border-radius:8px;font:600 13px system-ui;cursor:pointer}
  .btn.ghost{background:#f1f5f9;color:#334155}.btn.primary{background:#111827;color:#fff}
  .btn.primary:hover{background:#000}.btn.ghost:hover{background:#e2e8f0}
`;