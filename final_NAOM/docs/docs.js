/* ==========================================================
 * 나:옴 Documentation — docs.js
 *  - 누구나: 내용을 읽고 PDF로 저장
 *  - 가민만: 페이지 아래 "편집" → 구글 로그인 → 섹션 편집
 *    (가족 명단의 가민 이메일과 같을 때만 편집이 열리고,
 *     Firestore 규칙도 가민만 저장할 수 있게 막아요)
 *  - 저장한 내용은 Firestore 에 있고, 없으면 content.json 을 보여 줘요
 * ========================================================== */

const DOCS_CONFIG = {
  firebase: {
    apiKey: "AIzaSyBtYMGMekaNZ8ZSCWLJeiboSbNIxn9onjM",
    authDomain: "naom-f336b.firebaseapp.com",
    projectId: "naom-f336b",
    storageBucket: "naom-f336b.firebasestorage.app",
    messagingSenderId: "463532041717",
    appId: "1:463532041717:web:93c879a5cf1effcd56acbc",
  },
  family: 'naom-family',
  editor: 'me',           // 가족 명단에서 편집할 수 있는 사람 (me = 가민)
  fbVersion: '12.11.0',
  imageMax: 1400,         // 올리는 사진의 가장 긴 변 (px)
  imageLimit: 900 * 1000, // 사진 한 장 최대 크기 (Firestore 문서 한도 1MB 아래)
};

const $ = s => document.querySelector(s);
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);

const CONTENT_VERSION = 2;
const DOCS_URL = 'https://andain1006.github.io/Homework_InteractiveDesign_-/final_NAOM/docs/';
let content = null;        // { title, subtitle, course, demoUrl, sections: [...] }
let fb = null;             // { fs, db, au, auth }
let editing = false;
let mediaCache = {};       // 'fs:<id>' → data URL

/* ---------- Firebase ---------- */
async function firebase() {
  if (fb) return fb;
  const base = `https://www.gstatic.com/firebasejs/${DOCS_CONFIG.fbVersion}`;
  const appMod = await import(`${base}/firebase-app.js`);
  const fs = await import(`${base}/firebase-firestore.js`);
  const au = await import(`${base}/firebase-auth.js`);
  const app = appMod.initializeApp(DOCS_CONFIG.firebase, 'docs');
  fb = { fs, au, db: fs.getFirestore(app), auth: au.getAuth(app) };
  return fb;
}
const docRef = (...path) => fb.fs.doc(fb.db, 'families', DOCS_CONFIG.family, ...path);

/* ---------- 내용 불러오기 ---------- */
async function loadContent() {
  try {
    await firebase();
    const snap = await fb.fs.getDoc(docRef('docs', 'content'));
    if (snap.exists() && snap.data().json) {
      const saved = JSON.parse(snap.data().json);
      if ((saved.version || 1) >= CONTENT_VERSION) return saved; // 예전 구조로 저장된 내용은 쓰지 않아요
    }
  } catch (e) { console.warn('저장된 내용을 못 불러와서 기본 내용을 보여 줘요', e); }
  const r = await fetch('content.json', { cache: 'no-store' });
  return r.json();
}
async function mediaSrc(src) {
  if (!src.startsWith('fs:')) return src;
  if (mediaCache[src]) return mediaCache[src];
  try {
    const snap = await fb.fs.getDoc(docRef('docs_media', src.slice(3)));
    mediaCache[src] = snap.exists() ? snap.data().data : '';
  } catch (e) { mediaCache[src] = ''; }
  return mediaCache[src];
}

/* ---------- 간단한 글 → HTML ---------- */
function inline(t) {
  return esc(t)
    .replace(/\[나:옴\](?!\()/g, '<span class="brand">나<i>:</i>옴</span>')
    .replace(/==(.+?)==/g, '<mark>$1</mark>')
    .replace(/\*\*(.+?)\*\*/g, '<b>$1</b>')
    .replace(/`(.+?)`/g, '<code>$1</code>')
    .replace(/\[(.+?)\]\((https?:\/\/[^\s)]+)\)/g, '<a href="$2" target="_blank" rel="noopener">$1</a>');
}
function renderText(src) {
  return String(src || '').trim().split(/\n\s*\n/).map(block => {
    const lines = block.split('\n').map(l => l.trimEnd()).filter(Boolean);
    if (lines.every(l => l.trim().startsWith('|'))) {
      const cells = l => l.trim().replace(/^\||\|$/g, '').split('|').map(c => c.trim());
      const rows = lines.filter(l => !/^\|?\s*:?-{2,}/.test(l.trim().replace(/^\|/, '')));
      const [head, ...body] = rows;
      if (cells(head).length === 2) {
        const [h1, h2] = cells(head);
        return `<div class="pairs"><div class="ph"><span>${inline(h1)}</span><span></span><span>${inline(h2)}</span></div>${body.map(r => { const [a1, a2] = cells(r); return `<div class="pair"><div class="before">${inline(a1)}</div><div class="arrow">→</div><div class="after">${inline(a2 || '')}</div></div>`; }).join('')}</div>`;
      }
      return `<table><thead><tr>${cells(head).map(c => `<th>${inline(c)}</th>`).join('')}</tr></thead><tbody>${body.map(r => `<tr>${cells(r).map(c => `<td>${inline(c)}</td>`).join('')}</tr>`).join('')}</tbody></table>`;
    }
    if (lines.every(l => /^[-*] /.test(l.trim()))) return `<ul>${lines.map(l => `<li>${inline(l.trim().slice(2))}</li>`).join('')}</ul>`;
    if (lines.every(l => /^\d+\. /.test(l.trim()))) return `<ol>${lines.map(l => `<li>${inline(l.trim().replace(/^\d+\. /, ''))}</li>`).join('')}</ol>`;
    return `<p>${lines.map(inline).join('<br>')}</p>`;
  }).join('');
}

/* ---------- 영상 주소 → 넣을 수 있는 주소 ---------- */
function videoEmbed(url) {
  let m = url.match(/(?:youtube\.com\/(?:watch\?v=|shorts\/|embed\/)|youtu\.be\/)([\w-]{6,})/);
  if (m) return `https://www.youtube.com/embed/${m[1]}`;
  m = url.match(/drive\.google\.com\/file\/d\/([\w-]+)/) || url.match(/drive\.google\.com\/open\?id=([\w-]+)/);
  if (m) return `https://drive.google.com/file/d/${m[1]}/preview`;
  return null;
}

const FLOW = `<div class="flow" aria-label="나:옴 흐름">
  <div class="box door"><b>현관 아이패드</b>몸짓을 알아보고<br>2~3초 영상을 녹화한다</div>
  <div class="arrow">→</div>
  <div class="box"><b>가족 공유 기록</b>집이면 외출, 밖이면 귀가로<br>자동 기록하고 알림을 보낸다</div>
  <div class="arrow">→</div>
  <div class="phones">
    <div class="box kids"><b>가민 · 지홍 폰</b>서로의 외출·귀가·메모 알림</div>
    <div class="box parents"><b>엄마 · 아빠 폰</b>기록과 하루 코멘트, 원할 때 귀가 알림</div>
  </div>
</div>`;
const GESTURES = `<div class="gestures">
  <div class="g"><div class="em" style="background:var(--butter)">👋</div><b>손바닥 흔들기</b><span>집이면 외출 · 밖이면 귀가</span><span class="who" style="background:var(--butter-soft)">🙋‍♂️ 지홍</span></div>
  <div class="g"><div class="em" style="background:var(--leaf)">✌️</div><b>V 흔들기</b><span>집이면 외출 · 밖이면 귀가</span><span class="who" style="background:var(--leaf-soft)">🙋‍♀️ 가민</span></div>
  <div class="g"><div class="em" style="background:var(--cocoa)">👊</div><b>정면 주먹 1초</b><span>운동 다녀올게</span><span class="who" style="background:var(--cocoa-soft)">🙋‍♀️ 가민</span></div>
</div>`;
const TONES = ['butter', 'leaf', 'cocoa'];

/* ---------- 그리기 ---------- */
async function render() {
  document.title = `${content.title} – Documentation`;
  $('#course').textContent = content.course || '';
  // 예전 문구로 저장돼 있으면 새 문구로 바꿔 보여 줘요 (저장된 다른 내용은 그대로)
  if (!content.tagline || content.tagline === '현관에서 보내는 두 글자 인사') content.tagline = '외출 · 귀가 알림 웹앱';
  $('#tagline').textContent = content.tagline;
  const docsUrl = content.docsUrl || DOCS_URL;
  $('#docsLink').href = docsUrl;
  $('#docsLink').textContent = docsUrl;
  $('#subtitle').textContent = content.subtitle || '';
  $('#demoLink').href = content.demoUrl;
  $('#demoPrint').href = content.demoUrl;
  $('#demoPrintUrl').textContent = content.demoUrl;
  $('#toc').innerHTML = content.sections.map((s, i) => `<a href="#${esc(s.id)}"><b>${i + 1}</b>${esc(s.title)}</a>`).join('');
  const out = [];
  for (let i = 0; i < content.sections.length; i++) {
    const s = content.sections[i];
    const media = s.media || [];
    const images = media.filter(m => m.type !== 'video'), videos = media.filter(m => m.type === 'video');
    const side = images.length > 0;              // 사진이 있으면 → 글 옆에 크게
    const imgHTML = (await Promise.all(images.map(mediaHTML))).join('');
    const vidHTML = (await Promise.all(videos.map(mediaHTML))).join('');
    const slot = editing && !media.length ? `<button type="button" class="slot no-print" data-edit="${esc(s.id)}">＋ 사진·영상 넣기</button>` : '';
    out.push(`
    <section class="sec tone-${TONES[i % 3]} ${side ? 'has-media' : ''} ${!side && !slot ? 'centered' : ''}" id="${esc(s.id)}">
      <div class="wrap">
        <div class="sec-label">
          <span class="num">${String(i + 1).padStart(2, '0')}</span>
          <span class="name">${esc(s.title)}</span>
          ${editing ? `<button type="button" class="edit-link no-print" data-edit="${esc(s.id)}">편집</button>` : ''}
        </div>
        ${s.headline ? `<h2 class="headline">${inline(s.headline)}</h2>` : ''}
        ${s.gestures ? GESTURES : ''}
        <div class="sec-grid ${side || slot ? 'side' : ''}">
          <div class="text">${renderText(s.body)}</div>
          ${side ? `<div class="media side-media count-${Math.min(images.length, 3)}">${imgHTML}</div>` : slot}
        </div>
        ${s.diagram ? FLOW : ''}
        ${vidHTML ? `<div class="media wide">${vidHTML}</div>` : ''}
        ${s.note ? `<p class="note">${inline(s.note)}</p>` : ''}
      </div>
    </section>`);
  }
  $('#sections').innerHTML = out.join('');
  document.querySelectorAll('.side-media').forEach(arrangeMedia);
}

// 세로로 긴 사진(폰 캡처 등)은 옆으로 넘겨 보는 슬라이드로 모아요
async function arrangeMedia(box) {
  const figs = [...box.querySelectorAll(':scope > figure')];
  await Promise.all(figs.map(f => {
    const img = f.querySelector('img');
    return !img || img.complete ? null : new Promise(r => { img.addEventListener('load', r, { once: true }); img.addEventListener('error', r, { once: true }); });
  }));
  const tall = figs.filter(f => { const i = f.querySelector('img'); return i && i.naturalHeight > i.naturalWidth * 1.25; });
  if (!tall.length) return;
  const slider = document.createElement('div');
  slider.className = 'slider' + (tall.length === 1 ? ' single' : '');
  slider.innerHTML = `<div class="track"></div>${tall.length > 2 ? `
    <button type="button" class="nav prev no-print" aria-label="이전 사진">‹</button>
    <button type="button" class="nav next no-print" aria-label="다음 사진">›</button>
    <div class="count no-print"></div>` : ''}`;
  tall[0].before(slider);
  const track = slider.querySelector('.track');
  tall.forEach(f => track.appendChild(f));
  if (tall.length <= 2) return;
  const step = () => track.querySelector('figure').getBoundingClientRect().width + 22;
  const update = () => {
    const first = Math.round(track.scrollLeft / step()) + 1;
    slider.querySelector('.count').textContent = `${first}–${Math.min(first + 1, tall.length)} / ${tall.length}`;
    slider.querySelector('.prev').disabled = track.scrollLeft < 4;
    slider.querySelector('.next').disabled = track.scrollLeft + track.clientWidth > track.scrollWidth - 4;
  };
  slider.querySelector('.prev').addEventListener('click', () => track.scrollBy({ left: -step(), behavior: 'smooth' }));
  slider.querySelector('.next').addEventListener('click', () => track.scrollBy({ left: step(), behavior: 'smooth' }));
  track.addEventListener('scroll', () => requestAnimationFrame(update), { passive: true });
  update();
}
async function mediaHTML(m) {
  const cap = m.caption ? `<figcaption>${esc(m.caption)}</figcaption>` : '';
  if (m.type === 'video') {
    const emb = videoEmbed(m.src);
    const player = emb ? `<iframe src="${esc(emb)}" allowfullscreen loading="lazy" title="${esc(m.caption || '영상')}"></iframe>` : `<a href="${esc(m.src)}" target="_blank" rel="noopener">▶ 영상 보기</a>`;
    return `<figure>${player}<a class="print-link" href="${esc(m.src)}">▶ 영상 보기<span>${esc(m.src)}</span></a>${cap}</figure>`;
  }
  const src = await mediaSrc(m.src);
  return src ? `<figure><img src="${esc(src)}" alt="${esc(m.caption || '')}" decoding="async">${cap}</figure>` : '';
}

/* ---------- 편집 권한 (가민만) ---------- */
async function startEdit() {
  try {
    await firebase();
    const { au, auth } = fb;
    if (!auth.currentUser) {
      const provider = new au.GoogleAuthProvider();
      provider.setCustomParameters({ prompt: 'select_account' });
      await au.signInWithPopup(auth, provider);
    }
    await checkEditor(auth.currentUser);
  } catch (e) {
    if (e && e.code === 'auth/popup-closed-by-user') return;
    console.error(e);
    toast('로그인하지 못했어요' + (e && e.code ? ` (${e.code})` : ''));
  }
}
async function checkEditor(user) {
  if (!user) return false;
  let ok = false;
  try {
    const snap = await fb.fs.getDoc(docRef('config', 'roster'));
    const want = snap.exists() ? String(snap.data()[DOCS_CONFIG.editor] || '').trim().toLowerCase() : '';
    ok = !!want && want === String(user.email || '').trim().toLowerCase();
  } catch (e) { ok = false; } // 가족이 아니면 명단을 읽을 수도 없어요
  if (!ok) {
    await fb.au.signOut(fb.auth);
    toast('이 계정에는 편집 권한이 없어요');
    return false;
  }
  editing = true;
  document.body.classList.add('editing');
  $('#editBar').hidden = false;
  $('#editWho').textContent = user.email;
  await render();
  return true;
}
async function endEdit() {
  editing = false;
  $('#editBar').hidden = true;
  if (fb && fb.auth.currentUser) await fb.au.signOut(fb.auth);
  render();
}

/* ---------- 섹션 편집 패널 ---------- */
let draft = null; // { id, media: [{type, src, caption, _data?}] }
function openPanel(id) {
  const s = content.sections.find(x => x.id === id);
  draft = { id, media: (s.media || []).map(m => ({ ...m })) };
  $('#panelTitle').textContent = `“${s.title}” 편집`;
  $('#fTitle').value = s.title;
  $('#fHead').value = s.headline || '';
  $('#fBody').value = s.body || '';
  $('#fNote').value = s.note || '';
  $('#fUrl').value = '';
  drawDraftMedia();
  $('#panel').hidden = false;
  $('#scrim').hidden = false;
  $('#fBody').focus();
}
function closePanel() { $('#panel').hidden = true; $('#scrim').hidden = true; draft = null; }
async function drawDraftMedia() {
  const list = $('#fMedia');
  if (!draft.media.length) { list.innerHTML = '<li class="empty-note" style="border:0;display:block;padding:0">아직 없어요</li>'; return; }
  const rows = [];
  for (let i = 0; i < draft.media.length; i++) {
    const m = draft.media[i];
    const thumb = m.type === 'video' ? '<div class="thumb">▶</div>'
      : `<img class="thumb" src="${esc(m._data || await mediaSrc(m.src))}" alt="">`;
    rows.push(`<li>${thumb}<input class="field" data-cap="${i}" value="${esc(m.caption || '')}" placeholder="설명 한 줄"><div class="ctrl">
      <button type="button" data-up="${i}" aria-label="위로" ${i === 0 ? 'disabled' : ''}>↑</button>
      <button type="button" data-down="${i}" aria-label="아래로" ${i === draft.media.length - 1 ? 'disabled' : ''}>↓</button>
      <button type="button" data-del="${i}" aria-label="빼기">✕</button></div></li>`);
  }
  list.innerHTML = rows.join('');
}
function shrink(file) {
  return new Promise((res, rej) => {
    const img = new Image();
    img.onload = () => {
      const k = Math.min(1, DOCS_CONFIG.imageMax / Math.max(img.width, img.height));
      const c = document.createElement('canvas');
      c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
      c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
      let q = 0.86, out = c.toDataURL('image/jpeg', q);
      while (out.length > DOCS_CONFIG.imageLimit && q > 0.4) { q -= 0.1; out = c.toDataURL('image/jpeg', q); }
      URL.revokeObjectURL(img.src);
      out.length > DOCS_CONFIG.imageLimit ? rej(new Error('too-big')) : res(out);
    };
    img.onerror = () => rej(new Error('bad-image'));
    img.src = URL.createObjectURL(file);
  });
}
async function savePanel() {
  const btn = $('#panelSave');
  btn.disabled = true; btn.textContent = '저장 중…';
  try {
    $('#fMedia').querySelectorAll('[data-cap]').forEach(inp => { draft.media[+inp.dataset.cap].caption = inp.value.trim(); });
    // 새로 올린 사진 먼저 저장
    for (const m of draft.media) {
      if (m._data) {
        const id = uid();
        await fb.fs.setDoc(docRef('docs_media', id), { data: m._data, time: Date.now() });
        mediaCache['fs:' + id] = m._data;
        m.src = 'fs:' + id;
        delete m._data;
      }
    }
    const s = content.sections.find(x => x.id === draft.id);
    const removed = (s.media || []).filter(m => m.src.startsWith('fs:') && !draft.media.some(d => d.src === m.src));
    s.title = $('#fTitle').value.trim() || s.title;
    s.headline = $('#fHead').value.trim();
    s.body = $('#fBody').value;
    s.note = $('#fNote').value.trim();
    s.media = draft.media;
    content.version = CONTENT_VERSION;
    await fb.fs.setDoc(docRef('docs', 'content'), { json: JSON.stringify(content), time: Date.now() });
    for (const m of removed) await fb.fs.deleteDoc(docRef('docs_media', m.src.slice(3))).catch(() => {});
    closePanel();
    await render();
    toast('저장했어요');
  } catch (e) {
    console.error(e);
    toast(e && e.code === 'permission-denied' ? '저장 권한이 없어요 (Firestore 규칙을 확인해 주세요)' : '저장하지 못했어요');
  } finally { btn.disabled = false; btn.textContent = '저장'; }
}

/* ---------- 작은 도우미 ---------- */
let toastTimer = null;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg; t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { t.hidden = true; }, 2600);
}

/* ---------- 시작 ---------- */
(async () => {
  content = await loadContent();
  await render();

  // PDF로 저장: 사진이 모두 불러와진 뒤에 인쇄 창을 열어요 (안 그러면 사진이 빈 선으로 나와요)
  $('#printBtn').addEventListener('click', async () => {
    const imgs = [...document.querySelectorAll('.media img')];
    imgs.forEach(i => { i.loading = 'eager'; });
    await Promise.all(imgs.map(i => i.complete && i.naturalWidth ? null : new Promise(r => { i.addEventListener('load', r, { once: true }); i.addEventListener('error', r, { once: true }); setTimeout(r, 8000); })));
    window.print();
  });
  // 사진을 누르면 크게 보기
  $('#sections').addEventListener('click', e => {
    const img = e.target.closest('.media img');
    if (!img || editing && e.target.closest('[data-edit]')) return;
    const box = document.createElement('div');
    box.className = 'lightbox';
    box.setAttribute('role', 'dialog');
    box.setAttribute('aria-label', '사진 크게 보기');
    const cap = img.closest('figure')?.querySelector('figcaption')?.textContent || '';
    box.innerHTML = `<button type="button" aria-label="닫기">✕</button><img src="${esc(img.src)}" alt="${esc(img.alt)}">${cap ? `<p>${esc(cap)}</p>` : ''}`;
    const close = () => { box.remove(); document.removeEventListener('keydown', onKey); };
    const onKey = ev => { if (ev.key === 'Escape') close(); };
    box.addEventListener('click', close);
    document.addEventListener('keydown', onKey);
    document.body.appendChild(box);
  });
  $('#editLogin').addEventListener('click', startEdit);
  $('#editDone').addEventListener('click', endEdit);
  $('#sections').addEventListener('click', e => { const b = e.target.closest('[data-edit]'); if (b) openPanel(b.dataset.edit); });
  $('#panelClose').addEventListener('click', closePanel);
  $('#panelCancel').addEventListener('click', closePanel);
  $('#scrim').addEventListener('click', closePanel);
  $('#panelSave').addEventListener('click', savePanel);
  $('#fMedia').addEventListener('click', e => {
    const b = e.target.closest('button');
    if (!b) return;
    $('#fMedia').querySelectorAll('[data-cap]').forEach(inp => { draft.media[+inp.dataset.cap].caption = inp.value; });
    const m = draft.media;
    if (b.dataset.del) m.splice(+b.dataset.del, 1);
    if (b.dataset.up) { const i = +b.dataset.up; [m[i - 1], m[i]] = [m[i], m[i - 1]]; }
    if (b.dataset.down) { const i = +b.dataset.down; [m[i + 1], m[i]] = [m[i], m[i + 1]]; }
    drawDraftMedia();
  });
  $('#fImage').addEventListener('change', async e => {
    for (const f of e.target.files) {
      try { draft.media.push({ type: 'image', src: '', caption: '', _data: await shrink(f) }); }
      catch (err) { toast(`${f.name}: 사진이 너무 커서 넣지 못했어요`); }
    }
    e.target.value = '';
    drawDraftMedia();
  });
  $('#fUrlAdd').addEventListener('click', () => {
    const url = $('#fUrl').value.trim();
    if (!/^https?:\/\//.test(url)) { toast('영상 주소를 붙여 넣어 주세요'); return; }
    if (!videoEmbed(url)) toast('유튜브·드라이브가 아닌 주소는 링크로만 보여요');
    draft.media.push({ type: 'video', src: url, caption: '' });
    $('#fUrl').value = '';
    drawDraftMedia();
  });
  document.addEventListener('keydown', e => { if (e.key === 'Escape' && !$('#panel').hidden) closePanel(); });

  // 이미 가민 계정으로 로그인해 둔 브라우저면 바로 편집 상태로
  try {
    await firebase();
    fb.au.onAuthStateChanged(fb.auth, u => { if (u && !editing) checkEditor(u); });
  } catch (e) { /* 오프라인이면 읽기만 */ }
})();
