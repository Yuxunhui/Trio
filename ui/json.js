const JsonUI=(()=>{
  let editor, other, revision=0, timer, editing=false;
  const input=$('jsonInput'), panel=$('jsonFilterResult'), filter=$('filterExpr');
  const get=()=>editor?.getValue()||'';
  function init() {
    if(editor) return;
    monaco.editor.defineTheme('trio-json',{base:'vs',inherit:true,rules:[
      {token:'string.key.json',foreground:'A31515'},{token:'string.value.json',foreground:'0451A5'},
      {token:'number.json',foreground:'098658'},{token:'keyword.json',foreground:'0451A5'}
    ],colors:{'editorLineNumber.foreground':'#237893','editor.background':'#ffffff','editor.foreground':'#000000',
      ...Object.fromEntries([1,2,3,4,5,6].map(n=>['editorBracketHighlight.foreground'+n,'#000000']))}});
    const options={language:'json',automaticLayout:true,minimap:{enabled:false},fontSize:12,lineHeight:18,
      fontFamily:'Menlo, monospace',lineNumbersMinChars:5,scrollBeyondLastLine:true,tabSize:4,detectIndentation:false,
      glyphMargin:false,showFoldingControls:'always',folding:true,formatOnType:true,formatOnPaste:false,
      unicodeHighlight:{nonBasicASCII:false,ambiguousCharacters:false},bracketPairColorization:{enabled:false},
      matchBrackets:'always',quickSuggestions:false,renderLineHighlight:'line',stickyScroll:{enabled:false},
      renderWhitespace:'none',links:false,overviewRulerLanes:3};
    editor=monaco.editor.create(input,{...options,ariaLabel:'JSON 编辑器',placeholder:'URL Params、XML、YAML 粘贴自动转为 JSON'});
    other=monaco.editor.create(panel,{...options,ariaLabel:'过滤结果',readOnly:true,wordWrap:'on',
      lineNumbers:'off',folding:false,lineDecorationsWidth:10,renderLineHighlight:'none'});
    editor.onDidChangeModelContent(event=>{
      schedule();
      // WKWebView can deliver a system paste directly to Monaco's text model.
      // Only handle one replacement spanning the full document. Never reformat
      // a selection in the middle, the result of a format, or an undo/redo.
      if(editing||event.isUndoing||event.isRedoing||event.changes.length!==1) return;
      const change=event.changes[0];
      if(change.rangeOffset!==0||change.text.length<2||change.text!==get()) return;
      const version=editor.getModel().getVersionId();
      queueMicrotask(()=>{if(version===editor.getModel().getVersionId()) load(change.text);});
    });
    filter.oninput=schedule;
    // Preserve native editing, selections, indentation and undo for partial pastes.
    input.addEventListener('paste',e=>{
      if(!editor.hasTextFocus()) return;
      const all=editor.getModel().getFullModelRange();
      if(get()&&!editor.getSelection().equalsRange(all)) return;
      const value=e.clipboardData?.getData('text/plain');
      if(value) { e.preventDefault(); e.stopImmediatePropagation(); load(value); }
    },true);
    input.addEventListener('dragover',e=>e.preventDefault(),true);
    input.addEventListener('drop',async e=>{
      const file=e.dataTransfer.files?.[0];
      if(!file) return;
      e.preventDefault();e.stopPropagation();
      if(file.size>2097152) return notify('文件超过 2 MiB');
      await load(await file.text());
    },true);
    for(const id of ['prettify','fold','unfold','uncomment','minify','escape','xml','ts']) {
      $(id).setAttribute('aria-label',$(id).title);
      click(id,()=>action(id));
    }
  }
  function focus() {
    init(); monaco.editor.setTheme('trio-json'); editor.layout(); editor.focus();
    if(!panel.hidden) other.layout();
  }
  function replace(text) {
    editing=true;
    try {
    editor.pushUndoStop();
    editor.executeEdits('trio',[{range:editor.getModel().getFullModelRange(),text,forceMoveMarkers:true}]);
    editor.pushUndoStop();
    const model=editor.getModel(),line=model.getLineCount();
    editor.setPosition({lineNumber:line,column:model.getLineMaxColumn(line)});
    editor.setScrollPosition({scrollTop:0,scrollLeft:0});
    editor.focus();
    } finally {editing=false;}
  }
  function xmlValue(node) {
    const obj=Object.create(null);
    for(const attr of node.attributes) obj['@'+attr.name]=attr.value;
    if(!node.children.length&&!node.attributes.length) return node.textContent;
    for(const child of node.children) {
      const key=child.nodeName, value=xmlValue(child);
      if(Object.hasOwn(obj,key)) obj[key]=[].concat(obj[key],value);
      else obj[key]=value;
    }
    if(!node.children.length&&node.textContent) obj['#text']=node.textContent;
    return obj;
  }
  function asJson(v) {
    if(typeof v==='bigint') return String(v);
    if(Array.isArray(v)) return '['+v.map(asJson).join(',')+']';
    if(v&&typeof v==='object') return '{'+Object.keys(v).map(k=>JSON.stringify(k)+':'+asJson(v[k])).join(',')+'}';
    return JSON.stringify(v);
  }
  async function load(value) {
    init();
    const version=editor.getModel().getVersionId();
    if(new TextEncoder().encode(value).length>2097152) return notify('输入超过 2 MiB');
    let text=value.trim();
    try {
      if(/^(?:[^\s=&]{1,40}=[^&\s]*&)+[^\s=&]{1,40}=[^&\s]*$/.test(text)) {
        const p=await call('convert',{kind:'params',input:text});
        if(p.ok) text=p.output;
      } else if(text.startsWith('<')&&!/<!DOCTYPE/i.test(text)) {
        const doc=new DOMParser().parseFromString(text,'application/xml');
        if(!doc.querySelector('parsererror')) text=asJson({[doc.documentElement.nodeName]:xmlValue(doc.documentElement)});
      } else if(!/^[\[{"]/.test(text)&&/^(?:---\s*\n|- |\S[^:\n]*:\s)/.test(text)) {
        const obj=parseYAML(text);
        if(obj&&typeof obj==='object') text=asJson(obj);
      }
    } catch { text=value; }
    const result=await call('json',{input:text,indent:4});
    if(version!==editor.getModel().getVersionId()) return;
    if(get()!==(result.ok?result.pretty:value)) replace(result.ok?result.pretty:value);
    if(!result.ok) notify(result.error);
  }
  async function action(kind) {
    init();
    if(kind==='clear') { filter.value='';replace('');schedule();return; }
    if(kind==='fold'||kind==='unfold') {
      editor.focus();return editor.getAction(kind==='fold'?'editor.foldAll':'editor.unfoldAll').run();
    }
    const input=get();
    if(!input.trim()) return editor.focus();
    if(['xml','ts','uncomment'].includes(kind)) {
      const res=await call('convert',{input,kind});
      if(!success(res)||get()!==input) return;
      if(kind==='uncomment') return load(res.output);
      return copy(res.output,kind==='ts'?'已复制 TypeScript':'已复制 XML');
    }
    const res=await call('json',{input,indent:4,sort:kind==='sort'});
    if(get()!==input) return;
    if(!res.ok) {
      if(kind==='decode') {
        const q=await call('json',{input:'"'+input.trim()+'"'});
        if(q.ok&&q.decoded!==undefined) return load(q.decoded);
      }
      if(res.line){editor.setPosition({lineNumber:res.line,column:res.column});editor.revealLineInCenter(res.line);}
      return notify(res.error);
    }
    if(kind==='decode') return res.decoded===undefined?notify('请输入转义后的 JSON 字符串'):load(res.decoded);
    if(kind==='minify') return copy(res.compact,'已复制压缩 JSON');
    if(kind==='escape') {
      const esc=await call('escape',{input:res.compact});
      if(success(esc)) return copy(esc.output.slice(1,-1),'已复制压缩转义 JSON');
    } else replace(res.pretty);
  }
  // Parse paths against Rust's lossless tree. Never evaluate pasted text as
  // JavaScript in a web view with access to a native clipboard bridge.
  function path(node,expr) {
    let s=expr.trim().replace(/^this\b/,'');
    while(s) {
      const key=s.match(/^\.([\p{L}_$][\p{L}\d_$]*)/u);
      const idx=s.match(/^\[\s*(\d+|"(?:[^"\\]|\\.)*"|'[^']*')\s*\]/);
      const map=s.match(/^\.map\(\s*([a-zA-Z_$][\w$]*)\s*=>\s*\1((?:\.[\w$]+|\[\d+\])*)\s*\)/);
      if(map) {
        if(node?.kind!=='array') throw Error('map 需要数组');
        node={kind:'array',children:node.children.map(c=>({node:path(c.node,map[2])||{kind:'null',value:'null'}}))};
        s=s.slice(map[0].length); continue;
      }
      const part=idx||key;
      if(!part) throw Error('支持 .key、[0]、.length 和 .map(x=>x.val)');
      const k=part[1][0]==='"'?JSON.parse(part[1]):part[1].replace(/^'|'$/g,'');
      if(k==='length'&&['array','string'].includes(node?.kind))
        node={kind:'number',value:String(node.kind==='array'?node.children.length:JSON.parse(node.value).length)};
      else if(node?.kind==='array') node=node.children[+k]?.node;
      else node=node?.children?.find(c=>c.key===k)?.node;
      s=s.slice(part[0].length);
    }
    return node;
  }
  function encode(n) {
    if(!n.children) return n.value;
    return n.kind==='array'?'['+n.children.map(c=>encode(c.node)).join(',')+']':
      '{'+n.children.map(c=>JSON.stringify(c.key)+':'+encode(c.node)).join(',')+'}';
  }
  function schedule() {
    const v=++revision;
    clearTimeout(timer);
    panel.hidden=!filter.value.trim();
    editor.layout();
    if(panel.hidden) return;
    other.layout();
    timer=setTimeout(async()=>{
      let text;
      try {
        const root=await call('json',{input:get(),indent:4});
        if(!root.ok) throw Error(root.error);
        const node=path(root.tree,filter.value);
        if(node===undefined) text='undefined';
        else {
          const val=node.kind==='string'?JSON.parse(node.value):encode(node);
          const json=await call('json',{input:val,indent:4});
          text=json.ok?json.pretty:val;
        }
      } catch(e) {text=e.message;}
      if(v===revision) other.setValue(text);
    },50);
  }
  return {init,focus,get,load,action,filtered:()=>other?.getValue()};
})();
