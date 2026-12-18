import unittest
from conversation_map import common_prefix, Workspace


def turn(id_, question='问题'):
    return {'id': id_, 'status': 'completed', 'items': [
        {'type': 'userMessage', 'content': [{'type': 'text', 'text': question}]},
        {'type': 'agentMessage', 'text': '回答'}]}


class Fake:
    def __init__(self):
        self.calls = []
        self.parent = {'id': 'parent', 'cwd': '/demo', 'turns': [turn('one'), turn('two')]}
        self.child = {'id': 'child', 'cwd': '/demo', 'forkedFromId': 'parent', 'turns': [turn('one')]}
        self.foreign = {'id': 'foreign', 'cwd': '/other', 'turns': [turn('one')]}

    def call(self, method, params):
        self.calls.append((method, params))
        if method == 'thread/list':
            return {'data': [] if params['archived'] else [self.parent,
                    {**self.child, 'forkedFromId': None}, self.foreign]}
        if method == 'thread/read':
            return {'thread': next(t for t in (self.parent, self.child) if t['id'] == params['threadId'])}
        if method == 'thread/turns/list':
            return {'data': next(t for t in (self.parent, self.child, self.foreign) if t['id'] == params['threadId'])['turns']}
        if method == 'thread/fork':
            return {'thread': self.child}
        if method == 'turn/start':
            return {'turn': {'id': 'new-turn', 'status': 'inProgress'}}
        raise AssertionError(method)


class MapTests(unittest.TestCase):
    def test_prefix_matches_ids_and_stops_at_first_change(self):
        self.assertEqual(common_prefix([{'id': 'a'}, {'id': 'b'}], [{'id': 'a'}, {'id': 'c'}]), 1)
        self.assertEqual(common_prefix([{'id': 'a'}], [{'id': 'b'}]), 0)

    def test_project_map_preserves_shared_turn_and_branch_placeholder(self):
        data = Workspace(Fake(), '/demo').graph()
        self.assertEqual({x['id'] for x in data['threads']}, {'parent', 'child'})
        self.assertEqual(data['threads'][1]['inherited'], 1)

    def test_fork_uses_explicit_historical_turn_and_rejects_outside_project(self):
        rpc = Fake()
        app = Workspace(rpc, '/demo')
        self.assertEqual(app.fork('parent', 'one')['id'], 'child')
        self.assertIn(('thread/fork', {'threadId': 'parent', 'lastTurnId': 'one', 'excludeTurns': True}), rpc.calls)
        with self.assertRaises(ValueError):
            app.fork('foreign', 'one')
        with self.assertRaises(ValueError):
            app.fork('parent', 'missing')

    def test_followup_sends_text_to_new_branch_only(self):
        rpc = Fake()
        app = Workspace(rpc, '/demo')
        outcome = app.fork('parent', 'one', '  请展开这个方案  ')
        self.assertEqual(outcome, {'id': 'child', 'turnId': 'new-turn'})
        requests = [params for method, params in rpc.calls if method == 'turn/start']
        self.assertEqual(len(requests), 1)
        self.assertEqual(requests[0]['threadId'], 'child')
        self.assertEqual(requests[0]['input'][0]['text'], '请展开这个方案')


class CrossProviderTests(unittest.TestCase):
    def test_old_and_current_provider_in_one_project(self):
        class Catalog(Fake):
            def call(self, method, params):
                if method == 'thread/list':
                    self.calls.append((method,params))
                    if params['archived']:
                        return {'data': []}
                    listed = [self.child, self.foreign]
                    if params.get('modelProviders') == []:
                        listed.append(self.parent)
                    return {'data':listed}
                return super().call(method, params)
        rpc=Catalog()
        for selected in ('parent', 'child', 'parent'):
            result = Workspace(rpc, '/demo', selected).graph()
            self.assertEqual(result['current'],selected)
            self.assertEqual({t['id'] for t in result['threads']},{'parent','child'})
            self.assertTrue(all(t['turns'] for t in result['threads']))
        requests = [args for method,args in rpc.calls if method=='thread/list']
        self.assertEqual({r['archived'] for r in requests},{True,False})
        self.assertTrue(all(r['currentAccountOnly'] and r['modelProviders']==[] for r in requests))


class SidebarTests(unittest.TestCase):
    def test_owner_route_shared_width_and_resize(self):
        import json, sqlite3, tempfile
        from pathlib import Path
        from bridge import desktop
        with tempfile.TemporaryDirectory() as tmp:
            root = Path(tmp)
            db = sqlite3.connect(root / '.codex-global-state.sqlite')
            db.execute('CREATE TABLE settings(scope TEXT,key TEXT,value TEXT)')
            def write(scope,key,value):
                db.execute('DELETE FROM settings WHERE scope=? AND key=?',(scope,key))
                db.execute('INSERT INTO settings VALUES (?,?,?)',(scope,key,json.dumps(value)))
                db.commit()
            write('global','electron-renderer-content-owner','me')
            owner = 'electron-owner-atoms:me'
            write('electron-owner-atoms:signed-out','sidebar-width',292.9375)
            write(owner,'desktop-last-route-v1',{'route':'/local/'+'a'*36})
            self.assertEqual(desktop(root),dict(id='a'*36,sidebarWidth=292.9375))
            write(owner,'desktop-last-route-v1','/local/'+'b'*36)
            write(owner,'sidebar-width',335.5)
            self.assertEqual(desktop(root),dict(id='b'*36,sidebarWidth=335.5))
            write(owner,'desktop-last-route-v1','/new')
            self.assertIsNone(desktop(root)['id'])
            db.close()
