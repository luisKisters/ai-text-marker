import { defineConfig } from 'wxt';

export default defineConfig({
  zip: { artifactTemplate: '{{name}}-{{version}}.zip' },
  vite: () => ({
    plugins: [
      {
        // transformers.js references a 27 MB asyncify WASM and the bundler would emit it.
        // We load our own ort/ files through env.backends.onnx.wasm.wasmPaths instead.
        name: 'drop-bundled-ort-wasm',
        generateBundle(_options, bundle) {
          for (const name of Object.keys(bundle)) {
            if (/ort-wasm.*\.wasm$/.test(name)) delete bundle[name];
          }
        },
      },
    ],
  }),
  manifest: {
    name: 'AI Text Marker',
    description: 'Marks text that reads as AI-generated. The detector runs locally; no page text leaves your browser.',
    homepage_url: 'https://github.com/luisKisters/ai-text-marker',
    icons: { 16: 'icon/16.png', 32: 'icon/32.png', 48: 'icon/48.png', 128: 'icon/128.png' },
    permissions: ['storage', 'offscreen', 'sidePanel'],
    content_security_policy: {
      extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'",
    },
    action: {
      default_title: 'AI Text Marker',
      default_icon: { 16: 'icon/16.png', 32: 'icon/32.png' },
    },
  },
});
