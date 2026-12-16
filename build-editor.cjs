const fs = require('node:fs');
const path = require('node:path');
const esbuild = require('esbuild');
const root = path.dirname(require.resolve('monaco-editor/package.json'));
const out = path.join(__dirname,'ui/vendor');
fs.mkdirSync(out,{recursive:true});
const options = { bundle:true,minify:true,platform:'browser',format:'iife',target:'safari16',
  legalComments:'inline',nodePaths:[path.dirname(root)],loader:{'.ttf':'dataurl'} };
const worker = p => esbuild.buildSync({...options,entryPoints:[path.join(root,'esm/vs/',p)],write:false}).outputFiles[0].text;
const workerMap = {
  editor:worker('editor/editor.worker.js'),
  json:worker('language/json/json.worker.js')
};
const entry = [
  "import {parse} from 'yaml';globalThis.parseYAML=s=>parse(s,{maxAliasCount:0,intAsBigInt:true});",
  "import * as monaco from 'monaco-editor/esm/vs/editor/edcore.main.js';",
  "import 'monaco-editor/esm/vs/language/json/monaco.contribution.js';",
  "import 'monaco-editor/esm/vs/basic-languages/monaco.contribution.js';",
  "globalThis.monaco=monaco;",
  'const source='+JSON.stringify(workerMap)+';',
  "globalThis.MonacoEnvironment={getWorker(_,label){const url=URL.createObjectURL(new Blob([source[label]||source.editor],{type:'text/javascript'}));const w=new Worker(url,{name:label});setTimeout(()=>URL.revokeObjectURL(url),3000);return w;}};"
].join('\n');
esbuild.buildSync({...options,stdin:{contents:entry,resolveDir:__dirname},outfile:path.join(out,'editor.js')});
for(const filename of ['LICENSE','ThirdPartyNotices.txt']) fs.copyFileSync(path.join(root,filename),path.join(out,filename));
fs.copyFileSync(path.join(path.dirname(require.resolve('yaml/package.json')),'LICENSE'),path.join(out,'YAML-LICENSE'));
