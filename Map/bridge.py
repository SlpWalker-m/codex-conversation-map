"""Local pipe bridge for the Conversation Map plug-in. No TCP listener."""
import json, os, re, sqlite3, sys
from pathlib import Path
from contextlib import closing
from conversation_map import Codex, Workspace
HOME = Path.home() / '.codex'
CLI = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex'
def database(file):
    return closing(sqlite3.connect(file.as_uri() + '?mode=ro', uri=True, timeout=1))

def desktop(home=HOME):
    """Read only Codex's last route and sidebar width, without fetching messages."""
    with database(home / '.codex-global-state.sqlite') as db:
        def get(scope,key):
            row = db.execute('SELECT value FROM settings WHERE scope=? AND key=?',(scope,key)).fetchone()
            return json.loads(row[0]) if row else None
        owner = get('global','electron-renderer-content-owner') or 'signed-out'
        scope = 'electron-owner-atoms:' + owner
        item = get(scope,'desktop-last-route-v1')
        width = get(scope,'sidebar-width')
        if width is None:
            width = get('electron-owner-atoms:signed-out','sidebar-width')
        if type(width) not in (float,int) or not 140 <= width <= 960:
            width = 293
        route = item.get('route') if isinstance(item,dict) else item
        match = re.fullmatch(r'/local/([0-9a-f-]{36})(?:[?#].*)?',route or '')
        return {'id':match.group(1) if match else None, 'sidebarWidth':width}

def active(home=HOME, snapshot=None):
    tid = (snapshot or desktop(home))['id']
    if not tid:
        raise ValueError('请在左栏选择一条已保存的本地对话。')
    with database(home / 'state_5.sqlite') as db:
        row = db.execute('SELECT cwd FROM threads WHERE id=?',(tid,)).fetchone()
    if not row or not row[0]:
        raise ValueError('当前对话尚未保存，请稍后再试。')
    return tid, row[0]

def clean(text):
    if '# Files mentioned by the user:' in text and '## My request:' in text:
        text = text.split('## My request:',1)[1].strip()
    return re.sub(r'<image name=[^>]*>.*?</image>', '', text, flags=re.S).replace('&#x20;', ' ').strip()

import threading, time
from store import Store
from conversation_map import summarize_turn

class Run:
    """One explicit send, owned by an isolated app-server until it completes."""
    def __init__(self, origin):
        self.origin=origin
        self.thread=self.turn=None
        self.status='starting'
        self.text=''
        self.events={}
        self.latest=None
        self.lock=threading.Lock()
        self.closed=False
        self.rpc=Codex(CLI,self.event)
    def event(self,method,params):
        key=(params.get('threadId'),params.get('turnId') or (params.get('turn') or {}).get('id'))
        if not all(key): return
        with self.lock:
            if (self.thread,self.turn)!=key and self.turn: return
            if method=='item/agentMessage/delta':
                self.events[key]=('inProgress',(self.events.get(key,('', ''))[1]+params.get('delta',''))[-60000:])
            elif method=='turn/completed':
                self.events[key]=(params['turn']['status'],self.events.get(key,('',''))[1])
            else: return
            self.sync()
            done=self.turn and self.status!='inProgress'
        if done: self.dispose()
    def sync(self):
        self.status,self.text=self.events.get((self.thread,self.turn),('inProgress',''))
    def send(self,ws,data):
        tid,turn_id=data['thread'],data['turn']
        text=data.get('question','').strip()
        if not text or len(text)>10000: raise ValueError('请填写问题，含引用和共享记忆合计最多 10000 字。')
        rows=ws.threads()
        if tid not in rows or rows[tid][1]: raise ValueError('请先打开同一项目内未归档的聊天。')
        turns=ws.turns(tid)
        turn=next((t for t in turns if t['id']==turn_id),None)
        if not turn or turn['status']!='completed': raise ValueError('请选择已完成的轮次。')
        if active()[0]!=ws.current: raise ValueError('左栏已切换，未发送。')
        self.mode=data['mode']
        if self.mode=='context':
            params={'cwd':rows[tid][0]['cwd'], 'sandbox':'read-only', 'approvalPolicy':'never'}
            self.thread=self.rpc.call('thread/start',params)['thread']['id']
        elif self.mode=='branch':
            child=self.rpc.call('thread/fork',{'threadId':tid,'lastTurnId':turn_id,'excludeTurns':True})['thread']
            self.thread=child['id']
        elif data['mode']=='continue':
            if turns[-1]['id']!=turn_id: raise ValueError('会话末尾已变化，请刷新后确认最新一轮。')
            try:
                self.rpc.call('thread/resume',{'threadId':tid,'excludeTurns':True})
            except RuntimeError as err:
                if 'active writer' in str(err).lower():
                    return {'handoff':True}
                raise
            recent=self.rpc.call('thread/turns/list',{'threadId':tid,'sortDirection':'desc','limit':1,'itemsView':'notLoaded'})['data']
            if not recent or recent[0]['id']!=turn_id or recent[0]['status']!='completed':
                raise ValueError('该对话有新消息或正在运行，未追加问题。')
            self.thread=tid
        else: raise ValueError('未知发送类型')
        try:
            if active()[0]!=ws.current: raise ValueError('左栏已切换，未发送。')
            result=self.rpc.call('turn/start',{'threadId':self.thread,
                'input':[{'type':'text','text':text,'text_elements':[]}],
                'sandboxPolicy':{'type':'readOnly','networkAccess':False},'approvalPolicy':'never'})
        except Exception as e:
            if self.mode=='context':
                raise ValueError('已创建新对话，发送未确认。请先在左栏检查，避免重复发送。'+str(e)) from e
            if data['mode']=='branch': raise ValueError('已创建分支，发送未确认。请先检查分支，避免重复发送。'+str(e)) from e
            raise
        with self.lock:
            self.turn=result['turn']['id']
            self.sync()
        result=self.snapshot()
        if result['status']!='inProgress': self.dispose()
        return result
    def snapshot(self):
        with self.lock:
            if self.status=='inProgress' and self.rpc.process.poll() is not None: self.status='failed'
            return dict(origin=self.origin,mode=self.mode,thread=self.thread,turn=self.turn,status=self.status,text=self.text)
    def dispose(self):
        with self.lock:
            if self.closed:return
            self.closed=True
        threading.Thread(target=self.rpc.close,daemon=True).start()

class Bridge:
    def __init__(self):
        self.rpc=self.ws=self.run=None
        self.cache={}
        self.store=Store()
        self.known=set()
        self.finished={}
        self.last_poll=0
        self.last_stamp=None
    def dispatch(self, req):
        route=req['route']
        if route=='current':
            info=desktop()
            if self.run:
                run=self.run.snapshot()
                if run['status']!='inProgress':
                    self.finished[self.run.origin]=run['status']
                    self.run.dispose()
                    self.run=None
                    self.cache.clear()
                elif run['origin']==info['id']: info['run']=run
                else: info['busyElsewhere']=True
            if info['id'] in self.finished:
                info['finished']=self.finished.pop(info['id'])
            if self.ws and self.ws.current==info['id'] and not self.run and time.monotonic()-self.last_poll>3:
                self.last_poll=time.monotonic()
                with database(HOME/'state_5.sqlite') as db:
                    stamp=db.execute('select updated_at_ms from threads where id=?',(info['id'],)).fetchone()
                if self.last_stamp is not None and stamp!=self.last_stamp: info['refresh']=True
                self.last_stamp=stamp
            return info
        if route=='resolve':
            snapshot=desktop()
            tid,cwd=active(snapshot=snapshot)
            if not self.rpc or self.rpc.process.poll() is not None:
                self.rpc=Codex(CLI)
            if not self.ws or str(self.ws.root)!=str(Path(cwd).resolve()):
                self.cache.clear()
            self.ws=Workspace(self.rpc,cwd,tid)
            self.known.clear()
            self.last_stamp=None
            snapshot['settings']=self.store.load(str(self.ws.root),tid)
            return snapshot
        w=self.ws
        if not w or req.get('session')!=w.current: raise ValueError('对话已切换。')
        data=req.get('body') or {}
        if route=='save':
            return self.store.save(str(w.root),w.current,data)
        if route=='/api/graph':
            if data.get('fresh'): self.cache.clear()
            graph=w.graph(self.cache)
            if desktop()['id']!=w.current: return {'changed':True}
            self.known={t['id'] for t in graph['threads']}
            if w.current not in self.known:
                raise ValueError('暂时找不到当前对话，请稍后刷新。')
            for t in graph['threads']:
                for turn in t['turns']:
                    turn['question']=clean(turn['question'])
            return graph
        if active()[0]!=w.current: raise ValueError('Codex 当前聊天已改变，请重新确认。')
        if route=='interrupt' and self.run and self.run.origin==w.current and self.run.turn==data.get('turn'):
            return self.run.rpc.call('turn/interrupt',{'threadId':self.run.thread,'turnId':self.run.turn})
        if data.get('thread') not in self.known: raise ValueError('该聊天不属于已加载的项目。')
        if route=='/api/open':
            if data['thread']==w.current: return {'id':w.current}
            return w.open_chat(data['thread'])
        if route=='send':
            if self.run: raise ValueError('上一条消息仍在运行，请稍候。')
            run=Run(w.current)
            try: result=run.send(w,data)
            except Exception:
                run.dispose()
                raise
            if result.get('handoff'):
                run.dispose()
                return result
            self.run=run
            self.cache.clear()
            return result
        raise ValueError('无效的地图操作')

if __name__ == '__main__':
    bridge=Bridge()
    for line in sys.stdin:
        try:
            result={'result':bridge.dispatch(json.loads(line))}
        except sqlite3.Error:
            result={'error':'暂时无法读取本机记录，请刷新后重试。'}
        except Exception as e:
            result={'error':str(e) or '加载失败，请重试。'}
        print(json.dumps(result,ensure_ascii=False),flush=True)
