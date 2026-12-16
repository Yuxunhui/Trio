const fs = require('fs');
const read = name => fs.readFileSync('ui/'+name,'utf8');
let html=read('index.html');
for(const name of ['diff','clip']) html=html.replace('<!--'+name.toUpperCase()+'-->',()=>read(name+'.html'));
for(const [key,name] of Object.entries({CLIP_STYLE:'clip.css',DIFF_STYLE:'diff.css',PREFERENCES_STYLE:'preferences.css',MONACO_STYLE:'vendor/editor.css',STYLE:'style.css',MONACO:'vendor/editor.js'})){
  html=html.replace('/*'+key+'*/',()=>read(name));
}
const files=['app','json','diff','clip','preferences','start'];
const js=files.map(name=>read(name+'.js')).join('\n');
html=html.replace('/*SCRIPT*/',()=>js+`
async function smoke() {
  await call('probe.ready');
}
const showProbe=window.trioShow;
window.trioShow=async (name,staging)=>{
  call('probe.enter',{previous:document.body.dataset.page, name});
  await showProbe(name,staging);
  call('probe.painted',{name});
};
`);
fs.writeFileSync('build/ProbeUI.html',html);
