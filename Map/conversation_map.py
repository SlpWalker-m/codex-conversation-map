import atexit
import json
import os
import re
import queue
from pathlib import Path
import subprocess
import threading


class Codex:
    def __init__(self, executable, notify=None):
        self.notify = notify
        self.process = subprocess.Popen(
            [executable, 'app-server', '--listen', 'stdio://'], stdin=subprocess.PIPE,
            stdout=subprocess.PIPE, stderr=subprocess.DEVNULL, text=True, encoding='utf-8',
        )
        atexit.register(self.process.terminate)
        self.lock = threading.Lock()
        self.write_lock = threading.Lock()
        self.responses = queue.Queue()
        self.request_id = 0
        threading.Thread(target=self.read_responses, daemon=True).start()
        self.call('initialize', {'clientInfo': {'name': 'conversation_map', 'version': '0.2.0'}})
        self.send({'method': 'initialized'})

    def close(self):
        atexit.unregister(self.process.terminate)
        try:
            self.process.stdin.close()
            self.process.wait(timeout=1)
        except (OSError,subprocess.TimeoutExpired):
            self.process.terminate()

    def send(self, message):
        with self.write_lock:
            self.process.stdin.write(json.dumps(message) + '\n')
            self.process.stdin.flush()

    def read_responses(self):
        try:
            for line in self.process.stdout:
                message = json.loads(line)
                if 'method' not in message:
                    self.responses.put(message)
                elif 'id' not in message and self.notify:
                    self.notify(message['method'],message.get('params') or {})
                elif 'id' in message:
                    self.send({'id': message['id'], 'error': {
                        'code': -32601, 'message': '请在 Codex 原生聊天里处理此请求',
                    }})
        finally:
            self.responses.put(None)

    def call(self, method, params):
        with self.lock:
            self.request_id += 1
            request_id = self.request_id
            self.send({'id': request_id, 'method': method, 'params': params})
            while True:
                try:
                    message = self.responses.get(timeout=30)
                except queue.Empty:
                    raise RuntimeError('等待 Codex 响应超时') from None
                if message is None:
                    self.responses.put(None)
                    raise RuntimeError('Codex app-server 已退出')
                if message.get('id') != request_id:
                    continue
                if 'error' in message:
                    raise RuntimeError(message['error']['message'])
                return message['result']


def common_prefix(parent, child):
    for index, (left, right) in enumerate(zip(parent, child)):
        if not left['id'] or left['id'] != right['id']:
            return index
    return min(len(parent), len(child))


def summarize_turn(turn):
    question, answer, tools = [], [], []
    labels = {'commandExecution':'运行命令','fileChange':'修改文件','webSearch':'网页搜索',
              'imageView':'查看图片','mcpToolCall':'工具调用','imageGeneration':'生成图片',
              'collabAgentToolCall':'协作任务','dynamicToolCall':'工具调用'}
    for item in turn.get('items', []):
        kind = item['type']
        if kind in labels:
            name = labels[kind]
            if kind == 'fileChange':
                name += ' · ' + '、'.join(Path(x.get('path','')).name for x in item.get('changes',[])[:5])
            if kind == 'mcpToolCall':
                name += ' · ' + (item.get('tool') or '')[:75]
            tools.append({'name':name, 'status':item.get('status') or '', 'ms':item.get('durationMs')})
        if item['type'] == 'userMessage':
            question.extend(part['text'] for part in item['content'] if part['type'] == 'text')
        elif item['type'] == 'agentMessage' and item.get('phase') != 'commentary':
            answer.append(item['text'])
    return {'id': turn['id'], 'status': turn['status'], 'tools':tools, 'question': '\n\n'.join(question),
            'answer': '\n\n'.join(answer)}


class Workspace:
    def __init__(self, rpc, root, current=None):
        self.rpc = rpc
        self.root = Path(root).resolve()
        self.current = current

    def pages(self, method, params):
        while True:
            page = self.rpc.call(method, params)
            yield from page['data']
            cursor = page.get('nextCursor')
            if not cursor:
                return
            params = {**params, 'cursor': cursor}

    def threads(self):
        # Fetch the local project root and its registered Git worktrees.
        roots = [str(self.root)]
        try:
            result = subprocess.check_output(['git', '-C', str(self.root), 'worktree', 'list', '--porcelain', '-z'],
                                             stderr=subprocess.DEVNULL, timeout=3)
            roots.extend(os.fsdecode(row[len(b'worktree '):]) for row in result.split(b'\0')
                         if row.startswith(b'worktree '))
        except (OSError, subprocess.SubprocessError):
            pass
        roots = set(roots)
        found = {}
        # Omitting modelProviders restricts thread/list to the CLI's active provider.
        # An explicit empty list includes older providers within this account and cwd.
        for archived in (False, True):
            for row in self.pages('thread/list', {'cwd': sorted(roots), 'archived': archived,
                                                 'modelProviders': [],
                                                 'currentAccountOnly': True, 'limit': 100}):
                if str(Path(row['cwd']).resolve()) in roots:
                    found[row['id']] = (row, archived)
        return found

    def turns(self, thread_id):
        return list(self.pages('thread/turns/list', {'threadId': thread_id, 'sortDirection': 'asc',
                                                    'itemsView': 'full', 'limit': 25}))

    def graph(self, cache=None):
        threads = []
        for row, archived in self.threads().values():
            stamp = (row.get('updatedAt'),row.get('name'),archived)
            cached = cache.get(row['id']) if cache is not None else None
            if cached and row['id'] != self.current and stamp[0] and cached[0] == stamp:
                threads.append(dict(cached[1]))
                continue
            thread = {'id': row['id'], 'title': row.get('name') or row.get('preview') or '新分支',
                      'parent': row.get('forkedFromId'), 'archived': archived, 'turns': [], 'inherited': 0}
            try:
                if not thread['parent']:
                    info = self.rpc.call('thread/read', {'threadId': row['id']})['thread']
                    thread['parent'] = info.get('forkedFromId')
            except RuntimeError:
                pass  # Some records still expose paginated turns when metadata cannot be hydrated.
            try:
                thread['turns'] = [summarize_turn(turn) for turn in self.turns(row['id'])]
            except RuntimeError as error:
                thread['error'] = str(error)
            if cache is not None and 'error' not in thread and not any(t['status']=='inProgress' for t in thread['turns']):
                cache[row['id']] = (stamp,dict(thread))
            threads.append(thread)
        index = {thread['id']: thread for thread in threads}
        for thread in threads:
            parent = index.get(thread['parent'])
            if parent:
                thread['inherited'] = common_prefix(parent['turns'], thread['turns'])
        return {'threads': threads, 'current': self.current, 'project': self.root.name}

    def fork(self, thread_id, turn_id, question=""):
        question = question.strip()
        if len(question) > 6000:
            raise ValueError('追问最多 6000 字')
        if thread_id not in self.threads():
            raise ValueError('此对话不在当前项目中')
        turn = next((turn for turn in self.turns(thread_id) if turn['id'] == turn_id), None)
        if not turn or turn['status'] == 'inProgress':
            raise ValueError('请选择已结束的历史轮次')
        thread = self.rpc.call('thread/fork', {'threadId': thread_id, 'lastTurnId': turn_id,
                                               'excludeTurns': True})['thread']
        result = {'id': thread['id']}
        if question:
            try:
                response = self.rpc.call('turn/start', {'threadId': thread['id'],
                    'input': [{'type': 'text', 'text': question, 'text_elements': []}],
                    'sandboxPolicy': {'type': 'readOnly', 'networkAccess': False}, 'approvalPolicy': 'never'})
                result['turnId'] = response['turn']['id']
            except (RuntimeError, OSError) as error:
                result['sendError'] = str(error)
        return result

    def open_chat(self, thread_id):
        if not re.fullmatch(r'[0-9a-f-]{36}', thread_id) or thread_id not in self.threads():
            raise ValueError('此对话不在当前项目中')
        subprocess.run(['/usr/bin/open', '-b', 'com.openai.codex', f'codex://threads/{thread_id}'],
                       check=True, timeout=10, capture_output=True)
        return {'id': thread_id}


