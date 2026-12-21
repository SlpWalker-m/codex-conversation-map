'use strict';
const $=id=>document.getElementById(id);
const viewport=$('viewport'), detail=$('detail'), rail=$('turn-rail');
let session=null, activation=0, checking=false, loading=false, staleAt=0, saveTimer, dirty=false, timer, searchTimer;
let tree={nodes:{},main:{},hidden:{},notes:{}},view={collapsed:{}};
const drafts=new Map();
const state={threads:[],selected:null,current:null,focus:null,scale:1,busy:false,run:null,stars:false,draft:null};
const paths={
 tree:'M4 4h5v5H4z M15 3h5v5h-5z M15 16h5v5h-5z M9 6h6 M11 6v12h4',
 branch:'M6 8v8 M6 15c0-6 12 0 12-7 M3.5 5.5a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0 M15.5 5.5a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0 M3.5 18.5a2.5 2.5 0 1 0 5 0a2.5 2.5 0 1 0-5 0',
 search:'M16 16l5 5 M3 10.5a7.5 7.5 0 1 0 15 0a7.5 7.5 0 1 0-15 0',
 edit:'M15 5l4 4 M4 20l4-1L21 6l-3-3L5 16z',
 refresh:'M20 5v6h-6 M20 11a8 8 0 1 0-2 7',
 panel:'M3 4h18v16H3z M15 4v16',
 note:'M5 3h14v18l-7-4-7 4z M9 8h6 M9 12h4',
 grip:'M5 8h14 M5 12h14 M5 16h14',
 grid:'M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z',
 locate:'M12 2v5 M12 17v5 M2 12h5 M17 12h5 M4 12a8 8 0 1 0 16 0a8 8 0 1 0-16 0',
 open:'M13 4h7v7 M20 4L10 14 M9 5H4v15h15v-5'
};
function el(tag,cls,text){
 const n=document.createElement(tag);if(cls)n.className=cls;if(text!=null)n.textContent=text;return n;
}
function icon(name){
 const n=el('i');
 n.innerHTML='<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="'+paths[name]+'"/></svg>';return n;
}
function button(text,cls,fn){const n=el('button',cls,text);n.onclick=fn;return n;}
for(const i of document.querySelectorAll('[data-icon]'))i.replaceWith(icon(i.dataset.icon));
for(const b of document.querySelectorAll('button[title]'))b.setAttribute('aria-label',b.title);
function status(text,error=false){$('status').textContent=text;$('status').classList.toggle('error',error);}
function toast(text){clearTimeout(timer);$('toast').textContent=text;$('toast').hidden=false;timer=setTimeout(()=>$('toast').hidden=true,2600);}
const phase=t=>({completed:'已完成',failed:'未完成',inProgress:'回答中',interrupted:'已中断'}[t?.status]||'暂无回答');
async function api(route,body={}){
 const r=await window.webkit.messageHandlers.map.postMessage({route,session,body});
 if(r.error)throw new Error(r.error);return r.result;
}
function saveSoon(shared=false){
 if(!state.current||loading)return;
 if(shared)dirty=true;
 clearTimeout(saveTimer);saveTimer=setTimeout(persist,shared?60:300);
}
function persist(){
 clearTimeout(saveTimer);
 if(!session||!state.current||!state.selected)return;
 const details={selected:state.selected,focus:state.focus,scale:state.scale,left:viewport.scrollLeft,top:viewport.scrollTop,detail:detail.scrollTop,collapsed:view.collapsed};
 const request={view:details};
 if(dirty){request.tree=tree;dirty=false;}
 const origin=session;
 return api('save',request).catch(e=>{if(session===origin){dirty=true;status('地图设置未保存 · '+e.message,true);}});
}
function pop(id){
 for(const p of document.querySelectorAll('.float'))p.hidden=p.id!==id;
 $('quote').hidden=true;
 if(id==='sessions'){renderThreads();$('search').focus();}
 if(id==='branches')renderBranches();
}
function wide(flag){document.querySelector('main').classList.toggle('wide',flag);}
function closeDraft(){
 state.draft=null;$('composer').hidden=true;$('quick').hidden=!$('live').hidden;
}
function reset(id){
 if(contextDialog.open)contextDialog.close();
 session=id;dirty=false;tree={nodes:{},main:{},hidden:{},notes:{}};view={collapsed:{}};
 Object.assign(state,{threads:[],focus:null,selected:null,current:null,scale:1,run:null,stars:false,busy:false});
 drag=pan=null;pop(null);closeDraft();showLive(null);
 $('search').value='';$('project').textContent='';$('turn-preview').hidden=true;detail.scrollTop=0;
 viewport.scrollTo(0,0);render();
}
function unhide(tid){
 let changed=false;
 for(const id of ancestors(tid))if(tree.hidden[id]){delete tree.hidden[id];changed=true;}
 if(changed){dirty=true;saveSoon(true);}
}
function expandTo(c){
 while(c?.prev){c=c.prev;delete view.collapsed[c.key];}
}
function go(t,turn,center=true){
 if(!t)return;
 closeDraft();pop(null);wide(false);
 unhide(t.id);
 if(state.focus&&rootId(state.focus)!==rootId(t.id))state.focus=t.id;
 state.selected={thread:t.id,turn:turn?.id??null};
 expandTo(selectedCard());
 if(state.scale<.4)state.scale=1;
 render();detail.scrollTop=0;
 if(center)reveal();
 saveSoon();
}
function selectCard(c,redraw=true){
 const chosen=currentThread();
 const t=chosen&&state.paths.get(chosen.id)?.includes(c)?chosen:c.thread;
 const turn=t.turns.find(a=>a.id===c.turn?.id);
 if(!redraw){state.selected={thread:t.id,turn:turn?.id??null};closeDraft();return;}
 go(t,turn,false);
}
async function activateMap(fresh=false){
 if(state.busy)return;
 const stamp=++activation;loading=true;
 try{
  await persist();
  if(stamp!==activation)return;
  status('正在定位当前对话…');
  const info=await api('resolve');
  if(stamp!==activation)return;
  const changed=info.id!==session;
  if(changed||!state.current)reset(info.id);
  const settings=info.settings||{};
  tree=Object.assign({nodes:{},main:{},hidden:{},notes:{}},settings.tree);
  view=Object.assign({collapsed:{}},settings[session]);
  const data=await api('/api/graph',{fresh:fresh===true});
  if(stamp!==activation)return;
  if(data.changed){reset(null);return;}
  state.threads=data.threads;state.current=session;
  const t=byId(session);if(!t)throw new Error('当前聊天尚未加载。');
  $('project').textContent=t.title;$('project').title=t.title;
  state.focus=view.focus===null?null:(byId(view.focus)?.id||session);
  const prior=byId(view.selected?.thread);
  const selected=prior&&(!state.focus||rootId(prior.id)===rootId(state.focus))?prior:t;
  const saved=selected.turns.find(x=>x.id===view.selected?.turn);
  state.selected={thread:selected.id,turn:(saved||selected.turns.at(-1))?.id??null};
  unhide(session);unhide(selected.id);
  state.scale=clamp(view.scale||1,.001,2);
  layout();expandTo(selectedCard());render();
  if(saved&&typeof view.left==='number'){
   viewport.scrollTo(view.left,view.top||0);detail.scrollTop=view.detail||0;paint();
  }else reveal();
  const draft=drafts.get(session);
  if(draft&&draft.thread===selected.id&&draft.anchor===state.selected.turn)compose(draft.mode);
  announce();
 }catch(e){
  if(stamp!==activation)return;
  reset(null);status(e.message,true);$('scene').replaceChildren(el('p','notice',e.message));
 }finally{if(stamp===activation){loading=false;if(dirty)saveSoon(true);}}
}
function announce(){
 const t=byId(session);
 if(t)status('已加载 '+state.threads.length+' 个项目对话 · 当前聊天 '+t.turns.length+' 轮 · 画布 '+state.cards.length+' 张卡片');
}
async function reloadGraph(target=null){
 const initial=session,gen=activation;
 const data=await api('/api/graph',{fresh:!!target});
 if(gen!==activation||initial!==session||data.changed)return;
 const scroll=detail.scrollTop;
 state.threads=data.threads;
 if(target&&byId(target.thread)){
  const t=byId(target.thread);
  state.focus=t.id;go(t,t.turns.find(x=>x.id===target.turn)||t.turns.at(-1));
 }else{
  render();detail.scrollTop=scroll;
 }
 announce();
}
let waitingRefresh=false,lastTail=0;
async function checkConversation(){
 if(loading||checking||state.busy)return;
 checking=true;const gen=activation;
 try{
  const info=await api('current');
  if(gen!==activation||state.busy)return;
  if(info.finished&&state.run)waitingRefresh=true;
  if(!info.id&&!session)return;
  if(info.id!==session){
   if(!info.id){
    staleAt ||= Date.now();
    if(Date.now()-staleAt>600){await persist();reset(null);status('请在左栏选择本地对话');}
    return;
   }
   staleAt=0;waitingRefresh=false;
   await activateMap();return;
  }
  if(!session)return;
  staleAt=0;
  const old=state.run;
  if(info.run)showLive(info.run);
  else if(info.finished||old){
    showLive(null);await reloadGraph(old);
    if(info.finished!=='completed')status('本轮未正常结束，可在原生对话查看详情。',true);
    waitingRefresh=false;
  }
  if(info.refresh)waitingRefresh=true;
  const live=byId(session)?.turns.at(-1)?.status==='inProgress';
  if(!state.run&&!state.draft&&!contextDialog.open&&!drag&&!pan&&!window.getSelection()?.toString()&&
     (waitingRefresh||(live&&Date.now()-lastTail>5000))){
   waitingRefresh=false;lastTail=Date.now();await reloadGraph();
  }
 }catch(e){if(session)status('同步暂时中断 · '+e.message,true);}
 finally{checking=false;}
}
function renderThreads(){
 const q=$('search').value.toLowerCase().trim(),list=$('threads');
 list.replaceChildren();const hits=[];
 $('stars').classList.toggle('on',state.stars);
 for(const t of state.threads){
  const isTitle=t.title.toLowerCase().includes(q);
  if(!q&&!state.stars){hits.push({t,turn:t.turns.at(-1),label:t.title,desc:t.turns.length+' 轮'});continue;}
  let found=false;
  for(const [i,turn] of t.turns.entries()){
   const c=state.paths.get(t.id)?.[i];if(!c||c.thread.id!==t.id)continue;
   if(state.stars&&!meta(c).star)continue;
   const text=[meta(c).title,turn.question,turn.answer].filter(Boolean).join(' ');
   const at=text.toLowerCase().indexOf(q);if(at<0)continue;
   found=true;hits.push({t,turn,label:t.title+' · 第 '+(i+1)+' 轮',desc:(at>26?'…':'')+text.slice(Math.max(0,at-26),at+85)});
  }
  if(!found&&isTitle&&!state.stars)hits.push({t,turn:t.turns.at(-1),label:t.title,desc:'标题匹配'});
 }
 $('matches').textContent=hits.length?'共 '+hits.length+' 项':'没有匹配项';
 let cursor=0;
 function more(){
  const part=hits.slice(cursor,cursor+60);cursor+=part.length;
  for(const {t,turn,label,desc} of part){
   const b=button(label,'thread'+(t.id===state.selected?.thread?' selected':''),()=>{state.focus=t.id;go(t,turn);});
   b.append(el('small','line2',desc));list.append(b);
  }
  if(cursor<hits.length){const next=button('显示更多','',()=>{next.remove();more();});list.append(next);}
 }
 more();
}
function renderBranches(){
 const list=$('branchList');list.replaceChildren();
 const root=rootId(state.selected?.thread),main=tree.main[root]||root;
 for(const t of state.threads.filter(x=>rootId(x.id)===root)){
  const b=el('section','branchRow');
  b.append(el('strong','',t.title),el('div','muted',(t.id===main?'主线 · ':'')+(t.parent?'分叉点 '+t.inherited+' · ':'')+t.turns.length+' 轮'));
  const a=el('div','actions');
  a.append(button('定位','',()=>go(t,t.turns.at(-1))));
  if(t.id!==main)a.append(button('设为主线','',()=>{
    tree.main[root]=t.id;unhide(t.id);saveSoon(true);go(t,t.turns.at(-1));toast('已标记主线，仅改变地图');
  }));
  if(hiddenBy(t.id))a.append(button('恢复','',()=>{unhide(t.id);render();renderBranches();}));
  else if(t.id!==root&&!ancestors(main).includes(t.id)&&!ancestors(session).includes(t.id)){
   a.append(button('隐藏','',()=>{
    tree.hidden[t.id]=true;
    if(ancestors(state.selected.thread).includes(t.id))go(byId(session),byId(session).turns.at(-1));
    render();renderBranches();saveSoon(true);
   }));
  }
  b.append(a);list.append(b);
 }
}
const md=window.markdownit({html:false,linkify:false,breaks:true,highlight:(text,language)=>{
 if(!language||!window.hljs?.getLanguage(language)||text.length>30000)return '';
 try{return window.hljs.highlight(text,{language,ignoreIllegals:true}).value;}catch{return '';}
}});
md.disable(['image','autolink']);
// Render links as inert text. The embedded reader never navigates off-device.
md.renderer.rules.link_open=(tokens,i)=>'<span class="ref" title="'+md.utils.escapeHtml(tokens[i].attrGet('href')||'')+'">';
md.renderer.rules.link_close=()=>'</span>';
function markdown(text){
 const n=el('div','md');n.innerHTML=md.render(text);
 for(const pre of n.querySelectorAll('pre')){
  const code=pre.querySelector('code');
  if(code)pre.append(button('复制代码','copy',async()=>{
   try{await api('copy',{text:code.textContent});toast('已复制代码');}catch(e){toast(e.message);}
  }));
 }
 return n;
}
function renderDetail(){
 const t=currentThread(),turn=currentTurn(),c=selectedCard();
 detail.replaceChildren();$('quote').hidden=true;
 $('round').textContent=turn?'第 '+(t.turns.indexOf(turn)+1)+' 轮':'问答详情';
 $('reading').textContent=t?.title||'';$('reading').title=t?.title||'';
 $('star').textContent=c&&meta(c).star?'★':'☆';$('star').classList.toggle('on',!!c&&!!meta(c).star);
 for(const id of ['star','rename','open','memory','manage'])$(id).disabled=!c;
 $('fork').disabled=!turn||turn.status!=='completed'||t.archived||state.busy;
 $('newContext').disabled=$('fork').disabled;
 $('continue').disabled=!t||t.turns.at(-1)?.status!=='completed'||t.archived||state.busy;
 if(!turn){detail.append(el('p','muted',t?.error||'选择一轮问答查看详情'));return;}
 detail.append(el('h3','','提问'),el('p','question',turn.question||'无文字提问'),el('h3','','回答'));
 if(turn.answer)detail.append(markdown(turn.answer));else detail.append(el('p','muted',phase(turn)+' · 暂无最终回答'));
 if(turn.tools?.length){
  const block=el('details');block.append(el('summary','','工具记录 · '+turn.tools.length+' 次'));
  for(const tool of turn.tools){
   const msg=({completed:'完成',failed:'失败',declined:'已拒绝',inProgress:'进行中'})[tool.status]||'';
   block.append(el('p','',tool.name+' '+msg+(tool.ms!=null?' · '+(tool.ms/1000).toFixed(1)+' s':'')));
  }
  detail.append(block);
 }
}
function renderRail(){
 const t=currentThread();rail.replaceChildren();
 $('total').textContent='/ '+(t?.turns.length||0);
 $('number').max=t?.turns.length||1;$('number').value='';
 for(const [i,turn] of (t?.turns||[]).entries()){
  const c=state.paths.get(t.id)[i];
  const marker=button(String(i+1),'turn-marker'+(c&&meta(c).star?' saved':''),()=>go(t,turn));
  marker.setAttribute('aria-label','第 '+(i+1)+' 轮');
  const active=state.selected.turn===turn.id;
  marker.setAttribute('aria-current',String(active));
  if(active)$('number').value=i+1;
  marker.onpointerenter=()=>{
   const p=$('turn-preview');p.hidden=false;
   p.replaceChildren(el('strong','line2',turn.question.slice(0,160)),el('p','',plain(turn.answer.slice(0,320))||phase(turn)));
  };
  marker.onpointerleave=()=>$('turn-preview').hidden=true;
  rail.append(marker);
 }
 const m=rail.querySelector('[aria-current=true]');
 if(m)rail.scrollLeft=m.offsetLeft-rail.offsetLeft-rail.clientWidth/2;
}
function render(){
 $('turn-preview').hidden=true;
 renderMap();renderDetail();renderRail();
 $('focus').classList.toggle('on',!!state.focus);$('all').classList.toggle('on',!state.focus);
 if(!$('sessions').hidden)renderThreads();
 announce();
}
const contextDialog=$('contextDialog');
let contextSource=null;

function contextMessage(){
 const parts=[];
 function add(title,value){
  if(value.trim())parts.push('【'+title+'】\n'+value.trim());
 }
 add('背景',$('background').value);
 add('约束',$('constraints').value);
 const excerpts=[];
 for(const row of contextSource.rows){
  if(row.check.checked&&row.editor.value.trim()){
   excerpts.push('第 '+row.number+' 轮\n'+row.editor.value.trim());
  }
 }
 if(excerpts.length)add('历史问答，仅供参考',excerpts.join('\n\n'));
 add('新的问题',$('nextQuestion').value);
 return parts.join('\n\n');
}

function refreshContext(){
 const count=contextSource.rows.filter(row=>row.check.checked).length;
 const message=contextMessage();
 const length=Array.from(message).length;
 $('historyTitle').textContent='历史轮次 · 已选 '+count+' 轮';
 $('contextCount').textContent=length+' / 10000 字 · 首轮只读';
 $('messagePreview').value=message;
 let error='';
 if(!count)error='请至少选择一轮历史问答。';
 else if(length>10000)error='超出 '+(length-10000)+' 字，请精简原文或减少勾选轮次。';
 else if(!$('nextQuestion').value.trim())error='填写新的问题后即可发送。';
 $('contextFeedback').textContent=error;
 $('createContext').disabled=!!error||state.busy;
}

function togglePreview(preview){
 $('contextBody').hidden=preview;
 $('messagePreview').hidden=!preview;
 $('previewContext').textContent=preview?'返回编辑':'预览首条消息';
 if(preview)$('messagePreview').scrollTop=0;
}

function openContext(){
 const thread=currentThread(),turn=currentTurn();
 if(state.busy||state.run||!turn||thread.archived||turn.status!=='completed')return;
 pop(null);
 if(contextSource?.session===session&&contextSource.thread===thread.id&&contextSource.turn===turn.id){
  contextDialog.showModal();
  return;
 }
 const anchor=thread.turns.indexOf(turn);
 contextSource={session,thread:thread.id,turn:turn.id,rows:[]};
 $('historyRows').replaceChildren();
 $('excerpts').replaceChildren();
 $('historySearch').value='';
 $('background').value=thread.title;
 $('constraints').value='';
 $('nextQuestion').value='';
 thread.turns.slice(0,anchor+1).forEach((item,index)=>{
  const number=index+1;
  const label=el('label');
  const check=el('input');
  check.type='checkbox';
  check.checked=item===turn;
  const name='第 '+number+' 轮'+(check.checked?' · 当前轮':'');
  label.append(check,el('span','line2',name+'　'+(item.question||item.answer||'无文字内容').slice(0,120)));
  const field=el('label','','第 '+number+' 轮原文');
  const editor=el('textarea');
  editor.rows=7;
  editor.value=['提问',item.question,'','回答',item.answer].join('\n');
  field.append(editor);
  field.hidden=!check.checked;
  check.onchange=()=>{
   field.hidden=!check.checked;
   refreshContext();
   if(check.checked)field.scrollIntoView({block:'nearest'});
  };
  contextSource.rows.push({number,label,check,editor,item});
  $('historyRows').append(label);
  $('excerpts').append(field);
 });
 togglePreview(false);
 refreshContext();
 contextDialog.showModal();
 $('historyRows').scrollTop=$('historyRows').scrollHeight;
 $('contextFields').scrollTop=0;
}
$('historySearch').oninput=()=>{
 const query=$('historySearch').value.trim().toLowerCase();
 for(const {label,item} of contextSource.rows){
  label.hidden=![label.textContent,item.question,item.answer].some(value=>value.toLowerCase().includes(query));
 }
};
$('contextFields').oninput=refreshContext;
$('newContext').onclick=openContext;
$('previewContext').onclick=()=>togglePreview($('messagePreview').hidden);
$('dismissContext').onclick=()=>contextDialog.close();
contextDialog.oncancel=event=>event.preventDefault();

async function createContext(){
 const source=contextSource;
 if(!contextDialog.open||state.busy||state.run||source.session!==session)return;
 refreshContext();
 if($('createContext').disabled)return;
 state.busy=true;
 contextDialog.inert=true;
 $('contextFeedback').textContent='正在创建新对话…';
 try{
  const result=await api('send',{thread:source.thread,turn:source.turn,mode:'context',question:contextMessage()});
  contextDialog.close();
  contextSource=null;
  showLive(result);
  status('已创建独立对话，正在回答…');
 }catch(error){
  $('contextFeedback').textContent=error.message;
 }finally{
  contextDialog.inert=false;
  state.busy=false;
 }
}
$('createContext').onclick=createContext;

function compose(mode,quote=''){
 const t=currentThread(),turn=mode==='branch'?currentTurn():t?.turns.at(-1);
 if(!t||turn?.status!=='completed'||t.archived||state.run||state.busy){toast('仅支持未归档对话中的已完成轮次');return;}
 pop(null);wide(false);
 const key=[session,t.id,turn.id,mode].join('/');
 const saved=drafts.get(key);
 const num=t.turns.indexOf(turn)+1;
 const draft={key,thread:t.id,turn:turn.id,mode,anchor:state.selected.turn,text:saved?.text||''};
 if(quote)draft.text+=(draft.text?'\n':'')+'引用第 '+num+' 轮回答：\n> '+quote.slice(0,4000).replace(/\n/g,'\n> ')+'\n\n';
 state.draft=draft;
 $('handoff').hidden=true;
 const title=(mode==='branch'?'从第 '+num+' 轮分支':'续聊至第 '+num+' 轮末尾')+' · '+t.title;
 $('target').textContent=title;$('target').title=title;
 $('send').textContent=mode==='branch'?'发送到新分支':'发送到原对话';
 $('include').hidden=!tree.notes[rootId(t.id)]?.text;
 $('attach').checked=false;$('quick').hidden=true;$('composer').hidden=false;
 $('question').value=draft.text;$('question').focus();
 rememberDraft();
}
function rememberDraft(){
 const d=state.draft;if(!d)return;
 d.text=$('question').value;
 if(d.text){drafts.set(d.key,d);drafts.set(session,d);}
 else {drafts.delete(d.key);if(drafts.get(session)?.key===d.key)drafts.delete(session);}
}
function outgoing(d){
 const text=$('question').value.trim(),note=tree.notes[rootId(d.thread)]?.text;
 if(!text)return '';
 return note&&$('attach').checked?'【本次附带的共享记忆】\n'+note+'\n\n【问题】\n'+text:text;
}
async function submit(){
 const d=state.draft;
 if(!d||state.busy||state.run)return;
 const text=outgoing(d);
 if(!text){toast('请先输入问题');return;}
 if(text.length>10000){toast('请缩短内容，合计不超过 10000 字');return;}
 state.busy=true;
 for(const id of ['send','cancel','question','attach'])$(id).disabled=true;
 try{
  const result=await api('send',{thread:d.thread,turn:d.turn,mode:d.mode,question:text});
  if(result.handoff){
   $('handoff').hidden=false;
   $('handoff').scrollIntoView({block:'nearest'});
   status('原对话正由 Codex 占用，问题已保留，尚未发送。');
   return;
  }
  drafts.delete(d.key);drafts.delete(session);closeDraft();showLive(result);
  status(d.mode==='branch'?'已创建新分支，正在回答…':'已发送至原对话末尾…');
 }catch(e){status(e.message,true);toast(e.message);}
 finally{
  state.busy=false;
  for(const id of ['send','cancel','question','attach'])$(id).disabled=false;
 }
}
function showLive(run){
 state.run=run;$('live').hidden=!run;$('quick').hidden=!!run||!!state.draft;
 if(!run){$('stream').textContent='';return;}
 $('progress').textContent='正在回答 · '+(byId(run.thread)?.title||(run.mode==='context'?'新对话':'新分支'));
 const s=$('stream');
 if(s.textContent!==run.text){s.textContent=run.text||'等待回复…';s.scrollTop=s.scrollHeight;}
}
function openNotes(){
 const t=byId(rootId(state.selected.thread)),entry=tree.notes[t.id];
 $('noteTitle').textContent=t.title+' · '+(entry?'第 '+entry.version+' 版':'尚未保存');
 $('memo').value=entry?.text||'';pop('notes');$('memo').focus();
}
function esc(){
 if(contextDialog.open){if(!state.busy)contextDialog.close();return;}
 if(document.querySelector('.float:not([hidden])')){pop(null);return;}
 if(state.draft){closeDraft();return;}
 api('close');
}
$('search').oninput=()=>{clearTimeout(searchTimer);searchTimer=setTimeout(renderThreads,100);};
$('stars').onclick=()=>{state.stars=!state.stars;renderThreads();};
$('manage').onclick=()=>pop($('branches').hidden?'branches':null);
$('memory').onclick=()=>{if($('notes').hidden)openNotes();else pop(null);};
$('find').onclick=()=>pop($('sessions').hidden?'sessions':null);
$('reload').onclick=()=>activateMap(true);
$('open').onclick=async()=>{
 try{await api('/api/open',{thread:state.selected.thread});await api('close');}catch(e){toast(e.message);}
};
$('star').onclick=()=>{
 const c=selectedCard(),n=node(c);n.star=!n.star;
 render();saveSoon(true);toast(n.star?'已收藏，可在搜索中查看':'已取消收藏');
};
$('rename').onclick=()=>{const c=selectedCard();$('alias').value=meta(c).title||'';$('alias').placeholder=plain(c.turn?.question||'').slice(0,40);pop('editor');$('alias').focus();};
$('setName').onclick=()=>{node(selectedCard()).title=$('alias').value.trim();pop(null);render();saveSoon(true);};
$('alias').onkeydown=e=>{if(e.key==='Enter'&&!e.isComposing)$('setName').click();};
$('extract').onclick=()=>{
 const turn=currentTurn();if(!turn)return;
 const n=$('memo');n.value=(n.value+(n.value?'\n':'')+'第 '+selectedCard().number+' 轮 · '+plain(turn.answer||turn.question).slice(0,200)).slice(0,1800);
};
$('commit').onclick=()=>{
 const id=rootId(state.selected.thread),text=$('memo').value.trim(),old=tree.notes[id];
 if(text)tree.notes[id]={text,version:(old?.version||0)+1,source:selectedCard().key};else delete tree.notes[id];
 if(state.draft){$('attach').checked=false;$('include').hidden=!text;}
 dirty=true;pop(null);persist();toast('共享记忆已更新');
};
$('focus').onclick=()=>{const t=currentThread()||byId(session);if(!t)return;state.focus=t.id;render();reveal();saveSoon();};
$('all').onclick=()=>{state.focus=null;render();reveal();saveSoon();};
$('number').onkeydown=e=>{
 if(e.key!=='Enter'||!currentThread())return;
 const t=currentThread(),n=Number(e.target.value);if(!Number.isInteger(n)||!t.turns[n-1]){toast('请输入有效轮次');return;}
 go(t,t.turns[n-1]);e.target.blur();
};
$('latest').onclick=()=>{const t=currentThread();if(t)go(t,t.turns.at(-1));};
$('toggleDetail').onclick=()=>{const main=document.querySelector('main');main.classList.toggle('wide');reveal();};
$('fork').onclick=()=>compose('branch');$('continue').onclick=()=>compose('continue');
$('cancel').onclick=()=>{if($('question').value)toast('已保留草稿，重新点击同一操作可继续编辑');closeDraft();};
$('question').oninput=rememberDraft;
$('question').onkeydown=e=>{if(e.key==='Enter'&&e.metaKey&&!e.isComposing){e.preventDefault();submit();}};
$('send').onclick=submit;
$('copyOpen').onclick=async()=>{
 const d=state.draft;
 if(state.busy||d?.mode!=='continue'||!outgoing(d))return;
 try{
  await api('copy',{text:outgoing(d)});
  await api('/api/open',{thread:d.thread});
  await api('close');
 }catch(e){toast(e.message);}
};
$('stop').onclick=async()=>{try{await api('interrupt',{turn:state.run.turn});toast('已请求停止');}catch(e){toast(e.message);}};
for(const b of $('phrases').children)b.onclick=()=>{const q=$('question');if(q.disabled)return;q.value+=b.textContent+'：';rememberDraft();q.focus();};
for(const b of document.querySelectorAll('.close'))b.onclick=()=>pop(null);
detail.onscroll=()=>{$('quote').hidden=true;saveSoon();};
let quoteText='';
detail.onmouseup=()=>{
 const sel=getSelection();$('quote').hidden=true;
 if(!sel?.rangeCount||sel.isCollapsed||$('fork').disabled)return;
 const r=sel.getRangeAt(0),answer=detail.querySelector('.md');
 if(!answer?.contains(r.commonAncestorContainer))return;
 quoteText=sel.toString().trim();if(!quoteText)return;
 if(quoteText.length>4000){toast('请选择不超过 4000 字的内容');return;}
 const b=r.getBoundingClientRect(),q=$('quote');q.hidden=false;
 q.style.left=clamp(b.left,6,innerWidth-120)+'px';q.style.top=clamp(b.bottom+6,6,innerHeight-40)+'px';
};
$('quote').onmousedown=e=>e.preventDefault();
$('quote').onclick=()=>{getSelection().removeAllRanges();compose('branch',quoteText);};
document.addEventListener('pointerdown',e=>{
 if(!e.target.closest('.float,#find,#manage,#memory,#rename,#quote'))pop(null);
});
document.addEventListener('keydown',e=>{
 if(e.isComposing)return;
 if(e.key==='Escape'){esc();return;}
 if(contextDialog.open)return;
 if(e.metaKey&&e.key.toLowerCase()==='f'){e.preventDefault();pop('sessions');return;}
 if(e.metaKey||e.ctrlKey||e.altKey||e.target.closest('input,textarea,.float'))return;
 const id=({f:'locate','0':'zoom','+':'plus','=':'plus','-':'minus'})[e.key];
 if(id){e.preventDefault();$(id).click();}
});
initCanvas();
activateMap();
