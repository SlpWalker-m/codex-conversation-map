"""Store map annotations, never Codex history or message bodies."""
import json, os, sqlite3
from contextlib import closing
from pathlib import Path

class Store:
    def __init__(self, path=None):
        self.path = path or Path.home() / 'Library/Application Support/CodexConversationMap/views.sqlite'
    def load(self, project, tid):
        if not self.path.exists():
            return {}
        with closing(sqlite3.connect(self.path)) as db:
            return {key:json.loads(value) for key,value in db.execute(
                'select key,value from settings where project=? and key in (?,?)',
                (project,'tree',tid))}
    def save(self, project, tid, data):
        updates=[]
        for key, fields in [('view',('selected','scale','left','top','detail','focus','collapsed','mode')),
                            ('tree',('nodes','main','hidden','notes'))]:
            if key not in data: continue
            value = {k:v for k,v in data[key].items() if k in fields}
            encoded=json.dumps(value,ensure_ascii=False,allow_nan=False)
            if len(encoded)>2000000: raise ValueError('地图标记过多，请减少备注内容。')
            updates.append((project,tid if key=='view' else 'tree',encoded))
        self.path.parent.mkdir(mode=0o700,parents=True,exist_ok=True)
        if not self.path.exists():
            fd = os.open(self.path, os.O_CREAT | os.O_WRONLY,0o600)
            os.close(fd)
        with closing(sqlite3.connect(self.path)) as db, db:
            db.execute('create table if not exists settings(project text,key text,value text, primary key(project,key))')
            db.executemany('insert or replace into settings values (?,?,?)',updates)
        return True
