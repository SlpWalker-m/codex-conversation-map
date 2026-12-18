'use strict';
const C={w:274,h:184,step:328,row:240};
const clamp=(v,min,max)=>Math.min(max,Math.max(min,v));
const byId=id=>state.threads.find(t=>t.id===id);
const currentThread=()=>byId(state.selected?.thread);
const currentTurn=()=>currentThread()?.turns.find(t=>t.id===state.selected?.turn);
const rootId=id=>{
  const seen=new Set();
  while (byId(byId(id)?.parent) && !seen.has(id)) {seen.add(id);id=byId(id).parent;}
  return id;
};
const ancestors=id=>{
  const arr=[];
  while(byId(id)&&!arr.includes(id)){arr.push(id);id=byId(id).parent;}
  return arr;
};
const hiddenBy=id=>ancestors(id).find(i=>tree.hidden[i]);
const keyFor=(t,turn)=>t.id+'/'+(turn?.id||'empty');
const selectedCard=()=>state.paths?.get(state.selected?.thread)?.find(c=>(c.turn?.id??null)===state.selected?.turn);
const meta=c=>tree.nodes[c.key]||{};
const node=c=>tree.nodes[c.key]??={};
const cardTitle=c=>meta(c).title||c.turn?.question||c.thread.title;
const plain=text=>(text||'').replace(/!\[[^\]]*\]\([^)]+\)/g,'').replace(/\[([^\]]+)\]\([^)]+\)/g,'$1').replace(/[*#_~\x60>|]+/g,' ').replace(/\s+/g,' ').trim();
let pan=null,drag=null,paintFrame=0,miniBounds=null;
function layout(){
  const paths=new Map(), cards=[], roots=new Map();
  const focus=state.focus?rootId(state.focus):null;
  function place(t,stack=new Set()){
    if(paths.has(t.id)||stack.has(t.id)) return;
    stack.add(t.id);
    const parent=byId(t.parent);
    if(parent) place(parent,stack);
    const inherited=(paths.get(t.parent)||[]).slice(0,t.inherited);
    const path=[...inherited];
    let prev=path.at(-1);
    const tail=t.turns.slice(inherited.length);
    for(const turn of tail.length?tail:[null]){
      const c={key:keyFor(t,turn),thread:t,turn,prev,children:[],number:path.length+1};
      if(prev)prev.children.push(c);
      path.push(c); cards.push(c);prev=c;
    }
    paths.set(t.id,path);
  }
  for(const t of state.threads)place(t);
  let lane=0;
  for(const t of state.threads){
    const id=rootId(t.id);
    if(!roots.has(id))roots.set(id,[]);
    roots.get(id).push(t);
  }
  const visible=[];
  const sorted=[...roots].sort(([a],[b])=>Number(b===rootId(session))-Number(a===rootId(session)));
  for(const [id,group] of sorted){
    if(focus && id!==focus)continue;
    const main=tree.main[id]||id;
    const tracks=new Map();
    for(const t of [byId(main),...group]){
      if(!t||hiddenBy(t.id)||rootId(t.id)!==id||tracks.has(t.id))continue;
      const path=paths.get(t.id);
      if(!path)continue;
      const own=path.filter(c=>c.lane===undefined);
      if(!own.length)continue;
      tracks.set(t.id,lane);
      for(const c of own){
        c.lane=lane;c.main=t.id===main;
        c.x=meta(c).x??(32+(c.number-1)*C.step);
        c.y=meta(c).y??(54+lane*C.row);
        c.visible=!c.prev||(c.prev.visible&&!view.collapsed[c.prev.key]);
        if(c.visible)visible.push(c);
      }
      lane++;
    }
  }
  state.paths=paths;state.cards=visible;
  state.allCards=cards;
  state.size={w:Math.max(0,...visible.map(c=>c.x))+C.w+48,h:Math.max(0,...visible.map(c=>c.y))+C.h+106};
}
function renderMap(){
  layout();sizeScene();paint();
}
function sizeScene(){
  const scene=$('scene');
  scene.style.width=Math.ceil(state.size.w*state.scale)+'px';
  scene.style.height=Math.ceil(state.size.h*state.scale)+'px';
  $('zoom').textContent=(state.scale<.1?(state.scale*100).toFixed(1):Math.round(state.scale*100))+'%';
}
function pathD(p,c){
  const x=p.x+C.w,y=p.y+C.h/2,ex=c.x,ey=c.y+C.h/2;
  const delta=Math.max(28,Math.abs(ex-x)*.45);
  return 'M'+x+' '+y+' C'+(x+delta)+' '+y+' '+(ex-delta)+' '+ey+' '+ex+' '+ey;
}
// At overview scale a full card would be only a few pixels wide.
function overview(){
  const scene=$('scene'), z=state.scale, layer=el('div','overview');
  const chosen=selectedCard(), range= Math.max(1, Math.ceil(74/(C.step*z)));
  const rows=new Map();
  for(const c of state.cards){
    if(!rows.has(c.lane))rows.set(c.lane,[]);
    rows.get(c.lane).push(c);
  }
  const gap=Math.max(45,C.row*z);
  const start=Math.max(16,(viewport.clientHeight-rows.size*gap-65)/2);
  scene.style.height=Math.max(viewport.clientHeight,rows.size*gap+90)+'px';
  let y=start;
  for(const row of rows.values()){
    for(let i=0;i<row.length;i+=range){
      const part=row.slice(i,i+range),first=part[0],last=part.at(-1);
      const title=first.number===last.number?String(first.number):first.number+'–'+last.number;
      const b=button(title,'group'+(first.main?' main':'')+(part.includes(chosen)?' active':''),event=>{
        const r=b.getBoundingClientRect();
        const item=part[clamp(Math.floor((event.clientX-r.left)/r.width*part.length),0,part.length-1)];
        go(item.thread,item.turn);
      });
      b.title='第 '+title+' 轮 · '+plain(cardTitle(first)).slice(0,75);
      b.style.left=(32+(first.number-1)*C.step)*z+'px';b.style.top=y+'px';
      b.style.width=Math.max(20,part.length*C.step*z-4)+'px';
      layer.append(b);
    }
    y+=gap;
  }
  scene.replaceChildren(layer);$('mini').hidden=true;
}
function paint(){
  const scene=$('scene'),z=state.scale,chosen=selectedCard();
  if(!state.cards?.length){
    scene.replaceChildren(el('p','notice',loading?'正在加载对话…':'请从 Codex 左栏选择已保存的对话'));
    $('mini').hidden=true;return;
  }
  if(z<.20){overview();return;}
  const layer=el('div','layer');layer.style.transform='scale('+z+')';
  const svg=document.createElementNS('http://www.w3.org/2000/svg','svg');
  svg.setAttribute('class','edges');svg.setAttribute('aria-hidden','true');
  layer.append(svg);
  const x=viewport.scrollLeft/z,y=viewport.scrollTop/z;
  const endX=x+viewport.clientWidth/z+400,endY=y+viewport.clientHeight/z+300;
  for(const c of state.cards){
    const p=c.prev;
    if(p?.visible&&Math.max(p.x+C.w,c.x)>=x-500&&Math.min(p.x,c.x)<=endX&&Math.max(p.y,c.y)>=y-500&&Math.min(p.y,c.y)<=endY){
      const link=document.createElementNS(svg.namespaceURI,'path');
      link.setAttribute('d',pathD(p,c));
      link.setAttribute('class',c.main?'main':p.thread!==c.thread?'fork':'');
      svg.append(link);
    }
    if(c.x+C.w<x-400||c.y+C.h<y-300||c.x>endX||c.y>endY)continue;
    const box=el('article','card'+(c===chosen?' selected':'')+(c===drag?.card?' dragging':''));
    box.style.left=c.x+'px';box.style.top=c.y+'px';
    const badge=c.main?' main':'';
    const title=el('div','meta');title.title='拖动标题移动卡片';
    const number=c.turn?'第 '+c.number+' 轮':'新分支';
    title.append(el('span','dot'+badge),el('span','badge'+badge,c.main?'主线':'分支'),el('span','clip',number));
    if(meta(c).star)title.append(el('span','fav','★'));
    title.append(icon('grip'));
    title.onpointerdown=e=>{
      if(e.button||z<.2)return;
      e.stopPropagation();e.preventDefault();
      drag={card:c,x:e.clientX,y:e.clientY,left:c.x,top:c.y,moved:false};
      viewport.setPointerCapture(e.pointerId);
    };
    const read=button('','card-main',event=>{
      if(event.detail>1){reveal();return;}
      selectCard(c);
      if(z<.45){setZoom(.9);reveal();}
    });
    read.setAttribute('aria-label',number+' '+cardTitle(c).slice(0,100));
    read.setAttribute('aria-pressed',String(c===chosen));
    read.append(el('span','line2',plain(cardTitle(c).slice(0,260))),el('span','line4',plain(c.turn?.answer?.slice(0,540))||c.thread.error||phase(c.turn)));
    read.ondblclick=()=>reveal();
    const foot=el('div','cardfoot');
    const count=c.turn?.tools?.length||0;
    foot.append(el('small','clip',c.turn?.status==='completed'?(count?'工具 '+count+' 次':'已完成'):phase(c.turn)));
    if(c.turn?.status==='completed'&&!c.thread.archived){
      const fork=button('分支追问','',()=>{selectCard(c);compose('branch');});
      fork.disabled=state.busy;foot.append(fork);
    }
    box.append(title,read,foot);
    if(c.children.some(child=>!hiddenBy(child.thread.id))){
      const folded=view.collapsed[c.key];
      const fold=button(folded?'+':'−','fold',()=>{
        if(folded)delete view.collapsed[c.key];else view.collapsed[c.key]=true;
        if(!folded)selectCard(c,false);
        render();saveSoon();
      });
      fold.title=folded?'展开后续轮次':'折叠全部后续轮次';
      box.append(fold);
    }
    layer.append(box);
  }
  scene.replaceChildren(layer);
  drawMini();
}
function requestPaint(){
  if(!paintFrame)paintFrame=requestAnimationFrame(()=>{paintFrame=0;paint();});
}
function reveal(){
  const c=selectedCard();if(!c)return;
  viewport.scrollTo(Math.max(0,(c.x+C.w/2)*state.scale-viewport.clientWidth/2),Math.max(0,(c.y+C.h/2)*state.scale-(viewport.clientHeight-55)/2));
  paint();
}
function setZoom(next,px=viewport.clientWidth/2,py=viewport.clientHeight/2){
  if(!state.size)return;
  const old=state.scale;
  const x=(viewport.scrollLeft+px)/old,y=(viewport.scrollTop+py)/old;
  state.scale=clamp(next,.001,2);
  sizeScene();viewport.scrollTo(x*state.scale-px,y*state.scale-py);
  paint();saveSoon();
}
function fit(){
  if(!state.cards?.length)return;
  setZoom(Math.min(1,(viewport.clientWidth-6)/state.size.w,(viewport.clientHeight-55)/state.size.h));
  viewport.scrollTo(0,0);paint();
}
function drawMini(){
  const mini=$('mini');mini.hidden=!state.cards?.length;
  if(mini.hidden)return;
  const ctx=mini.getContext('2d'),w=mini.width,h=mini.height;
  ctx.clearRect(0,0,w,h);
  const sx=(w-20)/Math.max(state.size.w,viewport.clientWidth/state.scale),sy=(h-20)/Math.max(state.size.h,viewport.clientHeight/state.scale);
  miniBounds={sx,sy};
  const chosen=selectedCard();
  for(const c of state.cards){
    ctx.fillStyle=c===chosen?'#f6a125':c.main?'#558aea':'#a788de';
    ctx.fillRect(10+c.x*sx,10+c.y*sy,Math.max(1,C.w*sx*.9),Math.max(2,Math.min(20,C.h*sy)));
  }
  ctx.fillStyle='#588aff18';ctx.strokeStyle='#4380ea';ctx.lineWidth=2.5;
  const r=[10+viewport.scrollLeft*sx/state.scale,10+viewport.scrollTop*sy/state.scale,Math.max(4,viewport.clientWidth*sx/state.scale),Math.max(4,viewport.clientHeight*sy/state.scale)];
  ctx.fillRect(...r);ctx.strokeRect(...r);
}
function initCanvas(){
  const mini=$('mini');
  function seek(e){
    if(!miniBounds)return;
    const r=mini.getBoundingClientRect(),{sx,sy}=miniBounds;
    viewport.scrollTo(((e.clientX-r.left)/r.width*mini.width-10)/sx*state.scale-viewport.clientWidth/2,
      ((e.clientY-r.top)/r.height*mini.height-10)/sy*state.scale-viewport.clientHeight/2);
  }
  mini.onpointerdown=e=>{mini.setPointerCapture(e.pointerId);seek(e);};
  mini.onpointermove=e=>{if(mini.hasPointerCapture(e.pointerId))seek(e);};
  viewport.onscroll=()=>{requestPaint();saveSoon();};
  new ResizeObserver(()=>{if(state.cards?.length)requestPaint();}).observe(viewport);
  viewport.onpointerdown=e=>{
    if(e.button||e.target.closest('.card'))return;
    pan={x:e.clientX,y:e.clientY,left:viewport.scrollLeft,top:viewport.scrollTop};
    viewport.setPointerCapture(e.pointerId);
  };
  viewport.onpointermove=e=>{
    if(pan)viewport.scrollTo(pan.left+pan.x-e.clientX,pan.top+pan.y-e.clientY);
    if(!drag)return;
    const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
    if(!drag.moved&&Math.hypot(dx,dy)<5)return;
    drag.moved=true;
    const c=drag.card;
    c.x=Math.max(12,Math.round(drag.left+dx/state.scale));c.y=Math.max(10,Math.round(drag.top+dy/state.scale));
    state.size.w=Math.max(state.size.w,c.x+C.w+40);state.size.h=Math.max(state.size.h,c.y+C.h+96);sizeScene();requestPaint();
  };
  viewport.onlostpointercapture=()=>{
    pan=null;if(!drag)return;
    const {card:c,moved}=drag;drag=null;
    if(moved){Object.assign(node(c),{x:c.x,y:c.y});renderMap();saveSoon(true);}
    else selectCard(c);
  };
  viewport.addEventListener('wheel',e=>{
    if(!e.metaKey&&!e.ctrlKey)return;
    e.preventDefault();
    const b=viewport.getBoundingClientRect();
    setZoom(state.scale*Math.exp(-clamp(e.deltaY,-80,80)*.008),e.clientX-b.left,e.clientY-b.top);
  },{passive:false});
  let gesture=1;
  viewport.addEventListener('gesturestart',e=>{gesture=state.scale;e.preventDefault();});
  viewport.addEventListener('gesturechange',e=>{e.preventDefault();setZoom(gesture*e.scale);});
  $('arrange').onclick=()=>{
    for(const c of state.allCards.filter(c=>c.lane!==undefined)){const n=meta(c);delete n.x;delete n.y;}
    renderMap();reveal();saveSoon(true);toast('已恢复自动排列');
  };
  $('locate').onclick=()=>{if(state.scale<.4)setZoom(1);reveal();};
  $('minus').onclick=()=>setZoom(Math.max(.01,state.scale/1.2));
  $('plus').onclick=()=>setZoom(state.scale*1.2);
  $('zoom').onclick=()=>{setZoom(1);reveal();};
  $('fit').onclick=fit;
}
