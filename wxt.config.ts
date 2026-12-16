import { defineConfig } from 'wxt';

// See https://wxt.dev/api/config.html
export default defineConfig({
  srcDir: 'src',
  manifest: {
    name: 'FormPilot',
    description:
      'Smart form auto-filler. Turns your own documents into a facts table, fills web forms from it, asks when unsure, and remembers your answers.',
    permissions: ['storage', 'activeTab', 'scripting', 'webNavigation'],
    host_permissions: [
      // LLM provider endpoints are user-configured at runtime (Options -> Setup),
      // so the extension needs broad HTTPS access. This is a personal-use
      // extension (loaded unpacked), not a Chrome Web Store listing.
      'https://*/*',
      // Local endpoints: Ollama / LM Studio / vLLM.
      'http://localhost/*',
      'http://127.0.0.1/*',
    ],
  },
});
