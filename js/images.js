// 폴더 메모 이미지
// 메모 글에는 한 줄 '[이미지: 이름 #img_…]'만 남고, 그림은 기기(IndexedDB)와 드라이브 '이미지' 폴더에 따로.
// 넣을 때 긴 변 2000px로 줄여서 저장 공간·동기화 시간을 아낌. 다른 기기에서는 화면에 띄울 때 받아 옴
import { db } from './db.js';
import { drive } from './drive.js';

export const IMG_RE = /^\[이미지: (.*) #(img_[a-z0-9]+)\]$/;
export const imgLine = (name, id) => `[이미지: ${name.replace(/[\[\]#\n]/g, ' ').trim() || '이미지'} #${id}]`;
const urls = new Map(), loading = new Map();
const newId = () => 'img_' + Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

async function shrink(file, max = 2000) {
  const bmp = await createImageBitmap(file).catch(() => null);
  if (!bmp) return { blob: file, w: 0, h: 0 }; // 못 읽는 형식이면 그대로
  const k = Math.min(1, max / Math.max(bmp.width, bmp.height));
  const w = Math.round(bmp.width * k), h = Math.round(bmp.height * k);
  if (k === 1 && file.size < 800_000 && /image\/(jpeg|png|webp|gif)/.test(file.type)) return { blob: file, w, h };
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  c.getContext('2d').drawImage(bmp, 0, 0, w, h);
  const png = file.type === 'image/png' && file.size < 1_500_000; // 투명한 PNG는 PNG로
  const blob = await new Promise(r => c.toBlob(r, png ? 'image/png' : 'image/jpeg', 0.86));
  return { blob, w, h };
}

export const images = {
  // 파일 하나를 저장하고 메모에 넣을 줄을 돌려줌
  async add(file) {
    const { blob, w, h } = await shrink(file);
    const id = newId(), name = (file.name || '이미지').replace(/\.[a-z0-9]+$/i, '') || '이미지';
    await db.putImage({ id, name, type: blob.type, blob, w, h, createdAt: Date.now(), driveId: null });
    urls.set(id, URL.createObjectURL(blob));
    return imgLine(name, id);
  },
  // 화면에 띄울 주소. 이 기기에 없으면 드라이브에서 받아 옴
  async url(id) {
    if (urls.has(id)) return urls.get(id);
    if (!loading.has(id)) loading.set(id, (async () => {
      let rec = await db.getImage(id);
      if (!rec) {
        if (!drive.hasValidToken()) throw new Error('드라이브에 연결하면 보여요');
        const f = await drive.findImage(id); if (!f) throw new Error('드라이브에서 찾지 못했어요');
        const blob = await drive.downloadBlob(f.id);
        rec = { id, name: f.name, type: blob.type, blob, createdAt: Date.now(), driveId: f.id };
        await db.putImage(rec);
      }
      const u = URL.createObjectURL(rec.blob); urls.set(id, u); return u;
    })().finally(() => loading.delete(id)));
    return loading.get(id);
  },
  // AI에 보낼 base64 (긴 변 1568px 이하 JPEG)
  async forAI(id) {
    await this.url(id);
    const rec = await db.getImage(id);
    const { blob } = await shrink(new File([rec.blob], 'x', { type: rec.type }), 1568);
    const b64 = await new Promise(r => { const fr = new FileReader(); fr.onload = () => r(String(fr.result).split(',')[1]); fr.readAsDataURL(blob); });
    return { media_type: blob.type || 'image/jpeg', data: b64, name: rec.name };
  },
  // 동기화 때: 아직 드라이브에 없는 이미지를 올림
  async upload(rootId) {
    const todo = (await db.allImages()).filter(r => !r.driveId);
    if (!todo.length) return;
    const folder = await drive.ensureImageFolder(rootId);
    for (const r of todo) {
      const ext = r.type === 'image/png' ? 'png' : r.type === 'image/gif' ? 'gif' : r.type === 'image/webp' ? 'webp' : 'jpg';
      const f = await drive.uploadBlob({ name: `${r.name}.${ext}`, parent: folder, props: { writerRole: 'image', imageId: r.id }, blob: r.blob });
      await db.putImage({ ...r, driveId: f.id });
    }
  },
};
