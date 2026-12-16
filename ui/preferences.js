// Shortcut registration and recording are owned by the native window.
// This panel only displays the bindings that macOS actually accepted.
window.Prefs = (() => {
  const modal=$('modal');
  const names=['JSON 编辑器','文本代码对比','剪贴板','工具选框'];
  const symbols=['braces','diff','clip','search'];
  const order=[3,0,1,2];
  const version='0.5.3';
  const periods=new Map([[1,'24 小时'],[7,'1 周（7 天）'],[30,'1 个月（30 天）'],
    [90,'3 个月（90 天）'],[365,'1 年（365 天）']]);
  const types={textDays:'纯文本',imageDays:'图片',fileDays:'文件列表'};
  const typeId=key=>({textDays:'prefText',imageDays:'prefImage',fileDays:'prefFile'})[key];
  const retained=key=>state[key.replace(/Days$/,'Retention')] || state[key] || (key==='fileDays'?1:30);
  let pending=null;
  let page='', waiting=-1, saving=false, generation=0;

  const shown=()=>modal.open && !!$('preferences');
  function message(text='',error=false) {
    const note=$('prefNote');
    if(!note) return;
    note.textContent=text || '点按快捷键重新录制，按 Esc 取消';
    note.classList.toggle('prefError',error);
  }
  function mark(i) {
    return '<span aria-hidden="true" class="prefMark prefMark'+i+'">'+icon(symbols[i])+'</span>';
  }
  function renderKeys() {
    if(!shown() || page!=='settings') return;
    for(const i of order) {
      const entry=state.hotkeys[i], recording=waiting===i;
      const disabled=entry.code===-1;
      const blocked=!disabled && !entry.active;
      const button=$('prefRecord'+i);
      button.textContent=recording?'请按组合键…':disabled?'未设置':entry.label;
      button.title=recording?'取消录制':'录制'+names[i]+'的快捷键';
      button.setAttribute('aria-label',names[i]+'，'+button.textContent+'，'+button.title);
      button.setAttribute('aria-pressed',String(recording));
      button.classList.toggle('prefUnbound',disabled);
      button.disabled=$('prefReset'+i).disabled=saving;
      $('prefClear'+i).disabled=saving || disabled;
      $('prefInactive'+i).hidden=!blocked || recording;
    }
  }
  function stopCapture() {
    waiting=-1;
    return call('capture',{index:-1});
  }
  function cancel() {
    if(waiting===-1) return;
    stopCapture();
    renderKeys();
    message();
  }
  async function listen(index) {
    if(saving || !shown()) return;
    if(waiting===index) return cancel();
    const current=++generation;
    waiting=index;
    renderKeys();
    message('按下新的组合键，或按 Esc 取消录制');
    const res=await call('capture',{index});
    if(current!==generation || index!==waiting || !shown()) return;
    if(!res.ok) {
      cancel();
      message(res.error || '暂时无法录制快捷键',true);
    }
  }
  async function bind(index, code, mods) {
    if(!shown() || page!=='settings' || saving) return;
    const current=++generation;
    saving=true;
    if(waiting!==-1) stopCapture();
    renderKeys();
    message('正在更新快捷键…');
    const res=await call('bind',{index,code,mods});
    if(current!==generation || !shown()) return;
    saving=false;
    if(res.ok) {
      state=res;
      statusUpdate();
      message(names[index]+(code===-1?'的快捷键已清空':code===-2?'已恢复默认快捷键':'的快捷键已更新'));
    } else message(res.error || '快捷键未更新',true);
    renderKeys();
    $('prefRecord'+index).focus({preventScroll:true});
  }
  async function capture(combo) {
    if(!shown() || page!=='settings' || waiting<0 || combo.index!==waiting) return;
    if(combo.code===-3) return cancel();
    await bind(combo.index, combo.code, combo.mods);
  }
  function shortcutRow(i) {
    return '<div class="prefRow prefKey">'+mark(i)+'<span class="fill">'+names[i]+'</span>'+
      '<small id="prefInactive'+i+'" class="prefError" hidden>未生效</small>'+
      '<button id="prefRecord'+i+'" class="prefCapture"></button>'+
      '<button id="prefClear'+i+'" class="prefMini" title="清空快捷键" aria-label="清空'+names[i]+'的快捷键">'+icon('close')+'</button>'+
      '<button id="prefReset'+i+'" class="prefMini" title="恢复默认" aria-label="恢复'+names[i]+'的默认快捷键">'+icon('undo')+'</button></div>';
  }
  function toggle(id,title,enabled) {
    return '<button id="'+id+'" role="switch" aria-checked="'+!!enabled+'" aria-label="'+title+'"></button>';
  }
  function recordRow() {
    let hint='开启后记录新复制的内容。暂停不会清空已有历史。';
    if(state.recording) hint=Object.keys(types).some(key=>state[key])?
      '正在记录所选类型。暂停不会清空已有历史。':'所有类型都已暂停，请至少开启一种类型。';
    return '<div class="prefRow prefPrivacy"><div class="fill">记录剪贴板<small>'+hint+'</small></div>'+
      toggle('setRecord','记录剪贴板',state.recording)+'</div>';
  }
  function grantHint() {
    return state.trusted?'已获得辅助功能权限，可按回车直接粘贴。':'需要 macOS 辅助功能权限。未授权时可先复制，再按 ⌘V。';
  }
  function grantRow() {
    return '<div class="prefRow prefPrivacy"><div class="fill">粘贴回上一个应用<small id="prefGrantHint">'+grantHint()+
      '</small></div><button id="grant" class="prefButton" '+(state.trusted?'disabled>已授权':'>前往授权…')+'</button></div>';
  }
  function privacy() {
    const summary=Object.keys(types).map(key=>types[key]+(state[key]===1?' 24 小时':state[key]?' '+state[key]+' 天':'已暂停')).join(' · ');
    return recordRow()+
      '<div class="prefRow prefPrivacy"><div class="fill">剪贴板历史<small>'+summary+' · 本机保存</small></div>'+
      '<button id="prefClipboard" class="prefButton">设置保留期限'+icon('right')+'</button></div>'+grantRow();
  }
  function exit() {
    if(!page) return;
    ++generation;
    page='';
    pending=null;
    saving=false;
    stopCapture();
  }
  function closeForAction() {
    exit();
    modal.close();
  }
  function settings() {
    dialog('Trio 设置','<div id="preferences">'+
      '<button id="prefAbout" class="prefLink">关于 Trio'+icon('right')+'</button>'+
      '<div class="prefHeading"><b>全局快捷键</b><small id="prefNote" role="status"></small></div>'+
      '<div class="prefGroup">'+order.map(shortcutRow).join('')+'</div>'+
      '<div class="prefHeading"><b>剪贴板与隐私</b></div>'+
      '<div class="prefGroup" id="prefPrivacy">'+privacy()+'</div>'+
      '<div class="prefBottom"><span>Trio '+version+'</span><button id="quit" class="prefButton">退出 Trio</button></div></div>');
    for(const i of order) {
      click('prefRecord'+i,()=>listen(i));
      click('prefClear'+i,()=>bind(i,-1,0));
      click('prefReset'+i,()=>bind(i,-2,0));
    }
    renderKeys();
    message();
    click('prefAbout',()=>open('about'));
    click('quit',()=>{ exit(); call('quit'); });
    click('prefClipboard',()=>open('clipboard'));
    wirePrivacy();
  }
  function wirePrivacy() {
    click('setRecord',async()=>{
      if(!state.recording) {
        closeForAction();
        return askRecord();
      }
      cancel();
      const current=generation;
      $('setRecord').disabled=true;
      await configure('record',false);
      if(current===generation && shown()) await open(page);
    });
    click('grant',async()=>{
      cancel();
      const res=await call('grant');
      if(!shown() || !$('grant')) return;
      if(!res.ok) message(res.error || '无法请求辅助功能权限',true);
      else await refreshGrant();
    });
  }
  async function refreshGrant() {
    if(!shown() || !$('grant') || pending || saving) return;
    const res=await call('state');
    if(!res.ok || !shown() || !$('grant') || pending || saving) return;
    state.trusted=res.trusted;
    statusUpdate();
    $('grant').disabled=!!res.trusted;
    $('grant').textContent=res.trusted?'已授权':'前往授权…';
    $('prefGrantHint').textContent=grantHint();
  }
  function typeRow(key) {
    const id=typeId(key), days=state[key] || 0;
    const choices=[...periods].map(([value,label])=>
      '<option value="'+value+'" '+(value===retained(key)?'selected':'')+'>'+label+'</option>').join('');
    return '<div class="prefRow prefType">'+toggle(id+'Enabled','记录'+types[key],days)+
      '<label class="fill" for="'+id+'Days">'+types[key]+'</label>'+
      '<small>'+(days?'保留':'已暂停')+'</small>'+
      '<select id="'+id+'Days" aria-label="'+types[key]+'保留期限" '+(days?'':'disabled')+'>'+choices+'</select></div>';
  }
  function clipboard() {
    const hotkey=state.hotkeys[2];
    const keyText=hotkey.active?escapeHTML(hotkey.label):hotkey.code===-1?'未设置':'未生效';
    const openHint=hotkey.active?'或使用右侧快捷键。':'或点按右侧按钮设置快捷键。';
    dialog('剪贴板历史','<div id="preferences" class="prefHistory">'+
      '<button id="prefSettings" class="prefLink">'+icon('settings')+'设置与快捷键</button>'+
      '<div class="prefGroup">'+recordRow()+'</div>'+
      '<div class="prefHeading"><b>内容与保留期限</b><small>暂停后，已有记录仍按原期限过期</small></div>'+
      '<div class="prefGroup" id="prefTypes">'+Object.keys(types).map(typeRow).join('')+'</div>'+
      '<div id="prefRetention" role="status">'+
      '<small id="prefNote"></small><div id="prefRetentionActions" hidden>'+
      '<button class="prefButton" id="prefRetentionCancel">取消</button>'+
      '<button id="prefRetentionConfirm">确认清理</button></div></div>'+
      '<div class="prefGroup">'+
      '<div class="prefRow prefPrivacy"><div class="fill">打开剪贴板<small>在工具选框输入 clipboard，'+openHint+'</small></div>'+
      '<button id="prefViewer" title="修改剪贴板快捷键" aria-label="修改剪贴板快捷键"><kbd>'+keyText+'</kbd>'+icon('right')+'</button></div>'+
      grantRow()+
      '<div class="prefRow prefPrivacy"><div class="fill">清理历史<small>在工具选框输入 clear，可清除全部或最近 5、15 分钟的记录。</small></div>'+
      '<button class="prefButton" id="prefClearHistory">清除记录…</button></div></div>'+
      '<div class="prefInfo">'+icon('shield')+'<div>历史存入本机未加密的 SQLite 数据库，退出后仍保留。复制敏感信息前请暂停记录。<br>'+
      '文件列表仅保存路径，粘贴时原文件须仍在原位置。清理历史不会删除原文件。</div></div></div>');
    wirePrivacy();
    click('prefSettings',()=>open('settings'));
    click('prefViewer',async()=>{
      await open('settings');
      if(shown() && page==='settings') $('prefRecord2').focus();
    });
    click('prefClearHistory',()=>{ closeForAction(); askClear(); });
    for(const key of Object.keys(types)) {
      const id=typeId(key);
      click(id+'Enabled',()=>changePeriod(key,state[key]?0:retained(key)));
      $(id+'Days').onchange=e=>changePeriod(key,Number(e.target.value));
    }
    click('prefRetentionCancel',cancelPeriod);
    click('prefRetentionConfirm',()=>{ if(pending) return savePeriod(pending.key,pending.days); });
    periodHint();
  }
  function periodHint() {
    message('不限制历史总条数和总容量。按 ⌘P 收藏的片段不会自动过期。');
  }
  function lockPeriod(locked) {
    for(const key of Object.keys(types)) {
      $(typeId(key)+'Enabled').disabled=locked;
      $(typeId(key)+'Days').disabled=locked || !state[key];
    }
    for(const id of ['setRecord','prefClearHistory']) $(id).disabled=locked;
    $('grant').disabled=locked || state.trusted;
  }
  function cancelPeriod() {
    if(!pending || saving) return;
    $(typeId(pending.key)+'Days').value=String(retained(pending.key));
    pending=null;
    $('prefRetentionActions').hidden=true;
    lockPeriod(false);
    periodHint();
  }
  function changePeriod(key,days) {
    if(saving || pending || state[key]===days || (days!==0 && !periods.has(days))) return;
    if(days && days<retained(key)) {
      pending={key,days};
      lockPeriod(true);
      message('将清除超过 '+days+' 天的未收藏'+types[key]+'，此操作无法撤销。',true);
      $('prefRetentionActions').hidden=false;
      $('prefRetentionCancel').focus();
      return;
    }
    return savePeriod(key,days);
  }
  async function savePeriod(key,days) {
    if(saving || !shown() || page!=='clipboard') return;
    const current=++generation;
    saving=true;
    lockPeriod(true);
    $('prefRetentionActions').hidden=true;
    message('正在更新保留期限…');
    const res=await call('retention',{textDays:state.textDays,imageDays:state.imageDays,fileDays:state.fileDays??0,[key]:days});
    if(current!==generation || !shown()) return;
    saving=false;
    pending=null;
    if(!res.ok) {
      $(typeId(key)+'Days').value=String(retained(key));
      lockPeriod(false);
      message(res.error || '无法更新保留期限',true);
      return;
    }
    state=res;
    statusUpdate();
    clipboard();
    if(tab==='clip') await updateClips();
  }
  function about() {
    const guides=[
      '粘贴 JSON 后自动排版。输入 .key 或 [0] 筛选内容，按 ⌥C 压缩并复制。',
      '把两个版本分别贴到左右两栏，按 F7 跳到下一处差异。',
      '在工具选框输入 clipboard 查看历史，输入 clear 清理。按 ⌘P 收藏。',
      '输入工具名或直接粘贴文本。用方向键选择，按回车打开。'
    ];
    const guide=order.map(i=>{
      const item=state.hotkeys[i];
      const hint=item.active?escapeHTML(item.label):item.code===-1?'未设置':'未生效';
      return '<div class="prefRow prefGuide">'+mark(i)+'<div class="fill">'+names[i]+
        '<small>'+guides[i]+'</small></div><kbd>'+hint+'</kbd></div>';
    }).join('');
    dialog('关于 Trio','<div id="preferences">'+
      '<button id="prefSettings" class="prefLink">'+icon('settings')+'设置与快捷键</button>'+
      '<div class="prefIntro"><svg viewBox="0 0 64 64" aria-hidden="true">'+
      '<defs><linearGradient id="prefSky" x2=".4" y2="1">'+
      '<stop stop-color="#43dfff"/><stop offset=".55" stop-color="#157bff"/><stop offset="1" stop-color="#2538cd"/></linearGradient></defs>'+
      '<rect width="64" height="64" rx="15" fill="url(#prefSky)"/>'+
      '<path d="M12 42 32 52 52 42" stroke="#bdeaff" stroke-width="5" stroke-linecap="round" fill="none"/>'+
      '<path d="M12 32 32 42 52 32" stroke="#def6ff" stroke-width="5" stroke-linecap="round" fill="none"/>'+
      '<path d="M11 22 32 12 53 22 32 32Z" stroke="#fff" stroke-width="4" stroke-linejoin="round" fill="#fff"/></svg>'+
      '<div><strong>Trio</strong><span>版本 '+version+'</span><small>从菜单栏或全局快捷键打开工具，关闭窗口后仍可唤起。</small></div></div>'+
      '<div class="prefGroup">'+guide+'</div>'+
      '<div class="prefInfo">'+icon('shield')+'<div>剪贴板历史保存在本机未加密的 SQLite 数据库中，退出后仍保留。'+
      '文字和图片默认保留 30 天，收藏项不会自动过期。文件列表默认关闭，开启后仅保留路径，默认期限为 24 小时。</div></div></div>');
    click('prefSettings',()=>open('settings'));
  }
  async function open(name='settings') {
    cancel();
    const current=++generation;
    const res=await call('state');
    if(current!==generation) return;
    if(!res.ok || !Array.isArray(res.hotkeys) || res.hotkeys.length!==4) {
      const error=res.error || '无法读取快捷键设置';
      if(shown() && $('prefNote')) message(error,true);
      else notify(error);
      return;
    }
    page=['about','clipboard'].includes(name)?name:'settings';
    saving=false;
    pending=null;
    state=res;
    statusUpdate();
    if(page==='about') about();
    else if(page==='clipboard') clipboard();
    else settings();
    $('panel').scrollTop=0;
  }
  modal.addEventListener('cancel',event=>{
    if(pending) {
      event.preventDefault();
      cancelPeriod();
      return;
    }
    if(waiting<0) return;
    event.preventDefault();
    cancel();
  });
  modal.addEventListener('close',()=>{ if(!modal.open) exit(); });
  window.addEventListener('blur',cancel);
  window.addEventListener('focus',refreshGrant);
  return {open,capture};
})();
