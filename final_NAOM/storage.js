/* ==========================================================
 * 나:옴 — storage.js
 * 현관 기록(영상), 메모, 하루 코멘트, 설정을 저장하고
 * 가족 폰에 푸시 알림을 보내는 파일
 *
 * ▶ 세 가지 방식
 *   1) 가족 공유 : NAOM_CONFIG.firebase 가 채워져 있으면
 *      Firebase Firestore 에 저장, 가족 폰 모두에 실시간 반영 (구글 로그인)
 *   2) 체험 모드 : 주소 뒤에 ?demo=1 을 붙이면
 *      로그인 없이 열리고, 샘플 기록(demo/demo-data.json)으로 둘러봐요.
 *      이 브라우저 안에만 저장돼서 가족의 실제 기록은 절대 안 보여요. (교수님 검토용)
 *   3) 이 기기에만 : firebase 가 null 이면 브라우저 안(IndexedDB)에만 저장
 *
 * ▶ 가족 명단(이메일)과 ntfy 토픽 앞부분은 이 코드가 아니라
 *   Firestore 의 families/naom-family/config/roster 문서에만 적어요.
 *   → 깃허브에 코드를 공개해도 가족 이메일이 드러나지 않아요.
 * ========================================================== */

const NAOM_CONFIG = {
  // Firebase 콘솔 → 프로젝트 설정 → 내 앱(웹) 의 firebaseConfig
  firebase: {
    apiKey: "AIzaSyBtYMGMekaNZ8ZSCWLJeiboSbNIxn9onjM",
    authDomain: "naom-f336b.firebaseapp.com",
    projectId: "naom-f336b",
    storageBucket: "naom-f336b.firebasestorage.app",
    messagingSenderId: "463532041717",
    appId: "1:463532041717:web:93c879a5cf1effcd56acbc",
  },

  // ⚠ 가족 이메일과 ntfy 토픽 이름은 여기에 적지 않아요! (깃허브에 공개되니까)

  familyCode: 'naom-family',     // Firestore 안의 우리 가족 폴더 이름
  ntfyServer: 'https://ntfy.sh',
  appUrl: 'https://andain1006.github.io/Homework_InteractiveDesign_-/final_NAOM/', // 푸시를 누르면 열릴 주소 (항상 깃허브 사이트로)
  demoData: 'demo/demo-data.json', // 체험 모드 샘플 파일 위치
};

const Naom = (() => {
  const FB_VERSION = '12.11.0';
  const STORES = ['logs', 'memos', 'comments'];
  const CLIP_PART = 700 * 1000;  // Firestore 문서 하나에 넣는 영상 글자 수 (문서 1MB 제한)
  const CLIP_MAX_PARTS = 8;       // 영상 하나를 최대 8조각까지 나눠 저장 (≈ 4MB)

  // 주소에 ?demo=1 이 있으면 체험 모드
  const DEMO = new URLSearchParams(location.search).get('demo') === '1';
  const CLOUD = !!NAOM_CONFIG.firebase && !DEMO;
  const SETTINGS_KEY = DEMO ? 'naom-demo-settings' : 'naom-settings';
  const DB_NAME = DEMO ? 'naom-demo-db' : 'naom-db';
  const DEVICE_KEY = 'naom-device';

  // 가족 이름은 고정이에요
  const MEMBERS = [
    { id: 'me',   name: '가민', role: 'kid',    emoji: '🙋‍♀️' },
    { id: 'oppa', name: '지홍', role: 'kid',    emoji: '🙋‍♂️' },
    { id: 'mom',  name: '엄마', role: 'parent', emoji: '🌻' },
    { id: 'dad',  name: '아빠', role: 'parent', emoji: '🌳' },
  ];

  const IS_PHONE = /Android.*Mobile|iPhone|iPod/i.test(navigator.userAgent);
  const DEFAULT_SETTINGS = {
    user: 'me',
    mode: DEMO ? 'phone' : (IS_PHONE ? 'phone' : 'door'), // 'door' 현관 기기 · 'phone' 가족 폰
    parentAlerts: { mom: false, dad: false },              // (공유 안 할 때) 부모님 귀가 알림
  };

  let signedMember = null;   // 구글로 로그인한 가족 (me/oppa/mom/dad)
  let roster = null;         // Firestore 에서 읽어 온 가족 명단
  let ntfyPrefixRT = '';     // 실제로 쓰는 토픽 앞부분 (roster 에서 읽어요)

  const TYPE_TEXT = {
    out:  { say: '나옴',          label: '외출', tag: 'wave' },
    home: { say: '나 옴',         label: '귀가', tag: 'v' },
    gym:  { say: '운동 다녀올게', label: '운동', tag: 'punch' },
  };

  /* ---------- 작은 도우미 ---------- */
  const pad = n => String(n).padStart(2, '0');
  function dateKey(d) {
    const x = d instanceof Date ? d : new Date(d);
    return `${x.getFullYear()}-${pad(x.getMonth() + 1)}-${pad(x.getDate())}`;
  }
  const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 7);
  const DEVICE_ID = (() => {
    try {
      let id = localStorage.getItem(DEVICE_KEY);
      if (!id) { id = uid(); localStorage.setItem(DEVICE_KEY, id); }
      return id;
    } catch (e) { return uid(); }
  })();
  const hhmm = ts => { const d = new Date(ts); return `${pad(d.getHours())}:${pad(d.getMinutes())}`; };

  function blobToDataURL(blob) {
    return new Promise((res, rej) => {
      const r = new FileReader();
      r.onload = () => res(r.result);
      r.onerror = () => rej(r.error);
      r.readAsDataURL(blob);
    });
  }
  async function dataURLToBlob(u) { return (await fetch(u)).blob(); }

  /* ---------- 설정 ---------- */
  function readSaved() {
    try { return JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}'); }
    catch (e) { return {}; }
  }
  function getSettings() {
    const saved = readSaved();
    const s = { ...DEFAULT_SETTINGS, ...saved };
    s.parentAlerts = { ...DEFAULT_SETTINGS.parentAlerts, ...(saved.parentAlerts || {}) };
    if (CLOUD) s.user = signedMember;                       // 로그인한 계정이 곧 '나'
    if (s.mode === 'door' && role(s.user) === 'parent') s.mode = 'phone'; // 부모님은 현관 기기 불가
    return s;
  }
  function saveSettings(patch) {
    const next = { ...readSaved(), ...patch };
    try { localStorage.setItem(SETTINGS_KEY, JSON.stringify(next)); } catch (e) { /* 저장 공간 없음 */ }
    return getSettings();
  }
  // 처음 연 기기인지 (남매 폰이 아직 '용도'를 안 골랐는지)
  function isFirstRun() {
    if (DEMO) return false;
    const saved = readSaved();
    if (CLOUD) return role(signedMember) === 'kid' && !('mode' in saved);
    return !('mode' in saved);
  }
  function role(id) {
    const m = MEMBERS.find(x => x.id === id);
    return m ? m.role : null;
  }

  /* ---------- 가족 ---------- */
  const members = () => MEMBERS.map(m => ({ ...m }));
  const member = id => members().find(m => m.id === id) || null;
  const nameOf = id => { const m = member(id); return m ? m.name : '가족'; };

  /* ---------- 화면 새로고침용 이벤트 ---------- */
  const listeners = [];
  let active = null;
  let cloudError = '';
  const channel = ('BroadcastChannel' in window) ? new BroadcastChannel(DEMO ? 'naom-demo' : 'naom') : null;
  if (channel) channel.onmessage = e => { if (active === Local) listeners.forEach(fn => fn({ ...e.data, remote: true })); };
  function emitLocal(msg) {
    if (channel && active === Local) channel.postMessage(msg);
    listeners.forEach(fn => fn({ ...msg, remote: false }));
  }
  const emitRemote = msg => listeners.forEach(fn => fn({ ...msg, remote: true }));

  /* ==========================================================
   * 폰 푸시 (ntfy)
   *  - 가민·지홍: 서로의 외출·귀가·운동·메모가 와요
   *  - 엄마·아빠: '귀가 알림'을 켠 사람에게만 귀가가 와요
   * ========================================================== */
  const topicFor = id => (ntfyPrefixRT && id ? `${ntfyPrefixRT}-${id}` : '');
  function pushTopics(kind, type, actorId) {
    if (!ntfyPrefixRT) return [];
    const prefs = getPrefsNow();
    const topics = MEMBERS.filter(m => m.role === 'kid' && m.id !== actorId).map(m => topicFor(m.id));
    if (kind === 'log' && type === 'home') {
      MEMBERS.filter(m => m.role === 'parent' && prefs[m.id]).forEach(m => topics.push(topicFor(m.id)));
    }
    return topics;
  }
  let cloudPrefs = { mom: false, dad: false };
  const getPrefsNow = () => (active === Cloud ? { ...cloudPrefs } : { ...getSettings().parentAlerts });
  function push(kind, type, actorId, message) {
    if (DEMO) return; // 체험 모드에서는 가족 폰으로 알림을 보내지 않아요
    const topics = pushTopics(kind, type, actorId);
    if (!topics.length) return;
    const click = NAOM_CONFIG.appUrl || (location.origin + location.pathname);
    const tags = kind === 'log' ? [TYPE_TEXT[type].tag] : ['memo'];
    topics.forEach(topic => {
      // Content-Type 을 일부러 안 붙여요 (브라우저 사전 확인 요청 없이 바로 보내기)
      fetch(NAOM_CONFIG.ntfyServer.replace(/\/$/, '') + '/', {
        method: 'POST',
        body: JSON.stringify({ topic, title: '나:옴', message, tags, click }),
      }).catch(e => console.warn('푸시를 보내지 못했어요', topic, e));
    });
  }

  /* ==========================================================
   * 저장소 1) 이 브라우저 안 (IndexedDB) — 체험 모드도 여기
   * ========================================================== */
  const Local = (() => {
    let dbPromise = null;
    function openDB() {
      if (dbPromise) return dbPromise;
      dbPromise = new Promise((resolve, reject) => {
        const req = indexedDB.open(DB_NAME, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          STORES.forEach(name => {
            if (!db.objectStoreNames.contains(name)) {
              db.createObjectStore(name, { keyPath: 'id' }).createIndex('dateKey', 'dateKey');
            }
          });
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      return dbPromise;
    }
    const asPromise = req => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });
    async function tx(store, fn) {
      const db = await openDB();
      const t = db.transaction(store, 'readwrite');
      fn(t.objectStore(store));
      return new Promise((res, rej) => { t.oncomplete = res; t.onerror = () => rej(t.error); });
    }
    const put = (store, obj) => tx(store, s => s.put(obj)).then(() => obj);
    async function getAll(store) { const db = await openDB(); return asPromise(db.transaction(store).objectStore(store).getAll()); }
    async function byDate(store, key) { const db = await openDB(); return asPromise(db.transaction(store).objectStore(store).index('dateKey').getAll(key)); }
    async function byMonth(store, mk) {
      const db = await openDB();
      return asPromise(db.transaction(store).objectStore(store).index('dateKey').getAll(IDBKeyRange.bound(`${mk}-01`, `${mk}-31`)));
    }
    return {
      addLog: log => put('logs', log),
      getLogsByDate: key => byDate('logs', key),
      getLogsByMonth: mk => byMonth('logs', mk),
      getLogsWithVideoByMonth: mk => byMonth('logs', mk),
      deleteLog: id => tx('logs', s => s.delete(id)),
      async lastLog() {
        const all = await getAll('logs');
        return all.sort((a, b) => b.time - a.time)[0] || null;
      },
      async getStatus() {
        const status = {};
        (await getAll('logs')).forEach(l => {
          if (l.memberId && (!status[l.memberId] || status[l.memberId].time < l.time)) status[l.memberId] = { type: l.type, time: l.time };
        });
        return status;
      },
      addMemo: memo => put('memos', memo),
      getMemosByDate: key => byDate('memos', key),
      async getRecentMemos(since) { return (await getAll('memos')).filter(m => m.time >= since); },
      addComment: c => put('comments', c),
      getComments: key => byDate('comments', key),
      async isEmpty() { return !(await getAll('logs')).length && !(await getAll('memos')).length; },
      async clearAll() { for (const s of STORES) await tx(s, st => st.clear()); },
      async clearDay(key) {
        for (const name of STORES) {
          const ids = (await byDate(name, key)).map(x => x.id);
          if (ids.length) await tx(name, st => ids.forEach(id => st.delete(id)));
        }
      },
      async bulk(store, list) { await tx(store, s => list.forEach(o => s.put(o))); },
    };
  })();

  /* ==========================================================
   * 저장소 2) 가족 공유 (Firebase Firestore)
   *  families/{가족코드}/logs · clips · status · memos · comments · prefs · config/roster
   * ========================================================== */
  const Cloud = (() => {
    let fs = null, db = null, au = null, auth = null, initPromise = null, readyPromise = null;
    function init() {
      if (initPromise) return initPromise;
      initPromise = (async () => {
        const base = `https://www.gstatic.com/firebasejs/${FB_VERSION}`;
        const appMod = await import(`${base}/firebase-app.js`);
        fs = await import(`${base}/firebase-firestore.js`);
        au = await import(`${base}/firebase-auth.js`);
        const app = appMod.initializeApp(NAOM_CONFIG.firebase);
        db = fs.getFirestore(app);
        auth = au.getAuth(app);
      })();
      return initPromise;
    }
    function ready() {
      if (readyPromise) return readyPromise;
      readyPromise = (async () => {
        await init();
        await authOk;
        await fs.getDocs(fs.query(col('status'), fs.limit(1))); // 규칙이 막혀 있으면 여기서 오류
        fs.onSnapshot(col('prefs'), snap => {
          const next = { mom: false, dad: false };
          snap.forEach(d => { next[d.id] = !!d.data().homeAlert; });
          cloudPrefs = next;
          listeners.forEach(fn => fn({ kind: 'prefs', remote: true }));
        }, err => console.warn('알림 설정 연결 오류', err));
        watch();
      })();
      return readyPromise;
    }
    const col = name => fs.collection(db, 'families', NAOM_CONFIG.familyCode, name);
    const rows = snap => snap.docs.map(d => ({ id: d.id, ...d.data() }));

    function watch() {
      const since = Date.now() - 60 * 1000;
      [['logs', 'log'], ['memos', 'memo'], ['comments', 'comment']]
        .filter(([name]) => !(name === 'memos' && role(signedMember) === 'parent')) // 부모님은 메모 권한 없음
        .forEach(([name, kind]) => {
          let first = true;
          fs.onSnapshot(fs.query(col(name), fs.where('time', '>=', since)), snap => {
            if (first) { first = false; return; }
            snap.docChanges().forEach(ch => {
              const d = ch.doc.data();
              if (ch.type === 'removed') { emitRemote({ kind: 'removed' }); return; }
              if (ch.type !== 'added' || d.deviceId === DEVICE_ID) return;
              emitRemote({
                kind, id: ch.doc.id, type: d.type, memberId: d.memberId, time: d.time,
                preview: (d.body || '위치를 보냈어요').slice(0, 60), dateKey: d.dateKey,
              });
            });
          }, err => console.warn('실시간 연결 오류', err));
        });
    }
    // 영상은 clips/{기록id}, 길면 clips/{기록id}~1, ~2 … 로 나눠 저장해요
    async function withClip(l) {
      if (!l.hasVideo) return l;
      try {
        const c = await fs.getDoc(fs.doc(col('clips'), l.id));
        if (!c.exists()) { l.video = null; return l; }
        const head = c.data();
        let data = head.data;
        for (let i = 1; i < (head.parts || 1); i++) {
          const p = await fs.getDoc(fs.doc(col('clips'), `${l.id}~${i}`));
          data += p.exists() ? p.data().data : '';
        }
        l.video = data;
      } catch (e) { console.warn('영상을 불러오지 못했어요', l.id, e); l.video = null; }
      return l;
    }
    async function deleteClip(id) {
      const snap = await fs.getDocs(fs.query(col('clips'), fs.where('logId', '==', id)));
      await Promise.all(snap.docs.map(d => fs.deleteDoc(d.ref)));
      await fs.deleteDoc(fs.doc(col('clips'), id)).catch(() => {});
    }
    async function memberLogs(memberId) {
      return rows(await fs.getDocs(fs.query(col('logs'), fs.where('memberId', '==', memberId))));
    }

    return {
      init, ready,
      async loadRoster() {
        const snap = await fs.getDoc(fs.doc(db, 'families', NAOM_CONFIG.familyCode, 'config', 'roster'));
        return snap.exists() ? snap.data() : null;
      },
      get auth() { return auth; },
      get au() { return au; },
      async setHomeAlert(memberId, on) { await fs.setDoc(fs.doc(col('prefs'), memberId), { homeAlert: !!on, time: Date.now() }); },
      async addLog(log) {
        const { video, ...meta } = log;
        let hasVideo = false;
        if (video) {
          const all = await blobToDataURL(video);
          const parts = Math.ceil(all.length / CLIP_PART);
          if (parts <= CLIP_MAX_PARTS) {
            // 조각을 먼저 저장하고, 마지막에 첫 조각(parts 정보)을 저장해요
            for (let i = parts - 1; i >= 0; i--) {
              const id = i === 0 ? log.id : `${log.id}~${i}`;
              await fs.setDoc(fs.doc(col('clips'), id), { data: all.slice(i * CLIP_PART, (i + 1) * CLIP_PART), part: i, parts, logId: log.id, dateKey: log.dateKey });
            }
            hasVideo = true;
          } else console.warn('영상이 너무 커서 기록만 저장했어요', video.size);
        }
        await fs.setDoc(fs.doc(col('logs'), log.id), { ...meta, hasVideo });
        if (log.memberId) await fs.setDoc(fs.doc(col('status'), log.memberId), { type: log.type, time: log.time });
      },
      async getLogsByDate(key) {
        const logs = rows(await fs.getDocs(fs.query(col('logs'), fs.where('dateKey', '==', key))));
        return Promise.all(logs.map(withClip));
      },
      async getLogsByMonth(mk) {
        return rows(await fs.getDocs(fs.query(col('logs'), fs.where('dateKey', '>=', `${mk}-01`), fs.where('dateKey', '<=', `${mk}-31`))));
      },
      async getLogsWithVideoByMonth(mk) {
        const logs = await this.getLogsByMonth(mk);
        const out = [];
        for (const l of logs) out.push(await withClip(l)); // 하나씩 (한꺼번에 받으면 느린 폰이 버거워요)
        return out;
      },
      async lastLog() {
        const today = rows(await fs.getDocs(fs.query(col('logs'), fs.where('time', '>=', Date.now() - 2 * 86400000))));
        return today.sort((a, b) => b.time - a.time)[0] || null;
      },
      async deleteLog(id) {
        const snap = await fs.getDoc(fs.doc(col('logs'), id));
        const l = snap.exists() ? snap.data() : null;
        await fs.deleteDoc(fs.doc(col('logs'), id));
        await deleteClip(id).catch(() => {});
        if (l && l.memberId) {
          // 그 사람의 상태를 바로 전 기록으로 되돌려요
          const prev = (await memberLogs(l.memberId)).filter(x => x.id !== id).sort((a, b) => b.time - a.time)[0];
          if (prev) await fs.setDoc(fs.doc(col('status'), l.memberId), { type: prev.type, time: prev.time });
          else await fs.deleteDoc(fs.doc(col('status'), l.memberId));
        }
      },
      async getStatus() {
        const status = {};
        (await fs.getDocs(col('status'))).forEach(d => { status[d.id] = d.data(); });
        return status;
      },
      async addMemo(memo) { await fs.setDoc(fs.doc(col('memos'), memo.id), memo); },
      async getMemosByDate(key) { return rows(await fs.getDocs(fs.query(col('memos'), fs.where('dateKey', '==', key)))); },
      async getRecentMemos(since) { return rows(await fs.getDocs(fs.query(col('memos'), fs.where('time', '>=', since)))); },
      async addComment(c) { await fs.setDoc(fs.doc(col('comments'), c.id), c); },
      async getComments(key) { return rows(await fs.getDocs(fs.query(col('comments'), fs.where('dateKey', '==', key)))); },
      // 고른 날의 기록만 지우고, 가민·지홍 상태는 남은 기록으로 다시 맞춰요
      async clearDay(key) {
        for (const name of ['logs', 'clips', 'memos', 'comments']) {
          const snap = await fs.getDocs(fs.query(col(name), fs.where('dateKey', '==', key)));
          await Promise.all(snap.docs.map(d => fs.deleteDoc(d.ref)));
        }
        for (const m of MEMBERS.filter(x => x.role === 'kid')) {
          const last = (await memberLogs(m.id)).sort((a, b) => b.time - a.time)[0];
          if (last) await fs.setDoc(fs.doc(col('status'), m.id), { type: last.type, time: last.time });
          else await fs.deleteDoc(fs.doc(col('status'), m.id));
        }
      },
      async clearAll() {
        for (const name of ['logs', 'clips', 'status', 'memos', 'comments']) {
          const snap = await fs.getDocs(col(name));
          await Promise.all(snap.docs.map(d => fs.deleteDoc(d.ref)));
        }
      },
    };
  })();

  /* ---------- 어떤 저장소를 쓸지 ---------- */
  let choosing = null;
  function S() {
    if (active) return Promise.resolve(active);
    if (!choosing) {
      choosing = (async () => {
        if (CLOUD) {
          try { await Cloud.ready(); active = Cloud; return active; }
          catch (e) { console.error('Firebase 연결 실패', e); cloudError = (e && (e.code || e.message)) || '알 수 없는 오류'; }
        }
        active = Local;
        if (DEMO) await Demo.seedIfEmpty();
        return active;
      })();
    }
    return choosing;
  }

  /* ==========================================================
   * 체험 모드 (?demo=1)
   *  demo/demo-data.json 이 있으면 그 기록(가민의 실사용 모습)을,
   *  없으면 글자로만 된 기본 샘플을 넣어요.
   *  가장 마지막 날이 '오늘'이 되도록 날짜를 옮겨서 넣어요.
   * ========================================================== */
  const Demo = {
    source: 'none',
    async seedIfEmpty(force = false) {
      if (!force && !(await Local.isEmpty())) { this.source = readSaved().demoSource || 'saved'; return; }
      await Local.clearAll();
      let pack = null;
      try {
        const r = await fetch(NAOM_CONFIG.demoData, { cache: 'no-store' });
        if (r.ok) pack = await r.json();
      } catch (e) { /* 파일 없음 */ }
      if (!pack || !Array.isArray(pack.logs) || !pack.logs.length) { pack = this.builtIn(); this.source = 'builtin'; }
      else this.source = 'pack';
      saveSettings({ demoSource: this.source });

      // 날짜 옮기기: 마지막 기록 날짜 → 오늘
      const all = [...pack.logs, ...(pack.memos || []), ...(pack.comments || [])];
      const last = Math.max(...all.map(x => x.time));
      const lastDay = new Date(last); lastDay.setHours(0, 0, 0, 0);
      const today = new Date(); today.setHours(0, 0, 0, 0);
      let shift = Math.round((today - lastDay) / 86400000) * 86400000;
      if (last + shift > Date.now()) shift -= 86400000; // 아직 안 온 시각이면 하루 앞당겨요
      const fix = x => {
        const time = x.time + shift;
        return { ...x, id: x.id || uid(), time, dateKey: dateKey(time), deviceId: 'demo' };
      };
      const logs = [];
      for (const l of pack.logs) {
        const v = typeof l.video === 'string' && l.video.startsWith('data:') ? await dataURLToBlob(l.video) : null;
        logs.push({ ...fix(l), video: v });
      }
      await Local.bulk('logs', logs);
      await Local.bulk('memos', (pack.memos || []).map(m => ({ ...fix(m), loc: null })));
      await Local.bulk('comments', (pack.comments || []).map(fix));
    },
    // 영상 없이 글자로만 된 기본 샘플 (demo-data.json 이 없을 때)
    builtIn() {
      const day = (back, h, m) => { const d = new Date(); d.setDate(d.getDate() - back); d.setHours(h, m, 0, 0); return d.getTime(); };
      const L = (b, h, m, type, memberId) => ({ type, memberId, time: day(b, h, m) });
      return {
        logs: [
          L(2, 8, 40, 'out', 'oppa'), L(2, 9, 10, 'out', 'me'), L(2, 18, 5, 'home', 'me'), L(2, 21, 30, 'gym', 'me'), L(2, 22, 50, 'home', 'me'), L(2, 23, 15, 'home', 'oppa'),
          L(1, 10, 20, 'out', 'me'), L(1, 13, 0, 'out', 'oppa'), L(1, 19, 40, 'home', 'me'), L(1, 22, 10, 'home', 'oppa'),
          L(0, 9, 0, 'out', 'me'), L(0, 11, 30, 'out', 'oppa'), L(0, 17, 45, 'home', 'me'), L(0, 20, 30, 'gym', 'me'),
        ],
        memos: [
          { memberId: 'oppa', kind: 'visit', body: '친구 2명 와 있어요', time: day(1, 14, 0) },
          { memberId: 'me', kind: 'eta', body: '22:30쯤 귀가 예정', time: day(1, 18, 0) },
          { memberId: 'me', kind: 'soon', body: '곧 도착해요', time: day(0, 17, 30) },
        ],
        comments: [
          { memberId: 'mom', body: '둘 다 일찍 들어왔네 👍', time: day(1, 23, 0) },
          { memberId: 'me', body: '오늘도 운동 완료!', time: day(2, 23, 0) },
        ],
      };
    },
  };

  // 실제 기록에서 체험 모드용 샘플 파일 만들기 (가민·지홍만)
  // 위치, 이메일, 기기 id 는 넣지 않아요.
  async function exportDemo(fromKey, toKey, { memos = true, comments = true } = {}) {
    const store = await S();
    const keys = [];
    for (let d = new Date(fromKey + 'T00:00'); dateKey(d) <= toKey; d.setDate(d.getDate() + 1)) keys.push(dateKey(d));
    const pack = { app: 'naom', version: 1, made: Date.now(), logs: [], memos: [], comments: [] };
    for (const k of keys) {
      for (const l of await store.getLogsByDate(k)) {
        const video = l.video ? (typeof l.video === 'string' ? l.video : await blobToDataURL(l.video)) : null;
        pack.logs.push({ type: l.type, memberId: l.memberId, time: l.time, video });
      }
      if (memos) (await store.getMemosByDate(k)).forEach(m => pack.memos.push({ memberId: m.memberId, kind: m.kind, body: m.body, time: m.time }));
      if (comments) (await store.getComments(k)).forEach(c => pack.comments.push({ memberId: c.memberId, body: c.body, time: c.time }));
    }
    return pack;
  }

  /* ==========================================================
   * 구글 로그인 (가족 공유 모드)
   * ========================================================== */
  const authListeners = [];
  let authState = { status: CLOUD ? 'loading' : 'demo' };
  let authOkResolve;
  const authOk = new Promise(r => { authOkResolve = r; });
  function setAuth(state) { authState = state; authListeners.forEach(fn => fn(state)); }
  function memberIdByEmail(email) {
    const e = String(email || '').trim().toLowerCase();
    return MEMBERS.map(m => m.id).find(id => roster && typeof roster[id] === 'string' && roster[id].trim().toLowerCase() === e) || null;
  }
  async function startAuth() {
    if (!CLOUD) { await S(); setAuth({ status: 'demo' }); return; }
    try { await Cloud.init(); }
    catch (e) {
      cloudError = (e && (e.code || e.message)) || '알 수 없는 오류';
      setAuth({ status: 'error', error: cloudError });
      return;
    }
    const { au, auth } = Cloud;
    au.getRedirectResult(auth).catch(e => setAuth({ status: 'signedOut', error: e.code || e.message }));
    au.onAuthStateChanged(auth, async user => {
      if (!user) { signedMember = null; setAuth({ status: 'signedOut' }); return; }
      try { roster = await Cloud.loadRoster(); }
      catch (e) {
        if (e && e.code === 'permission-denied') { setAuth({ status: 'denied', email: user.email }); return; }
        setAuth({ status: 'error', error: (e && (e.code || e.message)) || '명단을 읽지 못했어요' });
        return;
      }
      if (!roster) { setAuth({ status: 'error', error: 'Firestore에 가족 명단(config/roster)이 아직 없어요' }); return; }
      ntfyPrefixRT = typeof roster.ntfyPrefix === 'string' ? roster.ntfyPrefix.trim() : '';
      const id = memberIdByEmail(user.email);
      if (!id) { setAuth({ status: 'denied', email: user.email }); return; }
      signedMember = id;
      authOkResolve();
      await S();
      setAuth({ status: 'ok', memberId: id, email: user.email });
    });
  }
  // 홈 화면 앱(웹 앱으로 열기)에서는 페이지 이동(redirect) 방식이 로그인 창을 무한 반복시켜요.
  // (아이폰이 홈 화면 앱과 로그인 페이지의 저장 공간을 따로 써서, 돌아왔을 때 로그인 결과를 잃어버려요)
  // 그래서 어디서든 팝업 창으로 로그인하고, 홈 화면 앱에서는 redirect 를 쓰지 않아요.
  async function signIn() {
    const { au, auth } = Cloud;
    const provider = new au.GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    const standalone = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone;
    try { await au.signInWithPopup(auth, provider); }
    catch (e) {
      if (['auth/popup-closed-by-user', 'auth/cancelled-popup-request'].includes(e.code)) return;
      const blocked = ['auth/popup-blocked', 'auth/operation-not-supported-in-this-environment', 'auth/web-storage-unsupported'].includes(e.code);
      if (blocked && !standalone) return au.signInWithRedirect(auth, provider);
      if (standalone) {
        const err = new Error('홈 화면 앱에서는 구글 로그인이 막혀 있어요. 홈 화면 아이콘을 지우고, 다시 추가할 때 "웹 앱으로 열기"를 꺼 주세요. (' + (e.code || e.message) + ')');
        err.code = 'naom/standalone';
        throw err;
      }
      throw e;
    }
  }
  async function signOut() {
    if (CLOUD && Cloud.auth) await Cloud.au.signOut(Cloud.auth);
    location.reload();
  }

  async function setHomeAlert(memberId, on) {
    const store = await S();
    if (store === Cloud) { cloudPrefs = { ...cloudPrefs, [memberId]: !!on }; await Cloud.setHomeAlert(memberId, on); }
    else saveSettings({ parentAlerts: { ...getSettings().parentAlerts, [memberId]: !!on } });
  }
  async function getPrefs() { await S(); return getPrefsNow(); }

  /* ==========================================================
   * 화면(sketch.js)에서 쓰는 함수들
   * ========================================================== */
  async function addLog({ type, memberId = null, video = null }) {
    const store = await S();
    const now = Date.now();
    const log = { id: uid(), type, memberId, time: now, dateKey: dateKey(now), video, deviceId: DEVICE_ID };
    await store.addLog(log);
    emitLocal({ kind: 'log', id: log.id, type, memberId, time: now });
    const t = TYPE_TEXT[type];
    push('log', type, memberId, `${nameOf(memberId)}: ${t.say} (${t.label}) · ${hhmm(now)}`);
    return log;
  }
  async function undoLastLog() {
    const store = await S();
    const l = await store.lastLog();
    if (!l) return null;
    await store.deleteLog(l.id);
    emitLocal({ kind: 'removed' });
    return l;
  }
  async function lastLog() { return (await S()).lastLog(); }

  // kind: 'visit' 친구 | 'eta' 귀가 시간 | 'soon' 곧 도착 | 'where' 위치 | 'free' 직접 쓰기
  async function addMemo({ memberId, kind, body, loc = null }) {
    const store = await S();
    const now = Date.now();
    const memo = { id: uid(), memberId, kind, body, loc, time: now, dateKey: dateKey(now), deviceId: DEVICE_ID };
    await store.addMemo(memo);
    const preview = (body || '위치를 보냈어요').slice(0, 60);
    emitLocal({ kind: 'memo', id: memo.id, memberId, preview, time: now });
    push('memo', null, memberId, `${nameOf(memberId)}: ${preview}${loc ? ' 📍' : ''}`);
    return memo;
  }
  async function addComment({ dateKey: key, memberId, body }) {
    const store = await S();
    const c = { id: uid(), dateKey: key, memberId, body, time: Date.now(), deviceId: DEVICE_ID };
    await store.addComment(c);
    emitLocal({ kind: 'comment', id: c.id, memberId, dateKey: key });
    return c;
  }
  async function getRecentMemos(hours = 24) {
    const list = await (await S()).getRecentMemos(Date.now() - hours * 3600 * 1000);
    return list.sort((a, b) => b.time - a.time);
  }
  async function getComments(key) { return (await (await S()).getComments(key)).sort((a, b) => a.time - b.time); }
  async function clearAll() { await (await S()).clearAll(); emitLocal({ kind: 'clear' }); }
  async function clearDay(key) { await (await S()).clearDay(key); emitLocal({ kind: 'clear' }); }
  async function resetDemo() { await S(); await Demo.seedIfEmpty(true); emitLocal({ kind: 'clear' }); }

  async function connection() {
    await S();
    return {
      shared: active === Cloud,
      demo: DEMO,
      demoSource: Demo.source,
      configured: !!NAOM_CONFIG.firebase,
      error: cloudError,
      email: authState.email || '',
      pushOn: !!ntfyPrefixRT,
      topic: topicFor(getSettings().user),
    };
  }

  return {
    dateKey, members, member, nameOf, role,
    getSettings, saveSettings, isFirstRun, connection, topicFor,
    cloud: CLOUD, demo: DEMO,
    startAuth, signIn, signOut,
    onAuth: fn => { authListeners.push(fn); fn(authState); },
    getPrefs, setHomeAlert,
    addLog, undoLastLog, lastLog,
    getLogsByDate: async key => (await S()).getLogsByDate(key),
    getLogsByMonth: async mk => (await S()).getLogsByMonth(mk),
    getLogsWithVideoByMonth: async mk => (await S()).getLogsWithVideoByMonth(mk),
    getStatus: async () => (await S()).getStatus(),
    addMemo,
    getMemosByDate: async key => (await S()).getMemosByDate(key),
    getRecentMemos,
    addComment, getComments,
    clearAll, clearDay, resetDemo, exportDemo,
    onChange: fn => listeners.push(fn),
  };
})();
