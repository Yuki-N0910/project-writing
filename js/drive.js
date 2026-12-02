// 구글 드라이브 저장소 어댑터.
// drive.file 범위만 쓰므로 이 앱이 만든 파일만 보고, 다른 드라이브 파일은 건드릴 수 없다.
// 원고는 드라이브에 평범한 폴더 + .txt 파일로 저장되어 앱 없이도 열어볼 수 있다.
const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const FOLDER = 'application/vnd.google-apps.folder';
const FIELDS = 'id,name,mimeType,parents,appProperties,version,modifiedTime,trashed';
const TOKEN_KEY = 'writer.driveToken';

export class AuthError extends Error {}

let tokenClient = null;
let token = null;

function loadGis() {
  if (window.google?.accounts?.oauth2) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const s = document.createElement('script');
    s.src = 'https://accounts.google.com/gsi/client';
    s.async = true;
    s.onload = resolve;
    s.onerror = () => reject(new Error('구글 로그인 스크립트를 불러오지 못했습니다'));
    document.head.appendChild(s);
  });
}

function savedToken() {
  try {
    const t = JSON.parse(localStorage.getItem(TOKEN_KEY));
    if (t && t.expiresAt > Date.now() + 60_000) return t;
  } catch {}
  return null;
}

export const drive = {
  isConnected: () => !!(token || savedToken()),
  hasValidToken() { token = token && token.expiresAt > Date.now() + 60_000 ? token : savedToken(); return !!token; },

  // 반드시 버튼 클릭 같은 사용자 동작 안에서 호출해야 팝업이 막히지 않는다
  async connect(clientId, { silent = false } = {}) {
    await loadGis();
    return new Promise((resolve, reject) => {
      tokenClient = google.accounts.oauth2.initTokenClient({
        client_id: clientId,
        scope: SCOPE,
        callback: resp => {
          if (resp.error) return reject(new AuthError(resp.error));
          token = { access: resp.access_token, expiresAt: Date.now() + (resp.expires_in - 60) * 1000 };
          localStorage.setItem(TOKEN_KEY, JSON.stringify(token));
          resolve();
        },
        error_callback: err => reject(new AuthError(err?.type || '로그인 취소')),
      });
      tokenClient.requestAccessToken({ prompt: silent ? '' : 'consent' });
    });
  },

  disconnect() {
    const t = token || savedToken();
    if (t && window.google?.accounts?.oauth2) google.accounts.oauth2.revoke(t.access, () => {});
    token = null;
    localStorage.removeItem(TOKEN_KEY);
  },

  async req(url, opts = {}) {
    if (!this.hasValidToken()) throw new AuthError('로그인이 만료되었습니다');
    const res = await fetch(url, { ...opts, headers: { ...(opts.headers || {}), Authorization: `Bearer ${token.access}` } });
    if (res.status === 401) { token = null; localStorage.removeItem(TOKEN_KEY); throw new AuthError('로그인이 만료되었습니다'); }
    if (!res.ok) throw new Error(`드라이브 오류 ${res.status}: ${(await res.text()).slice(0, 200)}`);
    return res;
  },

  async me() {
    const r = await (await this.req(`${API}/about?fields=user(displayName,emailAddress,photoLink)`)).json();
    return r.user || null;
  },

  async ensureRoot() {
    const q = encodeURIComponent(`appProperties has { key='writerRole' and value='root' } and trashed=false`);
    const r = await (await this.req(`${API}/files?q=${q}&fields=files(id,name)&spaces=drive`)).json();
    if (r.files?.length) return r.files[0].id;
    const f = await (await this.req(`${API}/files?fields=id`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '글쓰기 (Writer)', mimeType: FOLDER, appProperties: { writerRole: 'root' } }),
    })).json();
    return f.id;
  },

  async listAll() {
    const q = encodeURIComponent(`appProperties has { key='app' and value='writer' } and trashed=false`);
    const files = [];
    let pageToken = '';
    do {
      const r = await (await this.req(`${API}/files?q=${q}&pageSize=1000&spaces=drive&fields=nextPageToken,files(${FIELDS})${pageToken ? `&pageToken=${pageToken}` : ''}`)).json();
      files.push(...(r.files || []));
      pageToken = r.nextPageToken || '';
    } while (pageToken);
    return files;
  },

  async getMeta(id) {
    return (await this.req(`${API}/files/${id}?fields=${FIELDS}`)).json();
  },

  async download(id) {
    return (await this.req(`${API}/files/${id}?alt=media`)).text();
  },

  async create({ name, parent, isFolder, props, text }) {
    const meta = { name, parents: [parent], appProperties: { app: 'writer', ...props } };
    if (isFolder) {
      meta.mimeType = FOLDER;
      return (await this.req(`${API}/files?fields=${FIELDS}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(meta),
      })).json();
    }
    meta.mimeType = 'text/plain';
    return (await this.req(`${UPLOAD}/files?uploadType=multipart&fields=${FIELDS}`, {
      method: 'POST', body: multipart(meta, text ?? ''),
      headers: { 'Content-Type': `multipart/related; boundary=${BOUNDARY}` },
    })).json();
  },

  async update(id, { name, props, trashed, addParent, removeParent, text }) {
    const meta = {};
    if (name !== undefined) meta.name = name;
    if (props) meta.appProperties = props;
    if (trashed !== undefined) meta.trashed = trashed;
    const params = new URLSearchParams({ fields: FIELDS });
    if (addParent && addParent !== removeParent) { params.set('addParents', addParent); if (removeParent) params.set('removeParents', removeParent); }
    if (text === undefined) {
      return (await this.req(`${API}/files/${id}?${params}`, {
        method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(meta),
      })).json();
    }
    params.set('uploadType', 'multipart');
    return (await this.req(`${UPLOAD}/files/${id}?${params}`, {
      method: 'PATCH', body: multipart(meta, text),
      headers: { 'Content-Type': `multipart/related; boundary=${BOUNDARY}` },
    })).json();
  },
};

const BOUNDARY = 'writer-' + Math.random().toString(36).slice(2);
function multipart(meta, text) {
  return `--${BOUNDARY}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n` +
    `--${BOUNDARY}\r\nContent-Type: text/plain; charset=UTF-8\r\n\r\n${text}\r\n--${BOUNDARY}--`;
}
