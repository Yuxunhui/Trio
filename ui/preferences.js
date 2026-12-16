// Shortcut registration and recording are owned by the native window.
// This panel only displays the bindings that macOS actually accepted.
window.Prefs = (() => {
  const modal=$('modal');
  const names=['JSON 编辑器','文本代码对比','剪贴板','工具选框'];
  const symbols=['braces','diff','clip','search'];
  const order=[3,0,1,2];
  const version='0.6.4';
  const periods=new Map([[1,'24 小时'],[7,'1 周（7 天）'],[30,'1 个月（30 天）'],
    [90,'3 个月（90 天）'],[365,'1 年（365 天）']]);
  const types={textDays:'纯文本',imageDays:'图片',fileDays:'文件列表'};
  const typeId=key=>({textDays:'prefText',imageDays:'prefImage',fileDays:'prefFile'})[key];
  const retained=key=>state[key.replace(/Days$/,'Retention')] || state[key] || (key==='fileDays'?1:30);
  let pending=null, accessTimer=0, accessTicket=0;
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
    return state.trusted?'单击记录或按回车即可粘贴。按 ⌘C 只复制。':'自动粘贴需要 macOS 辅助功能权限。未授权时只能复制。';
  }
  function grantRow() {
    return '<div class="prefRow prefPrivacy"><div class="fill">粘贴回上一个应用<small id="prefGrantHint">'+grantHint()+
      '</small></div><button id="grant" class="prefButton">'+(state.trusted?'已授权 · 检查':'检查授权…')+'</button></div>';
  }
  function privacy() {
    const summary=Object.keys(types).map(key=>types[key]+(state[key]===1?' 24 小时':state[key]?' '+state[key]+' 天':'已暂停')).join(' · ');
    return recordRow()+
      '<div class="prefRow prefPrivacy"><div class="fill">剪贴板历史<small>'+summary+' · 本机保存</small></div>'+
      '<button id="prefClipboard" class="prefButton">设置保留期限'+icon('right')+'</button></div>'+grantRow();
  }
  function exit() {
    if(!page) return;
    clearTimeout(accessTimer);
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
    dialog('Trio 设置','<div id="preferences" class="prefGeneral">'+
      '<button id="prefAbout" class="prefLink">关于 Trio'+icon('right')+'</button>'+
      '<div class="prefHeading"><b>全局快捷键</b><small id="prefNote" role="status"></small></div>'+
      '<div class="prefGroup">'+order.map(shortcutRow).join('')+'</div>'+
      '<button id="prefNav" class="prefGroup" aria-labelledby="navLabel navAction" aria-describedby="navHint">'+
      '<span class="prefMark" aria-hidden="true">'+icon('link')+'</span>'+
      '<span class="fill"><b id="navLabel">快速导航</b><small id="navHint">在工具选框输入关键词，按回车打开常用网页。</small></span>'+
      '<span id="navAction">管理关键词'+icon('right')+'</span></button>'+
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
    click('prefNav',()=>open('navigation'));
    click('prefAbout',()=>open('about'));
    click('quit',()=>{ exit(); call('quit'); });
    click('prefClipboard',()=>open('clipboard'));
    wirePrivacy();
  }
  async function navigation(action='list',params={}) {
    if(saving) return;
    const current=++generation;
    saving=true;
    if(action==='list') {
      dialog('快速导航','<div id="preferences"><div class="prefHeading">正在读取导航…</div></div>');
    }
    const controls=all('input,button',$('preferences'));
    controls.forEach(el=>el.disabled=true);
    const res=await call('navigation.'+action,params);
    if(res.ok) setNavigationLinks(res.links);
    if(current!==generation||!shown()||page!=='navigation') return;
    saving=false;
    if(res.ok) return navigationList(res.links);
    if(action==='list') {
      navigationList([]);
      $('navList').hidden=true;
      $('navAdd').hidden=true;
    } else controls.forEach(el=>el.disabled=false);
    $('navError').textContent=res.error||'无法访问快速导航，请重试。';
  }
  function navigationList(links) {
    const rows=links.map(({keyword,title,url},i)=>
      '<div class="prefRow navRow"><kbd>'+escapeHTML(keyword)+'</kbd>'+
      '<div class="fill">'+escapeHTML(title)+'<small dir="ltr">'+escapeHTML(url)+'</small></div>'+
      '<button id="navEdit'+i+'" class="prefButton" aria-label="编辑 '+escapeHTML(title)+'">编辑</button>'+
      '<button id="navDelete'+i+'" class="prefMini" aria-label="删除 '+escapeHTML(title)+'" title="删除">'+icon('trash')+'</button></div>').join('');
    dialog('快速导航','<div id="preferences" class="prefNavigation">'+
      '<button id="prefSettings" class="prefLink">'+icon('settings')+'设置与快捷键</button>'+
      '<div class="prefHeading"><b>网页关键词</b><button id="navAdd" class="navPrimary">＋ 添加导航</button></div>'+
      '<div id="navList" class="prefGroup">'+(rows||
        '<div class="navEmpty">'+icon('link')+'<b>为常用网页设置关键词</b><small>例如，将「文档」设为 docs，在工具选框输入 docs 后按回车打开。</small></div>')+'</div>'+
      '<small id="navError" role="alert"></small>'+
      '<div class="prefInfo">'+icon('keyboard')+'<div>在工具选框输入关键词，按回车用默认浏览器打开网页。<br>网址含有 <code>{query}</code> 时，可以在关键词后加空格并输入搜索内容。</div></div></div>');
    $('panel').scrollTop=0;
    click('prefSettings',()=>open('settings'));
    click('navAdd',()=>editNavigation(links));
    links.forEach((link,i)=>{
      click('navEdit'+i,()=>editNavigation(links,link));
      click('navDelete'+i,()=>deleteNavigation(links,link));
    });
  }
  function editNavigation(links,link={keyword:'',title:'',url:''}) {
    const field=(id,label,hint)=>'<label class="prefRow" for="'+id+'">'+label+
      '<input id="'+id+'" type="text" placeholder="'+hint+'" autocorrect="off" autocapitalize="off" spellcheck="false"></label>';
    dialog(link.keyword?'编辑快速导航':'添加快速导航','<div id="preferences" class="prefNavigation">'+
      '<form id="navForm" autocomplete="off"><div class="prefHeading"><b>网页信息</b><small>仅保存在本机</small></div>'+
      '<div class="prefGroup">'+field('navKeyword','关键词','docs')+field('navTitle','名称','文档')+
      field('navUrl','网址','https://example.org/search?q={query}')+'</div>'+
      '<div class="prefInfo">'+icon('link')+'<div>可直接填写 HTTP 或 HTTPS 网址。需要搜索时，在网址里用 <code>{query}</code> 代表关键词后的内容。只输入关键词时，<code>{query}</code> 会替换为空字符串。</div></div>'+
      '<small id="navError" role="alert"></small>'+
      '<div class="actions"><button type="button" id="navCancel" class="prefButton">取消</button>'+
      '<button type="submit" id="navSave" class="navPrimary">保存</button></div></form></div>');
    $('navKeyword').value=link.keyword;
    $('navTitle').value=link.title;
    $('navUrl').value=link.url;
    $('navForm').onsubmit=e=>{
      e.preventDefault();
      navigation('save',{original:link.keyword,keyword:$('navKeyword').value.trim(),
        title:$('navTitle').value.trim(),url:$('navUrl').value.trim()});
    };
    click('navCancel',()=>navigationList(links));
    $('navKeyword').focus();
  }
  function deleteNavigation(links,link) {
    dialog('删除快速导航','<div id="preferences" class="prefNavigation">'+
      '<div class="navPrompt">要删除「'+escapeHTML(link.title)+'」吗？删除后将无法再用关键词「'+escapeHTML(link.keyword)+'」打开此网页。</div>'+
      '<small id="navError" role="alert"></small>'+
      '<div class="actions"><button id="navCancel" class="prefButton">取消</button>'+
      '<button id="navConfirmDelete">确认删除</button></div></div>');
    click('navCancel',()=>navigationList(links));
    click('navConfirmDelete',()=>navigation('delete',{keyword:link.keyword}));
    $('navCancel').focus();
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
    click('grant',()=>open('pasteSetup'));
  }
  function pasteSetup() {
    manualCopy=false;
    dialog('自动粘贴','<div id="preferences" class="prefAccess">'+
      '<button id="prefSettings" class="prefLink">返回设置'+icon('right')+'</button>'+
      '<div class="prefHeading"><b>权限状态</b><small role="status" id="accessCheck"></small></div>'+
      '<div class="prefGroup"><div class="prefRow">'+mark(2)+
      '<div class="fill"><b id="accessTitle">正在检查…</b><small id="accessHint"></small></div>'+
      '<button id="refreshAccess" class="prefButton">重新检测</button></div>'+
      '<div class="prefRow"><div class="fill">当前运行的 Trio<small id="appLocation"></small></div>'+
      '<button id="showApp" class="prefButton">在访达中显示</button></div></div>'+
      '<div id="accessSteps" hidden><div class="prefHeading"><b id="accessHeading">开启辅助功能</b></div>'+
      '<div class="prefGroup"><div class="prefRow"><div class="fill">系统设置 → 隐私与安全性 → 辅助功能'+
      '<small>打开 Trio 右侧的开关。找不到 Trio 时，点「＋」添加上方应用。</small></div>'+
      '<button class="navPrimary" id="accessGrant">打开辅助功能</button></div>'+
      '<div class="prefRow"><div class="fill">已开启，但仍无法粘贴？'+
      '<small id="accessRetry"></small></div>'+
      '<button class="prefButton" id="accessRestart">重启 Trio…</button></div></div></div>'+
      '<div class="prefInfo">'+icon('shield')+'<div id="accessGuide"></div></div>'+
      '<small role="alert" id="accessError" class="prefError"></small>'+
      '<div class="prefBottom"><span>Trio '+version+'</span><button id="accessDone" class="prefButton">完成</button></div></div>');
    click('prefSettings',()=>open('settings'));
    click('accessDone',closeForAction);
    click('refreshAccess',()=>refreshGrant(true));
    const run=async cmd=>{
      const current=generation;
      const res=await call(cmd);
      if(current!==generation || !shown()) return;
      $('accessError').textContent=res.ok?'':res.error || '操作未完成，请重试。';
      if(res.ok && cmd==='grant') refreshGrant();
    };
    click('accessGrant',()=>run('grant'));
    click('showApp',()=>run('revealApp'));
    click('accessRestart',()=>run('restart'));
    return refreshGrant();
  }
  async function refreshGrant(manual=false) {
    const setup=page==='pasteSetup';
    if(!shown() || (!setup&&!$('grant')) || pending || saving) return;
    const current=generation, ticket=++accessTicket;
    clearTimeout(accessTimer);
    const res=await call('pasteStatus');
    if(ticket!==accessTicket || current!==generation || !shown() || pending || saving) return;
    if(!res.ok) {
      if(setup) $('accessError').textContent=res.error || '无法检测权限，请重试。';
      return;
    }
    state.trusted=res.trusted;
    statusUpdate();
    if(!setup) {
      $('grant').textContent=res.trusted?'已授权 · 检查':'检查授权…';
      $('prefGrantHint').textContent=grantHint();
      return;
    }
    if(manual || res.trusted) $('accessError').textContent='';
    $('appLocation').textContent=res.appPath;
    $('accessCheck').textContent='上次检测 '+new Date().toTimeString().slice(0,8);
    $('accessTitle').textContent=res.trusted?'已获得发送粘贴按键的权限':res.accessibility?'辅助功能已开启，按键权限尚未生效':'尚未获得自动粘贴权限';
    $('accessHint').textContent=res.trusted?'现在可以单击记录或按回车粘贴。':'目前只能复制，请按 ⌘V 手动粘贴。';
    $('accessHeading').textContent=res.trusted?'使用与排查':'开启辅助功能';
    $('accessSteps').hidden=false;
    $('accessRetry').textContent=res.trusted?
      '悬停只预览。请切回输入框再唤起剪贴板并单击记录。如仍无效，可保存编辑内容后重启 Trio。':
      res.accessibility?'已检测到辅助功能授权。请保存编辑内容，重启 Trio 让按键权限生效。':
      '移除列表中的旧 Trio，重新添加当前应用。若仍无效，请保存编辑内容后重启 Trio。';
    $('accessRestart').classList.toggle('navPrimary',res.accessibility&&!res.trusted);
    $('accessGrant').classList.toggle('navPrimary',!res.accessibility&&!res.trusted);
    $('accessGrant').classList.toggle('prefButton',res.accessibility||res.trusted);
    const key=state.hotkeys[2];
    const shortcut=key.active?'按 '+key.label+' ':'从菜单栏';
    $('accessGuide').textContent=res.trusted?
      '请先点回目标应用的输入框，再'+shortcut+'打开剪贴板并重新选择记录。Trio 不会补发之前的粘贴。':
      '开启后会自动检测。确认已生效就可以直接使用，无需重启电脑。';
    if(!document.hidden) accessTimer=setTimeout(()=>refreshGrant(),1500);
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
    $('grant').disabled=locked;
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
      '悬停预览，单击或回车粘贴。⌘C 只复制，⌘P 收藏。',
      '输入工具名或网页关键词，按回车打开。输入 nav 管理快速导航。'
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
    clearTimeout(accessTimer);
    const current=++generation;
    const res=await call('state');
    if(current!==generation) return;
    if(!res.ok || !Array.isArray(res.hotkeys) || res.hotkeys.length!==4) {
      const error=res.error || '无法读取快捷键设置';
      if(shown() && $('prefNote')) message(error,true);
      else notify(error);
      return;
    }
    page=['about','clipboard','navigation','pasteSetup'].includes(name)?name:'settings';
    saving=false;
    pending=null;
    state=res;
    statusUpdate();
    if(page==='about') about();
    else if(page==='pasteSetup') await pasteSetup();
    else if(page==='clipboard') clipboard();
    else if(page==='navigation') return navigation();
    else settings();
    $('panel').scrollTop=0;
  }
  modal.addEventListener('cancel',event=>{
    if(page==='navigation' && (saving || $('navCancel'))) {
      event.preventDefault();
      if(!saving) $('navCancel').click();
      return;
    }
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
  window.addEventListener('focus',()=>refreshGrant());
  document.addEventListener('visibilitychange',()=>{
    if(document.hidden) clearTimeout(accessTimer);
    else if(page==='pasteSetup') refreshGrant();
  });
  return {open,capture};
})();
