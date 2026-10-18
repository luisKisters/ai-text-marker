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
    description:
      'Highlights page text with a high AI-likeness score. A small detector runs locally in your browser. No network calls.',
    permissions: ['storage', 'offscreen', 'sidePanel'],
    content_security_policy: {
      extension_pages: "script-src 'self' 'wasm-unsafe-eval'; object-src 'self'",
    },
    action: { default_title: 'AI Text Marker' },
  },
});
