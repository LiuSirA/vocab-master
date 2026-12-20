#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""词海 · 局域网账户与学习数据存储（仅用 Python 3 标准库）

被 vocab_hub.py 使用：账号密码（PBKDF2-SHA256 加盐哈希）、会话令牌、角色
（管理员 / 学习成员）、开放注册开关，以及每个账户独立的学习状态文件夹。

落盘位置（--data-dir，默认 ~/.vocab_hub）：
  users.json          账户列表与 registrationOpen（权限 600，不存明文密码）
  states/<用户 id>.json  该账户的学习状态（原子写入，权限 600）

设计约束：
  - 密码只保存 PBKDF2-HMAC-SHA256 哈希与随机盐，比较用 hmac.compare_digest；
  - 会话只保存在内存中（服务重启后需重新登录），默认 30 天过期；
  - 至少保留一个管理员；管理员不能删除自己；注册开关默认关闭，由管理员开启；
  - 所有公开方法内部加锁，支持 ThreadingHTTPServer 并发调用。
"""
import datetime
import hashlib
import hmac
import json
import os
import re
import secrets
import threading
import time

PBKDF2_ITER = 200_000
SESSION_TTL = 30 * 86400
MAX_USERS = 20
MIN_PASSWORD = 6
MAX_PASSWORD = 128
USERNAME_RE = re.compile(r'^[A-Za-z0-9_.-]{2,20}$')
ROLES = ('admin', 'member')


def utc_now():
    return datetime.datetime.now(datetime.timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')


class AuthError(Exception):
    """带 HTTP 状态码与机器可读 code 的业务错误。"""

    def __init__(self, code, message, status=400):
        super(AuthError, self).__init__(message)
        self.code = code
        self.message = message
        self.status = int(status)


def _atomic_write(path, obj, mode=0o600):
    data = json.dumps(obj, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
    tmp = path + '.tmp.' + secrets.token_hex(4)
    fd = os.open(tmp, os.O_WRONLY | os.O_CREAT | os.O_EXCL, mode)
    try:
        with os.fdopen(fd, 'wb') as f:
            f.write(data)
            f.flush()
            os.fsync(f.fileno())
        os.replace(tmp, path)
        try:
            os.chmod(path, mode)
        except OSError:
            pass
    except Exception:
        try:
            os.unlink(tmp)
        except OSError:
            pass
        raise


def hash_password(password, salt_hex=None, iterations=PBKDF2_ITER):
    salt = bytes.fromhex(salt_hex) if salt_hex else secrets.token_bytes(16)
    dk = hashlib.pbkdf2_hmac('sha256', password.encode('utf-8'), salt, int(iterations))
    return {
        'algo': 'pbkdf2_sha256',
        'iter': int(iterations),
        'salt': salt.hex(),
        'hash': dk.hex(),
    }


def verify_password(password, record):
    if not isinstance(record, dict) or record.get('algo') != 'pbkdf2_sha256':
        return False
    try:
        salt = bytes.fromhex(str(record.get('salt') or ''))
        iterations = int(record.get('iter') or 0)
        want = str(record.get('hash') or '')
        if not salt or not want or iterations <= 0:
            return False
        got = hashlib.pbkdf2_hmac('sha256', password.encode('utf-8'), salt, iterations).hex()
        return hmac.compare_digest(got, want)
    except Exception:
        return False


def _validate_password(password, field='密码'):
    if not isinstance(password, str):
        raise AuthError('invalid_password', '%s不能为空' % field)
    if len(password) < MIN_PASSWORD:
        raise AuthError('invalid_password', '%s至少 %d 位' % (field, MIN_PASSWORD))
    if len(password) > MAX_PASSWORD:
        raise AuthError('invalid_password', '%s过长（最多 %d 位）' % (field, MAX_PASSWORD))
    return password


class AccountStore(object):
    def __init__(self, data_dir):
        self.data_dir = os.path.abspath(os.path.expanduser(data_dir))
        self.users_path = os.path.join(self.data_dir, 'users.json')
        self.states_dir = os.path.join(self.data_dir, 'states')
        os.makedirs(self.data_dir, exist_ok=True)
        os.makedirs(self.states_dir, exist_ok=True)
        for d in (self.data_dir, self.states_dir):
            try:
                os.chmod(d, 0o700)
            except OSError:
                pass
        self._lock = threading.RLock()
        self._sessions = {}
        self.users = []
        self.registration_open = False
        self._load()

    # ---------- 落盘 ----------
    def _load(self):
        data = None
        try:
            with open(self.users_path, 'r', encoding='utf-8') as f:
                data = json.load(f)
        except FileNotFoundError:
            data = None
        except Exception:
            data = None
        if isinstance(data, dict) and isinstance(data.get('users'), list):
            users = []
            for u in data['users']:
                if not isinstance(u, dict) or not u.get('id') or not u.get('username'):
                    continue
                if not isinstance(u.get('password'), dict):
                    continue
                users.append({
                    'id': str(u['id']),
                    'username': str(u['username']),
                    'name': str(u.get('name') or u['username'])[:16],
                    'emoji': str(u.get('emoji') or '')[:8] or ('👑' if u.get('role') == 'admin' else '🙂'),
                    'role': 'admin' if u.get('role') == 'admin' else 'member',
                    'password': u['password'],
                    'createdAt': int(u.get('createdAt') or 0) or int(time.time() * 1000),
                    'lastLoginAt': int(u.get('lastLoginAt') or 0),
                })
            # 至少一个管理员
            if users and not any(u['role'] == 'admin' for u in users):
                users[0]['role'] = 'admin'
            self.users = users
            self.registration_open = bool(data.get('registrationOpen', False))
        else:
            self.users = []
            self.registration_open = False

    def _save(self):
        _atomic_write(self.users_path, {
            'version': 1,
            'registrationOpen': self.registration_open,
            'users': self.users,
        })

    # ---------- 工具 ----------
    def _public(self, u):
        return {
            'id': u['id'],
            'username': u['username'],
            'name': u['name'],
            'emoji': u['emoji'],
            'role': u['role'],
            'createdAt': u['createdAt'],
        }

    def _find_id(self, user_id):
        for u in self.users:
            if u['id'] == user_id:
                return u
        return None

    def _find_username(self, username):
        key = str(username or '').strip().lower()
        for u in self.users:
            if u['username'].lower() == key:
                return u
        return None

    def _require_admin(self, actor_id):
        actor = self._find_id(actor_id)
        if not actor:
            raise AuthError('unauthorized', '登录已失效，请重新登录', 401)
        if actor['role'] != 'admin':
            raise AuthError('forbidden', '仅管理员可执行该操作', 403)
        return actor

    def _clean_expired(self, now=None):
        now = now or time.time()
        for tok, s in list(self._sessions.items()):
            if s.get('exp', 0) <= now:
                self._sessions.pop(tok, None)

    def _issue(self, user):
        self._clean_expired()
        # 同一用户最多保留 10 个有效会话，超出时淘汰最早的
        mine = [(tok, s) for tok, s in self._sessions.items() if s.get('userId') == user['id']]
        if len(mine) >= 10:
            mine.sort(key=lambda x: x[1].get('created', 0))
            for tok, _ in mine[:len(mine) - 9]:
                self._sessions.pop(tok, None)
        tok = secrets.token_urlsafe(32)
        now = time.time()
        self._sessions[tok] = {'userId': user['id'], 'created': now, 'exp': now + SESSION_TTL}
        return tok

    def _validate_identity(self, username, name, password, exclude_id=None):
        uname = str(username or '').strip()
        if not USERNAME_RE.match(uname):
            raise AuthError('invalid_username', '用户名需为 2–20 位字母、数字、下划线、点或短横线')
        existing = self._find_username(uname)
        if existing and existing['id'] != exclude_id:
            raise AuthError('username_taken', '该用户名已被使用')
        nm = str(name or '').strip() or uname
        if len(nm) > 16:
            raise AuthError('invalid_name', '昵称最多 16 个字符')
        for u in self.users:
            if u['id'] != exclude_id and u['name'].lower() == nm.lower():
                raise AuthError('name_taken', '已存在同名账户')
        _validate_password(password)
        return uname, nm

    def _create(self, username, name, password, role='member', emoji=''):
        if len(self.users) >= MAX_USERS:
            raise AuthError('too_many_users', '最多支持 %d 个账户' % MAX_USERS)
        uname, nm = self._validate_identity(username, name, password)
        role = 'admin' if role == 'admin' else 'member'
        user = {
            'id': 'u_' + secrets.token_hex(8),
            'username': uname,
            'name': nm,
            'emoji': (str(emoji or '').strip()[:8] or ('👑' if role == 'admin' else '🙂')),
            'role': role,
            'password': hash_password(password),
            'createdAt': int(time.time() * 1000),
            'lastLoginAt': 0,
        }
        self.users.append(user)
        self._save()
        return user

    # ---------- 公开状态 / 初始化 / 注册 / 登录 ----------
    def status(self):
        with self._lock:
            return {
                'needsSetup': len(self.users) == 0,
                'registrationOpen': bool(self.registration_open) if self.users else False,
                'userCount': len(self.users),
            }

    def setup(self, username, name, password):
        with self._lock:
            if self.users:
                raise AuthError('already_initialized', '管理员账户已创建，请直接登录', 409)
            user = self._create(username, name, password, role='admin', emoji='👑')
            tok = self._issue(user)
            return self._public(user), tok

    def register(self, username, name, password):
        with self._lock:
            if not self.users:
                raise AuthError('setup_required', '尚未初始化管理员账户', 409)
            if not self.registration_open:
                raise AuthError('registration_closed', '管理员已关闭注册，请联系管理员创建账户', 403)
            user = self._create(username, name, password, role='member')
            tok = self._issue(user)
            return self._public(user), tok

    def login(self, username, password):
        with self._lock:
            user = self._find_username(username)
            if not user or not verify_password(str(password or ''), user.get('password')):
                raise AuthError('invalid_credentials', '用户名或密码错误', 401)
            user['lastLoginAt'] = int(time.time() * 1000)
            self._save()
            tok = self._issue(user)
            return self._public(user), tok

    def authenticate(self, token):
        if not token:
            return None
        with self._lock:
            self._clean_expired()
            s = self._sessions.get(token)
            if not s:
                return None
            u = self._find_id(s.get('userId'))
            if not u:
                self._sessions.pop(token, None)
                return None
            return self._public(u)

    def logout(self, token):
        with self._lock:
            self._sessions.pop(token, None)

    def change_password(self, user_id, current, new_password, keep_token=None):
        with self._lock:
            u = self._find_id(user_id)
            if not u:
                raise AuthError('unauthorized', '登录已失效，请重新登录', 401)
            if not verify_password(str(current or ''), u.get('password')):
                raise AuthError('invalid_credentials', '当前密码不正确', 400)
            _validate_password(new_password, '新密码')
            u['password'] = hash_password(new_password)
            self._save()
            for tok, s in list(self._sessions.items()):
                if s.get('userId') == user_id and tok != keep_token:
                    self._sessions.pop(tok, None)
            return self._public(u)

    def update_profile(self, user_id, patch):
        with self._lock:
            u = self._find_id(user_id)
            if not u:
                raise AuthError('unauthorized', '登录已失效，请重新登录', 401)
            nm = str(patch.get('name', u['name'])).strip()
            if not nm:
                raise AuthError('invalid_name', '昵称不能为空')
            if len(nm) > 16:
                raise AuthError('invalid_name', '昵称最多 16 个字符')
            for x in self.users:
                if x['id'] != user_id and x['name'].lower() == nm.lower():
                    raise AuthError('name_taken', '已存在同名账户')
            u['name'] = nm
            if 'emoji' in patch:
                em = str(patch.get('emoji') or '').strip()[:8]
                if em:
                    u['emoji'] = em
            self._save()
            return self._public(u)

    # ---------- 管理员：账户管理 ----------
    def list_users(self, actor_id):
        with self._lock:
            self._require_admin(actor_id)
            return [self._public(u) for u in sorted(self.users, key=lambda x: x['createdAt'])]

    def create_user(self, actor_id, username, name, password, role='member', emoji=''):
        with self._lock:
            self._require_admin(actor_id)
            user = self._create(username, name, password, role=role, emoji=emoji)
            return self._public(user)

    def update_user(self, actor_id, target_id, patch, actor_token=None):
        with self._lock:
            actor = self._require_admin(actor_id)
            u = self._find_id(target_id)
            if not u:
                raise AuthError('not_found', '账户不存在', 404)
            new_username = patch.get('username', u['username'])
            new_name = patch.get('name', u['name'])
            new_role = patch.get('role', u['role'])
            new_role = 'admin' if new_role == 'admin' else 'member'
            new_password = patch.get('password')
            # 校验（密码只在修改时校验；用户名/昵称查重）
            uname = str(new_username or '').strip()
            if not USERNAME_RE.match(uname):
                raise AuthError('invalid_username', '用户名需为 2–20 位字母、数字、下划线、点或短横线')
            other = self._find_username(uname)
            if other and other['id'] != target_id:
                raise AuthError('username_taken', '该用户名已被使用')
            nm = str(new_name or '').strip()
            if not nm:
                raise AuthError('invalid_name', '昵称不能为空')
            if len(nm) > 16:
                raise AuthError('invalid_name', '昵称最多 16 个字符')
            for x in self.users:
                if x['id'] != target_id and x['name'].lower() == nm.lower():
                    raise AuthError('name_taken', '已存在同名账户')
            if new_role == 'member' and u['role'] == 'admin':
                admins = [x for x in self.users if x['role'] == 'admin']
                if len(admins) <= 1:
                    raise AuthError('last_admin', '至少需要保留一个管理员账户')
            if new_password not in (None, ''):
                _validate_password(new_password, '新密码')
            u['username'] = uname
            u['name'] = nm
            u['role'] = new_role
            if 'emoji' in patch:
                em = str(patch.get('emoji') or '').strip()[:8]
                if em:
                    u['emoji'] = em
            if new_password not in (None, ''):
                u['password'] = hash_password(new_password)
                keep = actor_token if target_id == actor['id'] else None
                for tok, s in list(self._sessions.items()):
                    if s.get('userId') == target_id and tok != keep:
                        self._sessions.pop(tok, None)
            self._save()
            return self._public(u)

    def delete_user(self, actor_id, target_id):
        with self._lock:
            self._require_admin(actor_id)
            u = self._find_id(target_id)
            if not u:
                raise AuthError('not_found', '账户不存在', 404)
            if target_id == actor_id:
                raise AuthError('cannot_delete_self', '不能删除当前登录账户')
            if u['role'] == 'admin' and sum(1 for x in self.users if x['role'] == 'admin') <= 1:
                raise AuthError('last_admin', '至少需要保留一个管理员账户')
            self.users = [x for x in self.users if x['id'] != target_id]
            self._save()
            for tok, s in list(self._sessions.items()):
                if s.get('userId') == target_id:
                    self._sessions.pop(tok, None)
            self.state_reset(target_id)
            return True

    def set_registration(self, actor_id, opened):
        with self._lock:
            self._require_admin(actor_id)
            self.registration_open = bool(opened)
            self._save()
            return self.registration_open

    # ---------- 学习状态（每账户一个 JSON 文件） ----------
    def _state_path(self, user_id):
        return os.path.join(self.states_dir, user_id + '.json')

    def state_get(self, user_id):
        with self._lock:
            path = self._state_path(user_id)
            try:
                with open(path, 'r', encoding='utf-8') as f:
                    data = json.load(f)
            except FileNotFoundError:
                return {'state': None, 'updatedAt': None}
            except Exception:
                return {'state': None, 'updatedAt': None}
            if isinstance(data, dict) and isinstance(data.get('state'), dict):
                return {'state': data['state'], 'updatedAt': data.get('updatedAt')}
            return {'state': None, 'updatedAt': None}

    def state_put(self, user_id, state):
        with self._lock:
            if not isinstance(state, dict):
                raise AuthError('bad_request', 'state 应为 JSON 对象')
            ts = utc_now()
            _atomic_write(self._state_path(user_id), {'version': 1, 'updatedAt': ts, 'state': state})
            return ts

    def state_reset(self, user_id):
        with self._lock:
            try:
                os.remove(self._state_path(user_id))
            except FileNotFoundError:
                pass
            return True

    def admin_state_get(self, actor_id, target_id):
        with self._lock:
            self._require_admin(actor_id)
            if not self._find_id(target_id):
                raise AuthError('not_found', '账户不存在', 404)
            return self.state_get(target_id)

    def admin_state_reset(self, actor_id, target_id):
        with self._lock:
            self._require_admin(actor_id)
            if not self._find_id(target_id):
                raise AuthError('not_found', '账户不存在', 404)
            return self.state_reset(target_id)
