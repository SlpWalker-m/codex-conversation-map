"""Opt-in isolated native integration check. Uses local synthetic replies exclusively."""
import sys, os, threading, json, time, tempfile, uuid
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
from pathlib import Path
from unittest.mock import patch
import bridge
from bridge import CLI, Run, Codex, Workspace

class Fixture(BaseHTTPRequestHandler):
    def log_message(self,*args):pass
    def do_POST(self):
        self.rfile.read(int(self.headers.get('content-length',0)))
        self.send_response(200)
        self.send_header('Content-Type','text/event-stream')
        self.end_headers()
        mid='msg_'+uuid.uuid4().hex
        out={'type':'output_text','text':'Local reply','annotations':[]}
        msg=dict(id=mid,type='message',role='assistant',phase='final_answer',content=[out],status='completed')
        base=dict(id='resp_'+uuid.uuid4().hex,object='response')
        def send(kind,**kw):
            self.wfile.write(('data: '+json.dumps(dict(type='response.'+kind,**kw))+'\n\n').encode());self.wfile.flush()
        send('created',response=dict(base,status='in_progress',output=[]))
        send('output_item.added',output_index=0,item=dict(msg,status='in_progress',content=[]))
        send('content_part.added',item_id=mid,output_index=0,content_index=0,part=dict(out,text=''))
        send('output_text.delta',item_id=mid,output_index=0,content_index=0,delta=out['text'])
        time.sleep(.2)
        send('output_item.done',output_index=0,item=msg)
        send('completed',response=dict(base,status='completed',output=[msg],usage=dict(input_tokens=1,output_tokens=2,total_tokens=3)))

def test(root,port):
    home=root/'fixture';home.mkdir()
    (home/'config.toml').write_text(f'''model = "local-test"
model_provider = "localtest"
[model_providers.localtest]
name = "Disposable local fixture"
base_url = "http://127.0.0.1:{port}/v1"
wire_api = "responses"
requires_openai_auth = false
''')
    os.environ.clear()
    os.environ.update(PATH='/usr/bin:/bin:/usr/sbin:/sbin',HOME=str(root),CODEX_HOME=str(home),LANG='en_US.UTF-8',NO_PROXY='127.0.0.1,localhost')
    os.chdir(root)
    ready=threading.Event()
    writer=Codex(CLI,lambda m,p:ready.set() if m=='turn/completed' else None)
    first=writer.call('thread/start',{'cwd':str(root),'model':'local-test','modelProvider':'localtest','approvalPolicy':'never','sandbox':'read-only'})['thread']['id']
    seed=writer.call('turn/start',{'threadId':first,'input':[{'type':'text','text':'sample'}]})['turn']['id']
    assert ready.wait(15)
    observer=Codex(CLI)
    ws=Workspace(observer,str(root),first)
    assert ws.turns(first)[0]['status']=='completed'
    def run(mode,tid,anchor):
        worker=Run(first)
        try:
            out=worker.send(ws,dict(thread=tid,turn=anchor,question='fixture '+mode,mode=mode))
            if out.get('handoff'):
                print('OK active writer handoff without sending')
                return None
            for i in range(160):
                snap=worker.snapshot()
                if snap['status']!='inProgress':break
                time.sleep(.05)
            assert snap['status']=='completed', snap['status']
            print('OK',mode,'same thread',out['thread']==tid,'delta',bool(snap['text']))
            return out['thread'],out['turn']
        finally:
            worker.dispose()
            worker.rpc.process.wait(timeout=5)
    with patch.object(bridge,'active',return_value=(first,str(root))):
        assert run('continue',first,seed) is None
        fresh,ft=run('context',first,seed)
        assert fresh!=first and len(ws.turns(first))==1
        created=next(t for t in ws.graph()['threads'] if t['id']==fresh)
        assert not created['parent'] and len(created['turns'])==1
        assert created['turns'][0]['question']=='fixture context'
        b,bt=run('branch',first,seed)
        assert b!=first
        writer.close()
        tid,last=run('continue',first,seed)
        assert tid==first
        try:run('continue',first,seed)
        except ValueError:print('OK rejected stale endpoint')
        else:raise AssertionError('unexpected append')
        bid,nextturn=run('continue',b,bt)
        assert b==bid
        graph=ws.graph()
        branch=next(t for t in graph['threads'] if t['id']==b)
        print('OK inherited',branch['inherited'],'parent',branch['parent']==first)
        assert branch['inherited']==1 and len(branch['turns'])==3 and len(ws.turns(first))==2
    observer.close()

if __name__=='__main__':
    prev=os.getcwd()
    with tempfile.TemporaryDirectory() as td, ThreadingHTTPServer(('127.0.0.1',0),Fixture) as svc:
        threading.Thread(target=svc.serve_forever,daemon=True).start()
        try:test(Path(td).resolve(),svc.server_port)
        finally:os.chdir(prev);svc.shutdown()
