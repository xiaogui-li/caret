const esbuild = require('esbuild');
const path = require('path');

esbuild.buildSync({
  entryPoints: [path.join(__dirname, '..', 'src', 'renderer', 'app.js')],
  bundle: true,
  outfile: path.join(__dirname, '..', 'src', 'renderer', 'renderer.js'),
  platform: 'browser',
  format: 'iife',
  target: ['chrome114'],
  minify: false,
  logLevel: 'info'
});
