// Monaco owns the two editable models, alignment, navigation and visual hunks.
// The Rust engine independently counts changed lines after typing settles.
window.DiffUI = (() => {
  const sides = ['left', 'right'];
  const panes = {}, models = {}, records = [];
  const defaults = {
    lines:false, inline:false, wrap:false, bold:false, trim:false, paste:false,
    font:'Menlo', size:12, spacing:0
  };
  const prefs={...defaults};
  let diff, count=0, revision=0, statsTimer, lastSide='left';

  function editorOptions() {
    return {
      lineNumbers:prefs.lines?'on':'off', lineNumbersMinChars:3,
      renderSideBySide:!prefs.inline, ignoreTrimWhitespace:prefs.trim,
      wordWrap:prefs.wrap?'on':'off', diffWordWrap:prefs.wrap?'on':'off',
      fontFamily:prefs.font+', Menlo, monospace', fontSize:prefs.size,
      fontWeight:prefs.bold?'bold':'normal', letterSpacing:prefs.spacing,
      lineHeight:Math.round(prefs.size*1.5)
    };
  }
  function applyTheme() {
    monaco.editor.setTheme($('dTheme').value || 'trio-paper');
  }
  function refreshCount() {
    const hunks=diff.getLineChanges();
    if(!hunks) return;
    count=hunks.length;
    $('dCount').textContent=count+'处差异';
    $('dCount').toggleAttribute('data-same',!count);
    $('previous').disabled=$('next').disabled=!count;
  }
  function scheduleStats() {
    const version=++revision;
    clearTimeout(statsTimer);
    $('dCount').title='正在统计变更行…';
    statsTimer=setTimeout(async()=>{
      const output=$('dCount');
      if(sides.some(side=>models[side].getLineCount()>10000 || models[side].getValueLength()>2097152)) {
        output.title='大文本仅显示编辑器差异块，行统计每侧限 2 MiB、10,000 行';
        return;
      }
      const input=side=>prefs.trim?models[side].getLinesContent().map(s=>s.trim()).join('\n'):get(side);
      const result=await call('diff',{left:input('left'),right:input('right'),space:false,case:false});
      if(version!==revision) return;
      output.title=result.ok?
        '新增 '+result.added+' 行 · 删除 '+result.removed+' 行 · 修改 '+result.modified+' 行':
        '行统计不可用 · '+result.error;
    },350);
  }
  function init() {
    if(diff) return;
    const languages=monaco.languages.getLanguages().map(x=>x.id);
    for(const lang of ['plaintext', ...languages.filter(x=>x!=='plaintext').sort()]) {
      $('dLanguage').add(new Option(lang, lang));
    }
    monaco.editor.defineTheme('trio-paper',{
      base:'vs', inherit:true, rules:[],
      colors:{
        'diffEditor.insertedLineBackground':'#9bbb5230',
        'diffEditor.insertedTextBackground':'#9bbb5250',
        'diffEditor.removedLineBackground':'#ff646428',
        'diffEditor.removedTextBackground':'#ff646450',
        'diffEditor.diagonalFill':'#d5d5d5',
        'editor.background':'#ffffff', 'editor.foreground':'#000000'
      }
    });
    diff=monaco.editor.createDiffEditor($('dEditor'),{
      ...editorOptions(), automaticLayout:true, originalEditable:true, readOnly:false,
      renderIndicators:true, renderOverviewRuler:true, renderMarginRevertIcon:true,
      renderGutterMenu:true, useInlineViewWhenSpaceIsLimited:false,
      minimap:{enabled:false}, folding:false, glyphMargin:false,
      lineDecorationsWidth:10, scrollBeyondLastLine:false, quickSuggestions:false,
      unicodeHighlight:{nonBasicASCII:false,ambiguousCharacters:false},
      bracketPairColorization:{enabled:false}, matchBrackets:'always',
      renderWhitespace:'none', renderLineHighlight:'line', overviewRulerBorder:true,
      originalAriaLabel:'左侧原文', modifiedAriaLabel:'右侧修改文本'
    });
    models.left=monaco.editor.createModel('','plaintext');
    models.right=monaco.editor.createModel('','plaintext');
    panes.left=diff.getOriginalEditor();
    panes.right=diff.getModifiedEditor();
    diff.onDidUpdateDiff(refreshCount);
    diff.setModel({original:models.left,modified:models.right});
    for(const side of sides) {
      models[side].onDidChangeContent(scheduleStats);
      panes[side].onDidFocusEditorText(()=>lastSide=side);
      panes[side].onDidPaste(()=>{
        if(prefs.paste && /^[\s]*[\[{]/.test(get(side))) format([side]);
      });
    }
    $('dTheme').onchange=()=>{ applyTheme(); panes[lastSide].focus(); };
    $('dLanguage').onchange=()=>{
      for(const side of sides) monaco.editor.setModelLanguage(models[side],$('dLanguage').value);
      panes[lastSide].focus();
    };
    click('previous',()=>next(-1));
    click('next',()=>next());
    click('jsonBoth',()=>format(sides));
    click('dClear',()=>{
      for(const side of sides) set(side,'');
      focus();
    });
    initSettings();
    click('dHistory',history);
    window.addEventListener('keydown',shortcuts,true);
    refreshCount();
  }
  function shortcuts(e) {
    if($('diff').hidden || e.isComposing || $('modal').open || $('menu')?.hidden===false) return;
    if($('dDrawer').open) {
      // Dismiss only the drawer. The shell also binds Escape to the launcher.
      if(e.key==='Escape') {
        e.preventDefault();
        e.stopPropagation();
        $('dDrawer').close();
      }
      return;
    }
    if(e.altKey || e.metaKey) return;
    const key=/^Key[A-Z]$/.test(e.code)?e.code.slice(-1).toLowerCase():e.key.toLowerCase();
    let button;
    if(e.ctrlKey && e.shiftKey) {
      if(key==='d') button='dClear';
      if(key==='e') button='jsonBoth';
    } else if(e.ctrlKey) {
      if(key==='s') button='dHistory';
      if(key==='arrowleft') button='previous';
      if(key==='arrowright') button='next';
    } else if(key==='f7') button=e.shiftKey?'previous':'next';
    if(!button) return;
    e.preventDefault();
    e.stopPropagation();
    if(!e.repeat || button==='previous' || button==='next') $(button).click();
  }
  function focus() {
    init();
    applyTheme();
    diff.layout();
    lastSide=prefs.inline || get('left')&&!get('right')?'right':'left';
    panes[lastSide].focus();
  }
  function get(side) {
    return models[side]?.getValue() ?? '';
  }
  function set(side, text) {
    init();
    if(get(side)===text) return;
    // Replace via the edit stack so clear, format and restore can be undone.
    const model=models[side];
    model.pushStackElement();
    model.pushEditOperations([], [{range:model.getFullModelRange(),text}], ()=>null);
    model.pushStackElement();
    panes[side].setPosition({lineNumber:1,column:1});
    panes[side].setScrollPosition({scrollTop:0,scrollLeft:0});
  }
  function next(direction=1) {
    if(!count) return;
    panes.right.focus();
    diff.goToDiff(direction<0?'previous':'next');
  }
  async function format(targets) {
    const inputs=targets.filter(side=>get(side).trim()).map(side=>({
      side, input:get(side), version:models[side].getVersionId()
    }));
    if(!inputs.length) return notify('请先粘贴 JSON');
    const results=await Promise.all(inputs.map(({input})=>call('json',{input,indent:4,sort:true})));
    if(inputs.some(x=>models[x.side].getVersionId()!==x.version)) return;
    const bad=results.findIndex(x=>!x.ok);
    if(bad!==-1) {
      const res=results[bad];
      return notify((inputs[bad].side==='left'?'左侧':'右侧')+
        (res.line?'第 '+res.line+' 行':'')+' · '+res.error);
    }
    inputs.forEach((x,i)=>set(x.side,results[i].pretty));
  }
  function initSettings() {
    const drawer=$('dDrawer');
    const switches=['lines','inline','wrap','bold','trim','paste'];
    const numbers={size:$('dSize'),spacing:$('dSpacing')};
    function sync() {
      for(const key of switches) $('d-'+key).checked=prefs[key];
      $('dFont').value=prefs.font;
      for(const [key,input] of Object.entries(numbers)) {
        input.value=String(prefs[key]);
        input.previousElementSibling.disabled=prefs[key]<=Number(input.min);
        input.nextElementSibling.disabled=prefs[key]>=Number(input.max);
      }
    }
    function apply() {
      for(const key of switches) prefs[key]=$('d-'+key).checked;
      prefs.font=$('dFont').value;
      for(const [key,input] of Object.entries(numbers)) {
        if(input.validity.valid) prefs[key]=input.valueAsNumber;
      }
      sync();
      diff.updateOptions(editorOptions());
      scheduleStats();
    }
    drawer.addEventListener('change',apply);
    for(const button of drawer.querySelectorAll('[data-step]')) {
      button.onclick=()=>{
        const input=button.parentElement.querySelector('input');
        if(button.dataset.step==='1') input.stepUp();
        else input.stepDown();
        apply();
      };
    }
    click('dReset',()=>{
      Object.assign(prefs,defaults);
      sync();
      apply();
    });
    click('dOptions',()=>{ sync(); drawer.showModal(); });
    for(const id of ['dDone','dDismiss']) click(id,()=>drawer.close());
    drawer.addEventListener('click',e=>{
      if(e.target===drawer && e.clientX<drawer.getBoundingClientRect().left) drawer.close();
    });
    drawer.addEventListener('close',()=>{
      if(!$('diff').hidden && !$('modal').open) panes[prefs.inline?'right':lastSide].focus();
    });
    // A global tool shortcut can switch pages while this modal is still open.
    new MutationObserver(()=>{
      if($('diff').hidden && drawer.open) drawer.close();
    }).observe($('diff'),{attributes:true,attributeFilter:['hidden']});
  }
  // Sessions are explicitly added, bounded in memory, and never written to disk.
  function history() {
    const title=text=>escapeHTML([...text.slice(0,96).trim().replace(/\s+/g,' ')].slice(0,12).join('')||'空');
    dialog('历史记录', '<p>仅保留本次运行中手动添加的对比，最多 10 组或 8 MiB。</p>'+
      '<div id="dSessions"></div><div class="actions"><button id="dForget">清除记录</button>'+
      '<button class="primary" id="dAdd">添加记录</button></div>');
    function paint() {
      $('dSessions').innerHTML=records.map((entry,i)=>
        '<div class="setting"><div class="fill">'+title(entry.left)+' → '+title(entry.right)+
        '<small>'+entry.time+'</small></div><button id="dOpen'+i+'">恢复</button></div>').join('')||
        '<div class="setting">暂无记录</div>';
      $('dForget').disabled=!records.length;
      records.forEach((entry,i)=>click('dOpen'+i,()=>{
        $('modal').close();
        const restore=()=>{
          for(const side of sides) set(side,entry[side]);
          focus();
        };
        if(sides.some(side=>get(side)&&get(side)!==entry[side]))
          confirmAction('恢复对比','将替换当前两侧文本。','恢复',restore);
        else restore();
      }));
    }
    click('dAdd',()=>{
      const left=get('left'),right=get('right');
      if(!left&&!right) return;
      const encoder=new TextEncoder(), limit=8*1024*1024;
      const size=encoder.encode(left).length+encoder.encode(right).length;
      if(size>limit) {
        $('modal').close();
        return notify('两侧文本合计超过 8 MiB，未添加记录');
      }
      const duplicate=records.findIndex(x=>x.left===left && x.right===right);
      if(duplicate!==-1) records.splice(duplicate,1);
      records.unshift({left,right,time:new Date().toLocaleTimeString('zh-CN'),size});
      while(records.length>10||records.reduce((sum,x)=>sum+x.size,0)>limit) records.pop();
      paint();
    });
    $('dAdd').disabled=!get('left')&&!get('right');
    click('dForget',()=>{
      $('modal').close();
      confirmAction('清除历史记录','将清除本次运行中保存的对比记录。当前编辑内容会保留。','清除',()=>{
        records.length=0;
      },true);
    });
    paint();
  }
  return {init, focus, get, set, count:()=>count, next};
})();
