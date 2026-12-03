// Run from the repository root after installing frontend dependencies and esbuild.
const path = require('node:path');
const esbuild = require(process.env.ESTIMATOR_ESBUILD || 'esbuild');
const root = path.join(__dirname, '..');
esbuild.build({
  absWorkingDir: root,
  entryPoints: ['frontend/streamlit/entry.tsx'],
  outdir: 'streamlit_ui',
  bundle: true,
  minify: true,
  jsx: 'automatic',
  target: 'es2022',
  define: {'process.env.NODE_ENV': '"production"'},
  plugins: [{
    name: 'streamlit-link',
    setup(build) {
      build.onResolve({filter: /^next\/link$/}, () => ({path: path.join(root, 'frontend/streamlit/link.tsx')}));
    },
  }],
}).catch(() => process.exit(1));
