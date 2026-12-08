// Bundles the SHIPPED desktop/plugin.js into real Hermes Desktop components + compiled CSS.
// HERMES_DESKTOP_DIR overrides the Desktop checkout (default: the local Hermes install).
import { build } from 'esbuild'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '..', '..')
const DESK =
  process.env.HERMES_DESKTOP_DIR ||
  path.join(process.env.LOCALAPPDATA || '', 'hermes', 'hermes-agent', 'apps', 'desktop')
// Harness output lives OUTSIDE the plugin tree: `hermes plugins validate` scans every file
// in the plugin directory, and the harness bundle inlines all of Hermes Desktop.
const OUT = process.env.QQ_VISUAL_OUT || path.join(os.tmpdir(), 'hermes-quickquote-visual')
fs.mkdirSync(OUT, { recursive: true })

const res = await build({
  entryPoints: [path.join(HERE, 'app.tsx')],
  bundle: true,
  format: 'esm',
  platform: 'browser',
  jsx: 'automatic',
  outfile: path.join(OUT, 'app.js'),
  nodePaths: [path.join(DESK, 'node_modules')],
  plugins: [
    {
      name: 'exact-i18n-cut',
      setup(b) {
        // Cut ONLY the core i18n React context (config IPC); the rest of @/i18n stays real.
        b.onResolve({ filter: /^\.\/context$/ }, (args) =>
          args.importer.replace(/\\/g, '/').endsWith('/src/i18n/index.ts')
            ? { path: path.join(HERE, 'i18n-stub.ts') }
            : undefined
        )
      }
    }
  ],
  alias: {
    '@hermes/plugin-sdk': path.join(HERE, 'sdk-shim.tsx'),
    'qq-dist': path.join(REPO, 'desktop'),
    '@': path.join(DESK, 'src'),
    '@hermes/shared': path.join(DESK, '../shared/src'),
    react: path.join(DESK, 'node_modules/react'),
    'react-dom': path.join(DESK, 'node_modules/react-dom'),
    nanostores: path.join(DESK, 'node_modules/nanostores'),
    '@nanostores/react': path.join(DESK, 'node_modules/@nanostores/react')
  },
  loader: { '.css': 'empty', '.svg': 'dataurl', '.png': 'dataurl', '.woff2': 'empty' },
  define: {
    'import.meta.env': '{"DEV":false,"PROD":true,"MODE":"production","BASE_URL":"/"}',
    'process.env.NODE_ENV': '"production"'
  },
  logLevel: 'warning',
  metafile: true
})
const inputs = Object.keys(res.metafile.inputs)
const shipped = inputs.some((i) => i.replace(/\\/g, '/').endsWith('desktop/plugin.js'))
console.log('modules', inputs.length, 'shipped plugin.js included:', shipped)
if (!shipped) process.exit(1)

const cssDir = path.join(DESK, 'dist', 'assets').replace(/\\/g, '/')
const css = fs
  .readdirSync(cssDir)
  .filter((f) => f.endsWith('.css'))
  .map((f) => `<link rel="stylesheet" href="file:///${cssDir}/${f}">`)
  .join('\n')
fs.writeFileSync(
  path.join(OUT, 'index.html'),
  `<!doctype html><html lang="en" class="dark"><head><meta charset="utf-8">${css}
<style>html,body,#root{height:100%;margin:0}</style></head><body><div id="root"></div>
<script type="module" src="./app.js"></script></body></html>`
)
console.log('wrote', path.join(OUT, 'index.html'))
