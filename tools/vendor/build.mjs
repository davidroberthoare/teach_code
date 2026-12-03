// One-time vendoring of browser libraries into web/vendor/. Only needed when upgrading them.
import { build } from 'esbuild';
import { copyFileSync } from 'node:fs';
const common = { bundle: true, format: 'esm', minify: true, legalComments: 'eof' };
await build({ ...common, entryPoints: ['tools/vendor/codemirror-entry.js'], outfile: 'web/vendor/codemirror.js' });
// Dockview's ready-made browser file injects its own CSS (the ES module build does not).
copyFileSync('node_modules/dockview-core/dist/dockview-core.min.js', 'web/vendor/dockview.js');
await build({ ...common, stdin: { contents: "export { default } from 'qrcode-generator';", resolveDir: '.' }, outfile: 'web/vendor/qrcode.js' });
await build({ ...common, stdin: { contents: "export { zipSync, unzipSync, strToU8, strFromU8 } from 'fflate';", resolveDir: '.' }, outfile: 'web/vendor/fflate.js' });
