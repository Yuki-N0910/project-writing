// 구글 드라이브 저장소 어댑터.
// drive.file 범위만 쓰므로 이 앱이 만든 파일만 보고, 다른 드라이브 파일은 건드릴 수 없다.
// 원고는 드라이브에 평범한 폴더 + .txt 파일로 저장되어 앱 없이도 열어볼 수 있다.
const API = 'https://www.googleapis.com/drive/v3';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3';
const SCOPE = 'https://www.googleapis.com/auth/drive.file';
const FOLDER = 'application/vnd.google-apps.folder';
const FIELDS = 'id,name,mimeType,parents,appProperties,version,modifiedTime,createdTime,trashed';
const TOKEN_KEY = 'writer.driveToken';

export class AuthError extends Error {}

let token = null;

function savedToken() {
  try {
    const t = JSON.parse(localStorage.getItem(TOKEN_KEY));
    if (t && t.expiresAt > Date.now() + 60_000) return t;
  } catch {}
  return null;
}

// 앱 주소 (구글 콘솔의 '승인된 리디렉션 URI'에 이 주소를 그대로 넣어야 함)
export const redirectUri = () => location.origin + location.pathname.replace(/index\.html$/, '');

export const drive = {
  isConnected: () => !!(token || savedToken()),
  hasValidToken() { token = token && token.expiresAt > Date.now() + 60_000 ? token : savedToken(); return !!token; },

  // 팝업 대신 구글 로그인 화면으로 이동했다가 앱으로 돌아오는 방식 (아이패드 홈 화면 앱에서도 동작)
  connect(clientId, { silent = false } = {}) {
    const state = Math.random().toString(36).slice(2) + Date.now().toString(36);
    localStorage.setItem('writer.oauthState', state);
    const p = new URLSearchParams({
      client_id: clientId, redirect_uri: redirectUri(), response_type: 'token',
      scope: SCOPE, include_granted_scopes: 'true', state,
    });
    const hint = (() => { try { return JSON.parse(localStorage.getItem('writer.user'))?.emailAddress; } catch { return null; } })();
    if (hint) p.set('login_hint', hint);
    if (silent && hint) p.set('prompt', 'none');
    location.assign('https://accounts.google.com/o/oauth2/v2/auth?' + p);
    return new Promise(() => {});
  },

  // 구글에서 돌아왔을 때 주소의 #access_token=... 을 읽고 주소를 깨끗하게 정리
  handleRedirect() {
    if (!location.hash.includes('access_token=') && !location.hash.includes('error=')) return null;
    const h = new URLSearchParams(location.hash.slice(1));
    history.replaceState(null, '', location.pathname + location.search);
    const expected = localStorage.getItem('writer.oauthState');
    localStorage.removeItem('writer.oauthState');
    if (h.get('error')) return { error: h.get('error') };
    if (!expected || h.get('state') !== expected) return { error: 'state_mismatch' };
    token = { access: h.get('access_token'), expiresAt: Date.now() + (Number(h.get('expires_in') || 3600) - 60) * 1000 };
    localStorage.setItem(TOKEN_KEY, JSON.stringify(token));
    return { ok: true };
  },

  disconnect() {
    const t = token || savedToken();
    if (t) fetch('https://oauth2.googleapis.com/revoke?token=' + encodeURIComponent(t.access), { method: 'POST' }).catch(() => {});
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

  // 앱 설정 파일(아이콘 등)은 원고 목록에 섞이지 않게 app=writer 표시 없이 writerRole로만 구분
  async findRole(role) {
    const q = encodeURIComponent(`appProperties has { key='writerRole' and value='${role}' } and trashed=false`);
    const r = await (await this.req(`${API}/files?q=${q}&fields=files(${FIELDS})&spaces=drive`)).json();
    return r.files?.[0] || null;
  },
  async downloadDataUrl(id) {
    const blob = await (await this.req(`${API}/files/${id}?alt=media`)).blob();
    return new Promise(res => { const fr = new FileReader(); fr.onload = () => res(fr.result); fr.readAsDataURL(blob); });
  },
  async uploadImage({ id, name, parent, props, dataUrl }) {
    const blob = await (await fetch(dataUrl)).blob();
    const meta = id ? { name, appProperties: props } : { name, parents: [parent], appProperties: props, mimeType: blob.type };
    const body = new Blob([`--${BOUNDARY}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${BOUNDARY}\r\nContent-Type: ${blob.type}\r\n\r\n`, blob, `\r\n--${BOUNDARY}--`]);
    const url = id ? `${UPLOAD}/files/${id}?uploadType=multipart&fields=${FIELDS}` : `${UPLOAD}/files?uploadType=multipart&fields=${FIELDS}`;
    return (await this.req(url, { method: id ? 'PATCH' : 'POST', body, headers: { 'Content-Type': `multipart/related; boundary=${BOUNDARY}` } })).json();
  },

  // 폴더 메모 이미지: 프로젝트 폴더 안 '이미지' 폴더에 따로 (원고 목록에는 안 섞임)
  async ensureImageFolder(rootId) {
    const f = await this.findRole('images');
    if (f) return f.id;
    return (await (await this.req(`${API}/files?fields=${FIELDS}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: '이미지', mimeType: FOLDER, appProperties: { writerRole: 'images' }, parents: [rootId] }),
    })).json()).id;
  },
  async findImage(imageId) {
    const q = encodeURIComponent(`appProperties has { key='imageId' and value='${imageId}' } and trashed=false`);
    const r = await (await this.req(`${API}/files?q=${q}&fields=files(${FIELDS})&spaces=drive`)).json();
    return r.files?.[0] || null;
  },
  async downloadBlob(id) { return (await this.req(`${API}/files/${id}?alt=media`)).blob(); },
  async uploadBlob({ name, parent, props, blob }) {
    const meta = { name, parents: [parent], appProperties: props, mimeType: blob.type };
    const body = new Blob([`--${BOUNDARY}\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n${JSON.stringify(meta)}\r\n--${BOUNDARY}\r\nContent-Type: ${blob.type}\r\n\r\n`, blob, `\r\n--${BOUNDARY}--`]);
    return (await this.req(`${UPLOAD}/files?uploadType=multipart&fields=${FIELDS}`, { method: 'POST', body, headers: { 'Content-Type': `multipart/related; boundary=${BOUNDARY}` } })).json();
  },

  // 내 드라이브 / Writing Something / 프로젝트 폴더
  // 새 기기에서 로그인하면 이 구조를 찾아서 그대로 띄우고, 없을 때만 새로 만든다.
  async ensureRoot() {
    const mk = async (name, role, parent) => (await this.req(`${API}/files?fields=${FIELDS}`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name, mimeType: FOLDER, appProperties: { writerRole: role }, ...(parent ? { parents: [parent] } : {}) }),
    })).json();
    const container = (await this.findRole('container')) || (await mk('Writing Something', 'container'));
    let root = await this.findRole('root');
    if (!root) root = await mk(localStorage.getItem('writer.projectName') || '원고', 'root', container.id);
    else if (!root.parents?.includes(container.id)) {
      // 예전 버전이 내 드라이브 맨 위에 만든 프로젝트 폴더를 Writing Something 안으로 옮김
      await this.update(root.id, { addParent: container.id, removeParent: root.parents?.[0] });
    }
    return root.id;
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
