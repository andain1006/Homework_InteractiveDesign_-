/* ==========================================================
 * 나:옴 — sketch.js
 *  1. 현관 카메라 + 몸짓 인식 (p5.js + ml5.js)
 *       👋 손 흔들기 = 지홍 · ✌️ V 흔들기 = 가민 (외출 ↔ 귀가 자동)
 *       👊 주먹 1초 = 가민 운동
 *  2. 몸짓 순간의 짧은 영상 녹화 (MediaRecorder)
 *  3. 화면(UI): 메모, 기록(하루 모아보기·캘린더·영상 저장), 설정
 * ========================================================== */

/* ---------- 바꾸기 쉬운 값 ---------- */
// 몸짓 → 사람
const GESTURE_OWNER = { palm: 'oppa', v: 'me', fist: 'me' };

// 메모 화면의 '한 번에 보내기' 버튼
const MEMO_PRESETS = [
  { id: 'visit', emoji: '🏠', label: '친구 와 있어요', sub: 'subVisit' },
  { id: 'eta',   emoji: '🌙', label: '귀가 시간',     sub: 'subEta' },
  { id: 'soon',  emoji: '🏃', label: '곧 도착',       body: '곧 도착해요' },
  { id: 'where', emoji: '📍', label: '지금 위치',     body: '지금 여기 있어요', loc: true },
];
const VISIT_COUNTS = [1, 2, 3, 4];      // 4 = '4명 이상'
const ETA_AFTER_MIN = [30, 60, 120];    // 귀가 시간 빠른 선택 (지금부터 몇 분 뒤)

let camW = 640, camH = 480;
const IS_MOBILE = /Android|iPhone|iPad|iPod/i.test(navigator.userAgent) || (navigator.maxTouchPoints > 1 && /Mac/.test(navigator.platform));
const WAVE_WINDOW = 1600;   // 이 시간(ms) 안에서 흔들기를 셉니다
const WAVE_STEP = 28;       // 손목이 이만큼(px) 움직여야 한 번 움직인 걸로 봐요
const WAVE_NEEDED = 2;      // 방향이 2번 바뀌면 "흔들었다"
const SHAPE_GRACE = 350;    // 흔드는 중 손 모양이 잠깐 흐려져도 봐주는 시간
const FIST_HOLD = 800;      // 주먹을 이만큼(ms) 내밀고 있으면 '운동'
const COOLDOWN = 4000;      // 한 번 기록한 뒤 쉬는 시간
const CLIP_TAIL = 1200;     // 몸짓 뒤에 조금 더 찍는 시간
const IDLE_CLIP_MAX = 4000; // 몸짓이 없으면 미리 찍던 영상을 버리는 시간

const TYPES = {
  out:  { label: '외출', say: '나옴',          emoji: '👋', color: '#F2B705', ink: '#5A4300' },
  home: { label: '귀가', say: '나 옴',         emoji: '✌️', color: '#6DB35A', ink: '#21481A' },
  gym:  { label: '운동', say: '운동 다녀올게', emoji: '👊', color: '#9A6A45', ink: '#FFF6E5' },
};

const CHAINS = [
  ['wrist', 'thumb_cmc', 'thumb_mcp', 'thumb_ip', 'thumb_tip'],
  ['wrist', 'index_finger_mcp', 'index_finger_pip', 'index_finger_dip', 'index_finger_tip'],
  ['wrist', 'middle_finger_mcp', 'middle_finger_pip', 'middle_finger_dip', 'middle_finger_tip'],
  ['wrist', 'ring_finger_mcp', 'ring_finger_pip', 'ring_finger_dip', 'ring_finger_tip'],
  ['wrist', 'pinky_finger_mcp', 'pinky_finger_pip', 'pinky_finger_dip', 'pinky_finger_tip'],
];
const FINGERS = ['index_finger', 'middle_finger', 'ring_finger', 'pinky_finger'];

/* ---------- 상태 ---------- */
let video = null, videoReady = false;
let handPose = null, handReady = false, handRunning = false, hands = [];
let fistStart = 0;
let doorActive = false, guestMode = false;
let cooldownUntil = 0, firing = false;
let wave = { hist: [], shape: null, lastSeen: 0 };
let rec = null;
let needRelease = false, lastHandSeen = 0; // 손을 내려야 다음 몸짓
const RELEASE_MS = 700;
let homeStatus = {}; // 가민·지홍의 지금 상태 (외출/귀가 자동 판단용)

/* ==========================================================
 * 1. p5.js
 * ========================================================== */
function setup() {
  const stage = document.getElementById('stage');
  const c = createCanvas(Math.max(stage.clientWidth, 10), Math.max(stage.clientHeight, 10));
  c.parent('stage');
  pixelDensity(1);
  textFont('Pretendard');
  noLoop();
  UI.init();
}

function windowResized() { resizeStage(); }
function resizeStage() {
  const st = document.getElementById('stage');
  if (!st || !st.clientWidth) return;
  resizeCanvas(st.clientWidth, st.clientHeight);
}

function draw() {
  if (!doorActive) return;
  background(74, 52, 36);
  if (!videoReady) return;

  const s = Math.max(width / camW, height / camH);
  const ox = (width - camW * s) / 2, oy = (height - camH * s) / 2;
  image(video, ox, oy, camW * s, camH * s);
  if (rec) drawRecFrame(); // 녹화 중이면 작은 캔버스에도 그려요
  if (guestMode) return;

  const now = millis();
  const hand = hands && hands[0];
  let shape = 'none';
  if (hand) {
    shape = handShape(hand);
    drawHand(hand, s, ox, oy, shape);
  }
  // 한 번 기록한 뒤에는 손을 내렸다가(화면에서 잠깐 사라졌다가) 다시 해야 다음 몸짓으로 인정해요
  // → 오래 흔들어서 '외출' 다음 바로 '귀가'가 또 찍히는 걸 막아요
  if (hand) lastHandSeen = now;
  else if (needRelease && now - lastHandSeen > RELEASE_MS) needRelease = false;
  const ready = now > cooldownUntil && !firing && !needRelease;
  if (!ready) { wave.hist = []; fistStart = 0; }
  const waves = ready ? trackWave(hand, shape, now) : 0;

  // 누군가 카메라 앞에 있으면 미리 녹화 → 몸짓하는 모습까지 담겨요
  if (hand && !rec && ready) startClip();
  // 녹화가 막 시작됐으면 조금 기다렸다가 판정해요 (영상이 비지 않게)
  const recOk = MIME === null || !camStream() || (rec && now - rec.startedAt > 300);

  if (ready && recOk) {
    if (waves >= WAVE_NEEDED && (wave.shape === 'palm' || wave.shape === 'v')) fireShape(wave.shape);
    else if (shape === 'fist') {
      if (!fistStart) fistStart = now;
      if (now - fistStart > FIST_HOLD) fireShape('fist');
    }
  }
  if (shape !== 'fist') fistStart = 0;

  if (rec && !rec.keep && now - rec.startedAt > IDLE_CLIP_MAX) stopClip();

  drawHud(now, shape, waves);
}

function keyPressed() {
  // 시연용: 1 지홍 손 흔들기 · 2 가민 V · 3 가민 주먹
  const tag = document.activeElement ? document.activeElement.tagName : '';
  if (!doorActive || guestMode || ['INPUT', 'TEXTAREA', 'SELECT'].includes(tag)) return;
  const map = { '1': 'palm', '2': 'v', '3': 'fist' };
  if (map[key]) demoFire(map[key]);
}

/* ---------- 몸짓 → 누가, 무엇을 ---------- */
function isOut(id) { const s = homeStatus[id]; return !!s && s.type !== 'home'; }
function actionFor(shape) {
  const who = GESTURE_OWNER[shape];
  if (shape === 'fist') return { who, type: 'gym' };
  return { who, type: isOut(who) ? 'home' : 'out' }; // 밖이면 귀가, 집이면 외출
}
async function refreshHomeStatus() {
  try { homeStatus = await Naom.getStatus(); } catch (e) { /* 다음에 다시 */ }
}

/* ---------- 현관 켜기/끄기 ---------- */
function startDoor() {
  doorActive = true;
  resizeStage();
  loop();
  keepAwake(true);
  refreshHomeStatus();
  if (!video) {
    setCamMsg('카메라를 켜는 중…');
    video = createCapture({ video: { facingMode: 'user', width: { ideal: 640 }, height: { ideal: 480 } }, audio: false }, { flipped: true });
    video.hide();
    video.elt.setAttribute('playsinline', '');
    video.elt.setAttribute('muted', '');
    video.elt.muted = true;
    video.elt.addEventListener('loadeddata', () => {
      camW = video.elt.videoWidth || 640;
      camH = video.elt.videoHeight || 480;
      video.size(camW, camH);
      document.querySelector('.stage-wrap').style.aspectRatio = `${camW} / ${camH}`;
      resizeStage();
      videoReady = true;
      setCamMsg(handReady ? '' : '몸짓 인식 준비 중…');
      startDetect();
    });
    setTimeout(() => {
      if (videoReady) return;
      setCamMsg(!window.isSecureContext
        ? 'https 주소에서만 카메라가 켜져요.'
        : Naom.demo ? '카메라가 없어도 괜찮아요. 아래 👋 ✌️ 👊 버튼으로 해 보세요.'
          : '카메라를 쓸 수 없어요. 브라우저 설정에서 카메라 권한을 허용해 주세요.');
    }, 8000);
    handPose = ml5.handPose({ maxHands: 1, flipped: true, modelType: IS_MOBILE ? 'lite' : 'full' }, () => {
      handReady = true;
      if (videoReady) setCamMsg('');
      startDetect();
    });
  } else {
    if (video.elt.paused) video.elt.play().catch(() => {});
    startDetect();
  }
}

function pauseDoor() {
  doorActive = false;
  stopDetect();
  stopClip();
  noLoop();
  keepAwake(false);
}

let wakeLock = null;
async function keepAwake(on) {
  try {
    if (on && 'wakeLock' in navigator && !wakeLock) {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } else if (!on && wakeLock) { await wakeLock.release(); wakeLock = null; }
  } catch (e) { /* 배터리 절약 모드 등 */ }
}
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState !== 'visible' || !doorActive) return;
  keepAwake(true);
  if (video && video.elt.paused) video.elt.play().catch(() => {});
});

function startDetect() {
  if (!doorActive || !videoReady || guestMode) return;
  if (handReady && !handRunning) { handPose.detectStart(video, r => { hands = r; }); handRunning = true; }
}
function stopDetect() {
  if (handRunning) { handPose.detectStop(); handRunning = false; }
  hands = [];
  fistStart = 0;
}
function setCamMsg(msg) {
  const el = document.getElementById('camMsg');
  el.textContent = msg;
  el.hidden = !msg;
}

/* ---------- 손 모양 ---------- */
const kp = (hand, name) => hand.keypoints.find(k => k.name === name);
function fingerOpen(hand, finger) {
  const w = kp(hand, 'wrist'), pip = kp(hand, finger + '_pip'), tip = kp(hand, finger + '_tip');
  if (!w || !pip || !tip) return false;
  return dist(w.x, w.y, tip.x, tip.y) > dist(w.x, w.y, pip.x, pip.y) * 1.15;
}
function handShape(hand) {
  const open = FINGERS.map(f => fingerOpen(hand, f));
  if (open.every(Boolean)) return 'palm';
  if (open[0] && open[1] && !open[2] && !open[3]) return 'v';
  if (!open.some(Boolean)) return 'fist';
  return 'other';
}
function trackWave(hand, shape, now) {
  if (shape === 'palm' || shape === 'v') {
    if (shape !== wave.shape) { wave.hist = []; wave.shape = shape; }
    wave.lastSeen = now;
    const w = kp(hand, 'wrist');
    if (w) wave.hist.push({ t: now, x: w.x });
  } else if (now - wave.lastSeen > SHAPE_GRACE) { wave.hist = []; wave.shape = null; }
  wave.hist = wave.hist.filter(p => now - p.t < WAVE_WINDOW);
  let changes = 0, dir = 0, anchor = wave.hist.length ? wave.hist[0].x : 0;
  for (const p of wave.hist) {
    const d = p.x - anchor;
    if (Math.abs(d) >= WAVE_STEP) {
      const nd = Math.sign(d);
      if (dir && nd !== dir) changes++;
      dir = nd;
      anchor = p.x;
    }
  }
  return changes;
}

/* ---------- 그리기 ---------- */
function drawHand(hand, s, ox, oy, shape) {
  const col = shape === 'palm' || shape === 'v' || shape === 'fist'
    ? TYPES[actionFor(shape).type].color : '#FFF6E5';
  stroke(col);
  strokeWeight(4);
  noFill();
  for (const chain of CHAINS) {
    beginShape();
    for (const n of chain) { const p = kp(hand, n); if (p) vertex(ox + p.x * s, oy + p.y * s); }
    endShape();
  }
  noStroke();
  fill(col);
  for (const p of hand.keypoints) circle(ox + p.x * s, oy + p.y * s, 8);
}

function pill(x, y, label, bg, ink = '#3B2A1E') {
  textSize(18);
  textAlign(LEFT, CENTER);
  const w = textWidth(label) + 32;
  stroke('#3B2A1E');
  strokeWeight(2.5);
  fill(bg);
  rect(x, y, w, 42, 21);
  noStroke();
  fill(ink);
  text(label, x + 16, y + 22);
  return w;
}

function drawHud(now, shape, waves) {
  const pad = 16, y = height - pad - 42; // 위쪽은 상태 줄이 있어서 아래에 띄워요
  if (needRelease && !firing && shape !== 'none') {
    pill(pad, y, '✋ 손을 내렸다가 다시 해 주세요', '#FFF6E5');
  } else if (shape === 'palm' || shape === 'v') {
    const a = actionFor(shape), t = TYPES[a.type];
    const w = pill(pad, y, `${t.emoji} ${Naom.nameOf(a.who)} · 흔들면 '${t.say}'`, t.color, t.ink);
    for (let i = 0; i < WAVE_NEEDED; i++) {
      stroke('#3B2A1E'); strokeWeight(2);
      fill(i < waves ? t.color : '#FFF6E5');
      circle(pad + w + 18 + i * 22, y + 21, 14);
    }
    noStroke();
  } else if (shape === 'fist') {
    const t = TYPES.gym;
    const w = pill(pad, y, `${t.emoji} ${Naom.nameOf(GESTURE_OWNER.fist)} · 그대로 잠깐!`, t.color, t.ink);
    const k = fistStart ? Math.min(1, (now - fistStart) / FIST_HOLD) : 0;
    const cx = pad + w + 24, cy = y + 21;
    noFill();
    stroke('rgba(255,246,229,0.4)'); strokeWeight(5); circle(cx, cy, 24);
    stroke('#FFF6E5');
    if (k > 0) arc(cx, cy, 24, 24, -HALF_PI, -HALF_PI + TWO_PI * k);
    noStroke();
  } else if (shape === 'other') {
    pill(pad, y, '👋 · ✌️ · 👊 중 하나를 보여 주세요', '#FFF6E5');
  }
  if (rec) {
    fill('#E5484D'); noStroke();
    circle(width - pad - 50, y + 21, 12);
    fill('#FFF6E5'); textSize(14); textAlign(LEFT, CENTER);
    text('REC', width - pad - 40, y + 22);
  }
}

/* ==========================================================
 * 2. 녹화와 기록
 * ========================================================== */
const MIME = (() => {
  if (!window.MediaRecorder) return null;
  const list = ['video/mp4;codecs=avc1', 'video/mp4', 'video/webm;codecs=vp8', 'video/webm'];
  return list.find(t => MediaRecorder.isTypeSupported(t)) || '';
})();
const camStream = () => (video && video.elt ? video.elt.srcObject : null);

// 녹화용 작은 캔버스: 카메라 원본(고화질) 대신 작게 줄여서 녹화해요
// → 영상이 가벼워져서 가족 폰에서 빨리 열리고, 저장 용량도 넘지 않아요
const REC_W = 480;
let recCanvas = null, recCtx = null, recStream = null;
function recSource() {
  if (!video || !video.elt || !videoReady) return null;
  if (!HTMLCanvasElement.prototype.captureStream) return camStream(); // 캔버스 녹화를 못 하면 원본으로
  if (!recCanvas) {
    recCanvas = document.createElement('canvas');
    recCanvas.width = REC_W;
    recCanvas.height = Math.round(REC_W * camH / camW / 2) * 2;
    recCtx = recCanvas.getContext('2d');
    drawRecFrame();
    recStream = recCanvas.captureStream(24);
  }
  return recStream;
}
function drawRecFrame() {
  if (!recCtx || !video || !video.elt) return;
  // 화면에 보이는 것처럼 좌우를 뒤집어서 (거울 모드)
  recCtx.setTransform(-1, 0, 0, 1, recCanvas.width, 0);
  recCtx.drawImage(video.elt, 0, 0, recCanvas.width, recCanvas.height);
}

function startClip() {
  const stream = recSource();
  if (!stream || MIME === null) return;
  try {
    const mr = MIME ? new MediaRecorder(stream, { mimeType: MIME, videoBitsPerSecond: 450000 }) : new MediaRecorder(stream);
    const chunks = [];
    const clip = { mr, startedAt: millis(), keep: false };
    clip.done = new Promise(res => { mr.onstop = () => res(chunks.length ? new Blob(chunks, { type: mr.mimeType || 'video/webm' }) : null); });
    mr.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
    mr.start();
    rec = clip;
  } catch (e) { console.warn('녹화를 시작하지 못했어요', e); rec = null; }
}
function stopClip() {
  if (!rec) return Promise.resolve(null);
  const c = rec;
  rec = null;
  if (c.mr.state !== 'inactive') c.mr.stop();
  return c.done;
}

function demoFire(shape) {
  if (firing || millis() < cooldownUntil) return;
  if (!rec) startClip();
  setTimeout(() => fireShape(shape), 400);
}

async function fireShape(shape) {
  if (firing) return;
  firing = true;
  needRelease = true;
  const { who, type } = actionFor(shape);
  cooldownUntil = millis() + COOLDOWN;
  wave.hist = [];
  fistStart = 0;
  UI.flash(type, who);

  let clipPromise = Promise.resolve(null);
  if (rec) {
    const c = rec;
    c.keep = true;
    clipPromise = new Promise(res => setTimeout(() => {
      if (rec === c) rec = null;
      if (c.mr.state !== 'inactive') c.mr.stop();
      c.done.then(res);
    }, CLIP_TAIL));
  }
  try {
    const blob = await clipPromise;
    await Naom.addLog({ type, memberId: who, video: blob });
    homeStatus[who] = { type, time: Date.now() };
    UI.toast(`${Naom.nameOf(who)} · ${TYPES[type].say} (${TYPES[type].label})`, type);
  } catch (e) {
    console.error(e);
    UI.toast('기록을 저장하지 못했어요', 'err');
  }
  firing = false;
  cooldownUntil = Math.max(cooldownUntil, millis() + 1500);
}

/* ==========================================================
 * 3. 모아보기 영상 만들기 (여러 클립 → 영상 하나)
 *   캔버스에 클립을 차례로 그리면서 그대로 녹화해요.
 *   그래서 영상 길이만큼 시간이 걸려요. (클립 10개 ≈ 30초)
 * ========================================================== */
const Reel = {
  cancelled: false,
  async make({ logs, title, sub, filename, showDates }) {
    const clips = logs.filter(l => l.video).sort((a, b) => a.time - b.time);
    if (!clips.length) { UI.toast('저장할 영상이 없어요', 'err'); return; }
    if (MIME === null || !HTMLCanvasElement.prototype.captureStream) { UI.toast('이 브라우저는 영상 저장을 지원하지 않아요. 크롬이나 사파리 최신 버전에서 해 주세요.', 'err'); return; }
    this.cancelled = false;
    const sheet = $('#reelSheet'), bar = $('#reelBar'), msg = $('#reelMsg');
    const cv = $('#reelCanvas'), ctx = cv.getContext('2d');
    $('#reelTitle').textContent = title + ' 만드는 중';
    sheet.hidden = false;

    // 첫 클립 모양(가로/세로)에 캔버스를 맞춰요
    const first = await this.load(clips[0].video);
    const portrait = first && first.videoHeight > first.videoWidth;
    cv.width = portrait ? 480 : 640;
    cv.height = portrait ? 640 : 480;

    const stream = cv.captureStream(30);
    const mr = MIME ? new MediaRecorder(stream, { mimeType: MIME, videoBitsPerSecond: 1500000 }) : new MediaRecorder(stream);
    const chunks = [];
    mr.ondataavailable = e => { if (e.data && e.data.size) chunks.push(e.data); };
    const stopped = new Promise(res => { mr.onstop = res; });
    mr.start(500);

    await this.hold(1200, () => this.card(ctx, cv, '#F2B705', '#3B2A1E', '나:옴', title, sub));
    let lastDay = null;
    for (let i = 0; i < clips.length && !this.cancelled; i++) {
      const l = clips[i];
      msg.textContent = `${i + 1} / ${clips.length} · 화면을 켜 둔 채로 기다려 주세요`;
      bar.style.width = `${Math.round((i / clips.length) * 100)}%`;
      if (showDates && l.dateKey !== lastDay) {
        lastDay = l.dateKey;
        await this.hold(800, () => this.card(ctx, cv, '#FFF6E5', '#3B2A1E', '📅', longDate(l.dateKey), ''));
      }
      const v = i === 0 && first ? first : await this.load(l.video);
      if (v) await this.play(ctx, cv, v, l);
    }
    if (!this.cancelled) await this.hold(900, () => this.card(ctx, cv, '#6DB35A', '#21481A', '✌️', '오늘도 나 옴', '나:옴 · 우리 집 현관 로그'));
    mr.stop();
    await stopped;
    sheet.hidden = true;
    bar.style.width = '0%';
    UI.revoke('reel');
    if (this.cancelled) { UI.toast('영상 만들기를 그만뒀어요', 'err'); return; }
    const type = (mr.mimeType || MIME || 'video/webm').split(';')[0];
    const blob = new Blob(chunks, { type });
    downloadBlob(blob, `${filename}.${type.includes('mp4') ? 'mp4' : 'webm'}`);
    UI.toast('영상을 저장했어요', 'home');
  },
  load(src) {
    return new Promise(res => {
      const v = document.createElement('video');
      v.muted = true; v.playsInline = true; v.preload = 'auto';
      v.onloadeddata = () => res(v);
      v.onerror = () => res(null);
      v.src = UI.url(src, 'reel');
      setTimeout(() => res(v.readyState >= 2 ? v : null), 5000);
    });
  },
  hold(ms, drawFn) {
    return new Promise(res => {
      const end = performance.now() + ms;
      const tick = () => { drawFn(); if (performance.now() >= end || this.cancelled) res(); else setTimeout(tick, 33); };
      tick();
    });
  },
  play(ctx, cv, v, l) {
    return new Promise(res => {
      let done = false;
      const finish = () => { if (!done) { done = true; v.pause(); res(); } };
      v.onended = finish;
      setTimeout(finish, 9000); // 길이 정보가 없는 영상도 멈추게
      v.currentTime = 0;
      v.play().catch(finish);
      const tick = () => {
        if (done) return;
        if (this.cancelled) { finish(); return; }
        this.frame(ctx, cv, v, l);
        setTimeout(tick, 33);
      };
      tick();
    });
  },
  frame(ctx, cv, v, l) {
    const W = cv.width, H = cv.height;
    ctx.fillStyle = '#3B2A1E';
    ctx.fillRect(0, 0, W, H);
    const vw = v.videoWidth || W, vh = v.videoHeight || H;
    const s = Math.max(W / vw, H / vh);
    ctx.drawImage(v, (W - vw * s) / 2, (H - vh * s) / 2, vw * s, vh * s);
    const t = TYPES[l.type];
    const label = `${hhmm(l.time)}  ${Naom.nameOf(l.memberId)} · ${t.say}`;
    ctx.font = '22px Jua, Pretendard, sans-serif';
    const w = ctx.measureText(label).width + 36;
    ctx.fillStyle = t.color;
    ctx.strokeStyle = '#3B2A1E';
    ctx.lineWidth = 3;
    roundRect(ctx, 16, H - 62, w, 44, 22);
    ctx.fill(); ctx.stroke();
    ctx.fillStyle = t.ink;
    ctx.textBaseline = 'middle';
    ctx.textAlign = 'left';
    ctx.fillText(label, 34, H - 39);
  },
  card(ctx, cv, bg, ink, big, line1, line2) {
    const W = cv.width, H = cv.height;
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, W, H);
    ctx.fillStyle = ink;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.font = '72px Jua, Pretendard, sans-serif';
    ctx.fillText(big, W / 2, H / 2 - 60);
    ctx.font = '34px Jua, Pretendard, sans-serif';
    ctx.fillText(line1, W / 2, H / 2 + 20);
    if (line2) { ctx.font = '22px Jua, Pretendard, sans-serif'; ctx.fillText(line2, W / 2, H / 2 + 64); }
  },
};
function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
function downloadBlob(blob, name) {
  const u = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = u;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(u), 60000);
}

/* ==========================================================
 * 4. 화면(UI)
 * ========================================================== */
const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const two = n => String(n).padStart(2, '0');
const hhmm = ts => { const d = new Date(ts); return `${two(d.getHours())}:${two(d.getMinutes())}`; };
const WEEK = ['일', '월', '화', '수', '목', '금', '토'];
function keyToDate(key) { const [y, m, d] = key.split('-').map(Number); return new Date(y, m - 1, d); }
function longDate(key) { const d = keyToDate(key); return `${d.getMonth() + 1}월 ${d.getDate()}일 (${WEEK[d.getDay()]})`; }
function shortDay(ts) {
  const k = Naom.dateKey(ts), today = Naom.dateKey(new Date());
  const y = new Date(); y.setDate(y.getDate() - 1);
  if (k === today) return '오늘';
  if (k === Naom.dateKey(y)) return '어제';
  const d = new Date(ts);
  return `${d.getMonth() + 1}/${d.getDate()}`;
}
const stateText = s => (!s ? '기록 없음' : s.type === 'home' ? '집' : s.type === 'gym' ? '운동 중' : '밖');

// 체험 모드 파트 (위쪽 띠에서 골라서 봐요)
const DEMO_PARTS = {
  door: { who: 'me:door', view: 'door', title: '🚪 현관',
    body: '현관에 둔 아이패드가 손 모양으로 누구인지 알아봐요. 👋 손 흔들기 = 지홍, ✌️ V 흔들기 = 가민, 👊 주먹 1초 = 가민 운동. 집에 있으면 외출, 밖이었으면 귀가로 알아서 바뀌어요. 카메라가 없으면 오른쪽 아래 버튼이나 키보드 1·2·3으로 해 보세요.' },
  parent: { who: 'mom:phone', view: 'log', title: '🌻 부모 화면',
    body: '엄마·아빠는 기록과 하루 코멘트만 봐요. 남매끼리의 메모는 보이지 않고, 원할 때만 설정에서 귀가 알림을 켜요.' },
  kids: { who: 'me:phone', view: 'memo', title: '🙋‍♀️🙋‍♂️ 남매 화면',
    body: '가민·지홍은 아래 메모 · 기록 · 설정 세 탭을 모두 써요. ✏️ 메모: 버튼 한 번이면 가족 폰에 알림이 가요 (친구는 몇 명인지, 귀가는 시간을 터치로). 📼 기록: 몸짓 순간이 2~3초 영상으로 쌓여 하루 브이로그가 되고, 하루·한 달 치를 영상 하나로 받을 수 있어요. 지금 보이는 기록은 가민의 실사용 모습이에요.' },
};

const UI = {
  view: null,
  dayKey: null,
  monthKey: null,
  dayLogs: [],
  urls: {},
  memoMore: false,

  init() {
    this.dayKey = Naom.dateKey(new Date());
    this.monthKey = this.dayKey.slice(0, 7);
    Naom.onChange(msg => this.onChange(msg));
    $$('[data-view]').forEach(b => b.addEventListener('click', () => this.show(b.dataset.view)));
    this.bindDoor();
    this.bindMemo();
    this.bindLog();
    this.bindSettings();
    this.bindWelcome();
    this.bindLogin();
    this.bindDemo();
    this.applyMode();
    if ('serviceWorker' in navigator && window.isSecureContext) {
      navigator.serviceWorker.register('sw.js').then(r => { this.swReg = r; }).catch(() => {});
    }
    Naom.onAuth(state => this.onAuth(state));
    Naom.startAuth();
  },

  /* ---------- 로그인 ---------- */
  bindLogin() {
    $('#loginBtn').addEventListener('click', async () => {
      const btn = $('#loginBtn');
      btn.disabled = true;
      btn.textContent = '로그인 중…';
      try { await Naom.signIn(); }
      catch (e) { $('#loginMsg').textContent = e.code === 'naom/standalone' ? e.message : '로그인하지 못했어요: ' + (e.code || e.message); }
      finally { btn.disabled = false; btn.textContent = '구글 계정으로 로그인'; }
    });
    $('#loginOther').addEventListener('click', () => Naom.signOut());
    $('#signOutBtn').addEventListener('click', () => Naom.signOut());
  },
  onAuth(state) {
    const box = $('#login'), msg = $('#loginMsg');
    if (state.status === 'demo' || state.status === 'ok') { box.hidden = true; this.boot(); return; }
    box.hidden = false;
    $('#loginBtn').hidden = ['denied', 'loading', 'error'].includes(state.status);
    $('#loginOther').hidden = !['denied', 'error'].includes(state.status);
    if (state.status === 'loading') { $('#loginTitle').textContent = '불러오는 중…'; msg.textContent = ''; }
    else if (state.status === 'denied') {
      $('#loginTitle').textContent = '우리 가족 계정이 아니에요';
      msg.textContent = '이 계정은 나:옴에 등록되어 있지 않아요. 가족 계정으로 다시 로그인해 주세요.';
    } else if (state.status === 'error') {
      $('#loginTitle').textContent = '연결하지 못했어요';
      msg.textContent = `${state.error}. 인터넷 연결을 확인한 뒤 새로고침해 주세요.`;
    } else {
      $('#loginTitle').textContent = '우리 가족만 들어올 수 있어요';
      msg.textContent = state.error ? `로그인하지 못했어요 (${state.error})` : '엄마 · 아빠 · 가민 · 지홍, 네 개의 구글 계정으로만 로그인돼요.';
    }
  },
  async boot() {
    if (this.booted) return;
    this.booted = true;
    this.applyMode();
    this.prefs = await Naom.getPrefs();
    if (Naom.isFirstRun()) { $('#welcome').hidden = false; return; }
    this.show(this.defaultView());
    if (Naom.demo) {
      this.markPart();
      if (!Naom.getSettings().part) {
        $('#tourTitle').textContent = '나:옴 체험 모드예요 👋';
        $('#tourBody').textContent = '가민·지홍 남매와 베트남에 계신 엄마·아빠가 쓰는 우리 집 현관 로그예요. 위쪽에서 현관 · 부모 화면 · 남매 화면 중 보고 싶은 파트를 골라 보세요. 체험 기록은 이 브라우저에만 저장돼요.';
        $('#tour').hidden = false;
      }
    }
  },

  applyMode() {
    const st = Naom.getSettings();
    document.body.dataset.mode = st.mode;
    document.body.dataset.role = this.isParent() ? 'parent' : 'kid';
    document.body.dataset.auth = Naom.demo ? 'demo' : Naom.cloud ? 'cloud' : 'local';
  },
  isDoor() { return Naom.getSettings().mode === 'door'; },
  isParent() { return Naom.role(Naom.getSettings().user) === 'parent'; },
  defaultView() { return this.isDoor() ? 'door' : this.isParent() ? 'log' : 'memo'; },
  allowed(name) {
    if (this.isDoor()) return ['door', 'settings'].includes(name);
    if (this.isParent()) return ['log', 'settings'].includes(name);
    return ['memo', 'log', 'settings'].includes(name);
  },

  bindWelcome() {
    $$('#welcome [data-mode]').forEach(b => b.addEventListener('click', () => {
      Naom.saveSettings({ mode: b.dataset.mode });
      $('#welcome').hidden = true;
      this.applyMode();
      this.show(this.defaultView());
    }));
  },

  show(name) {
    if (!this.allowed(name)) name = this.defaultView();
    this.view = name;
    $$('.view').forEach(v => v.classList.toggle('active', v.id === 'view-' + name));
    $$('.tab').forEach(t => t.classList.toggle('active', t.dataset.view === name));
    if (name === 'door') { startDoor(); this.renderDoor(); }
    else pauseDoor();
    window.scrollTo(0, 0);
    if (name === 'memo') this.renderMemos();
    if (name === 'log') this.renderLog();
    if (name === 'settings') this.renderSettings();
  },

  async onChange(msg) {
    if (msg.kind === 'prefs') {
      this.prefs = await Naom.getPrefs();
      if (this.view === 'settings') this.renderSettings();
      return;
    }
    if (msg.remote) this.maybeNotify(msg);
    if (msg.kind === 'log' || msg.kind === 'removed' || msg.kind === 'clear') await refreshHomeStatus();
    if (this.view === 'door') this.renderDoor();
    if (this.view === 'memo') this.renderMemos();
    if (this.view === 'log') this.renderLog();
  },

  // 남매는 서로의 기록·메모를, 부모님은 '귀가 알림'을 켰을 때 귀가만
  maybeNotify(msg) {
    if (msg.kind !== 'log' && msg.kind !== 'memo') return;
    const st = Naom.getSettings();
    if (st.mode === 'door') {
      if (msg.kind === 'memo') this.toast(`📝 ${Naom.nameOf(msg.memberId)}: ${msg.preview}`, 'memo');
      return;
    }
    if (msg.memberId && msg.memberId === st.user) return;
    const ok = this.isParent() ? !!(this.prefs && this.prefs[st.user]) && msg.kind === 'log' && msg.type === 'home' : true;
    if (!ok) return;
    const who = Naom.nameOf(msg.memberId);
    const body = msg.kind === 'log' ? `${who}: ${TYPES[msg.type].say} (${TYPES[msg.type].label})` : `${who}: ${msg.preview}`;
    this.toast('🔔 ' + body, msg.kind === 'log' ? msg.type : 'memo');
    if (navigator.vibrate) navigator.vibrate(120);
    if (!('Notification' in window) || Notification.permission !== 'granted') return;
    if (this.swReg) this.swReg.showNotification('나:옴', { body, icon: 'icon-192.png', badge: 'icon-192.png', tag: msg.id });
    else { try { new Notification('나:옴', { body, icon: 'icon-192.png' }); } catch (e) { /* 미지원 */ } }
  },

  /* ---------- 공통 ---------- */
  url(blob, group) {
    if (typeof blob === 'string') return blob; // 가족 공유 모드는 이미 data: 주소
    const u = URL.createObjectURL(blob);
    (this.urls[group] ||= []).push(u);
    return u;
  },
  revoke(group) { (this.urls[group] || []).forEach(u => URL.revokeObjectURL(u)); this.urls[group] = []; },
  toast(msg, type = 'memo') {
    const el = document.createElement('div');
    el.className = `toast ${type}`;
    el.textContent = msg;
    $('#toasts').appendChild(el);
    const all = $$('#toasts .toast');
    all.slice(0, Math.max(0, all.length - 2)).forEach(x => x.remove()); // 최대 2개만
    setTimeout(() => el.classList.add('leaving'), 2800);
    setTimeout(() => el.remove(), 3300);
  },
  whoLabel(id) { const m = Naom.member(id); return m ? `${m.emoji} ${esc(m.name)}` : '가족'; },
  async statusChips() {
    const status = await Naom.getStatus();
    return Naom.members().filter(m => m.role === 'kid').map(m => {
      const s = status[m.id];
      return `<li class="st ${s ? s.type : 'none'}"><span>${m.emoji}</span><b>${esc(m.name)}</b><em>${stateText(s)}</em>${s ? `<time>${shortDay(s.time)} ${hhmm(s.time)}</time>` : ''}</li>`;
    }).join('');
  },

  /* ---------- 현관 ---------- */
  bindDoor() {
    $('#demoKeys').addEventListener('click', e => {
      const b = e.target.closest('[data-demo]');
      if (b && doorActive && !guestMode) demoFire(b.dataset.demo);
    });
    $('#guestBtn').addEventListener('click', () => {
      guestMode = !guestMode;
      $('#guestCover').hidden = !guestMode;
      $('#guestBtn').textContent = guestMode ? '📷 카메라 다시 켜기' : '🙈 손님 모드';
      $('#guestBtn').classList.toggle('on', guestMode);
      if (guestMode) { stopDetect(); stopClip(); } else startDetect();
    });
  },
  async renderDoor() { $('#doorStatus').innerHTML = `<ul>${await this.statusChips()}</ul>`; },
  flash(type, who) {
    const t = TYPES[type];
    const el = $('#doorFlash');
    el.className = `door-flash ${type}`;
    el.innerHTML = `<span class="f-emoji">${t.emoji}</span><b>${esc(Naom.nameOf(who))} · ${t.say}</b><small>${t.label} 기록 중</small>`;
    el.hidden = false;
    void el.offsetWidth;
    el.classList.add('show');
    clearTimeout(this.flashTimer);
    this.flashTimer = setTimeout(() => { el.hidden = true; el.classList.remove('show'); }, 1800);
  },

  /* ---------- 메모 ---------- */
  bindMemo() {
    $('#quickGrid').innerHTML = MEMO_PRESETS.map(p =>
      `<button type="button" class="quick ${p.id}" data-preset="${p.id}"><span>${p.emoji}</span>${esc(p.label)}</button>`).join('');
    $('#visitChips').innerHTML = VISIT_COUNTS.map(n =>
      `<button type="button" class="chip" data-visit="${n}">${n === VISIT_COUNTS[VISIT_COUNTS.length - 1] ? `${n}명 이상` : `${n}명`}</button>`).join('');
    $('#etaChips').innerHTML = ETA_AFTER_MIN.map(m =>
      `<button type="button" class="chip" data-after="${m}">${m < 60 ? `${m}분 뒤` : `${m / 60}시간 뒤`}</button>`).join('');

    $('#quickGrid').addEventListener('click', e => {
      const b = e.target.closest('[data-preset]');
      if (!b) return;
      const p = MEMO_PRESETS.find(x => x.id === b.dataset.preset);
      if (p.sub) { this.openSub(p.sub, b); return; }
      this.openSub(null);
      if (p.loc) this.sendWithLocation(p, b);
      else this.send({ kind: p.id, body: p.body }, b);
    });
    $('#visitChips').addEventListener('click', e => {
      const b = e.target.closest('[data-visit]');
      if (!b) return;
      const n = +b.dataset.visit;
      const last = VISIT_COUNTS[VISIT_COUNTS.length - 1];
      this.send({ kind: 'visit', body: `친구 ${n}명${n === last ? ' 이상' : ''} 와 있어요` }, b).then(() => this.openSub(null));
    });
    $('#etaChips').addEventListener('click', e => {
      const b = e.target.closest('[data-after]');
      if (!b) return;
      const d = new Date(Date.now() + +b.dataset.after * 60000);
      d.setMinutes(Math.ceil(d.getMinutes() / 10) * 10);
      this.send({ kind: 'eta', body: `${hhmm(d)}쯤 귀가 예정` }, b).then(() => this.openSub(null));
    });
    $('#etaSend').addEventListener('click', e => {
      const t = $('#etaTime').value;
      if (!t) { this.toast('시간을 골라 주세요', 'err'); return; }
      this.send({ kind: 'eta', body: `${t}쯤 귀가 예정` }, e.currentTarget).then(() => this.openSub(null));
    });
    $('#freeForm').addEventListener('submit', e => {
      e.preventDefault();
      const body = $('#freeText').value.trim();
      if (!body) return;
      this.send({ kind: 'free', body }, $('#freeForm button')).then(ok => { if (ok) $('#freeText').value = ''; });
    });
    $('#moreMemos').addEventListener('click', () => { this.memoMore = !this.memoMore; this.renderMemos(); });
  },
  openSub(id, btn) {
    const already = id && !$('#' + id).hidden;
    $$('.quick-sub').forEach(s => { s.hidden = true; });
    $$('.quick').forEach(q => q.classList.remove('open'));
    if (!id || already) return;
    $('#' + id).hidden = false;
    if (btn) btn.classList.add('open');
    if (id === 'subEta' && !$('#etaTime').value) {
      const d = new Date(Date.now() + 2 * 3600 * 1000);
      $('#etaTime').value = `${two(d.getHours())}:${two(Math.floor(d.getMinutes() / 10) * 10)}`;
    }
  },
  async send({ kind, body, loc = null }, btn) {
    if (btn) btn.disabled = true;
    try {
      await Naom.addMemo({ memberId: Naom.getSettings().user, kind, body, loc });
      if (btn) { btn.classList.add('sent'); setTimeout(() => btn.classList.remove('sent'), 900); }
      this.toast(`보냈어요 · ${body}`, 'memo');
      return true;
    } catch (e) {
      console.error(e);
      this.toast('메모를 보내지 못했어요. 인터넷 연결을 확인해 주세요.', 'err');
      return false;
    } finally { if (btn) btn.disabled = false; }
  },
  sendWithLocation(p, btn) {
    if (!navigator.geolocation) { this.toast('이 브라우저는 위치를 지원하지 않아요', 'err'); return; }
    btn.disabled = true;
    this.toast('📍 위치 찾는 중…', 'memo');
    navigator.geolocation.getCurrentPosition(pos => {
      const loc = { lat: +pos.coords.latitude.toFixed(5), lng: +pos.coords.longitude.toFixed(5), acc: Math.round(pos.coords.accuracy) };
      this.send({ kind: p.id, body: p.body, loc }, btn);
    }, () => { btn.disabled = false; this.toast('위치를 가져오지 못했어요', 'err'); }, { enableHighAccuracy: true, timeout: 10000 });
  },
  memoItem(m) {
    const loc = m.loc ? `<a class="loc" href="https://maps.google.com/?q=${m.loc.lat},${m.loc.lng}" target="_blank" rel="noopener">📍 보낸 순간의 위치</a>` : '';
    return `<li class="memo kind-${esc(m.kind)}"><div class="memo-head"><b>${this.whoLabel(m.memberId)}</b><time>${shortDay(m.time)} ${hhmm(m.time)}</time></div><p>${esc(m.body || '')}</p>${loc}</li>`;
  },
  async renderMemos() {
    const list = await Naom.getRecentMemos(this.memoMore ? 72 : 24);
    const shown = this.memoMore ? list : list.slice(0, 3);
    $('#memoList').innerHTML = shown.length ? shown.map(m => this.memoItem(m)).join('') : '<li class="empty">오늘 남긴 메모가 없어요</li>';
    const more = $('#moreMemos');
    more.hidden = false;
    more.textContent = this.memoMore ? '최근 3개만 보기' : '지난 메모 더 보기 (3일)';
  },

  /* ---------- 기록 ---------- */
  bindLog() {
    $('#dayPrev').addEventListener('click', () => this.shiftDay(-1));
    $('#dayNext').addEventListener('click', () => this.shiftDay(1));
    $('#monPrev').addEventListener('click', () => this.shiftMonth(-1));
    $('#monNext').addEventListener('click', () => this.shiftMonth(1));
    $('#calGrid').addEventListener('click', e => {
      const b = e.target.closest('[data-key]');
      if (!b || b.disabled) return;
      this.dayKey = b.dataset.key;
      this.renderLog();
    });
    $('#clipGrid').addEventListener('click', e => {
      const c = e.target.closest('.clip');
      const v = c && c.querySelector('video');
      if (v) { v.paused ? v.play() : v.pause(); }
    });
    $('#playDay').addEventListener('click', () => this.playDay());
    $('#closePlayer').addEventListener('click', () => this.closePlayer());
    $('#saveDay').addEventListener('click', () => Reel.make({
      logs: this.dayLogs, title: '하루 모아보기', sub: longDate(this.dayKey),
      filename: `나옴_${this.dayKey}_하루모아보기`,
    }));
    $('#saveMonth').addEventListener('click', async () => {
      const btn = $('#saveMonth');
      btn.disabled = true;
      btn.textContent = '이번 달 영상 불러오는 중…';
      try {
        const logs = await Naom.getLogsWithVideoByMonth(this.monthKey);
        const [y, m] = this.monthKey.split('-').map(Number);
        await Reel.make({ logs, title: '한 달 모아보기', sub: `${y}년 ${m}월`, filename: `나옴_${this.monthKey}_한달모아보기`, showDates: true });
      } finally { btn.disabled = false; btn.textContent = '⬇ 이번 달 한 영상으로 받기'; }
    });
    $('#reelCancel').addEventListener('click', () => { Reel.cancelled = true; });
    $('#undoBtn').addEventListener('click', async () => {
      const btn = $('#undoBtn');
      if (!this.undoArmed) {
        this.undoArmed = true;
        btn.classList.add('armed');
        btn.textContent = '정말 지울까요? 한 번 더 누르세요';
        setTimeout(() => { this.undoArmed = false; btn.classList.remove('armed'); this.renderUndo(); }, 3000);
        return;
      }
      this.undoArmed = false;
      try {
        const l = await Naom.undoLastLog();
        if (l) this.toast(`${Naom.nameOf(l.memberId)} ${hhmm(l.time)} ${TYPES[l.type].label} 기록을 지웠어요`, 'err');
      } catch (e) { console.error(e); this.toast('되돌리지 못했어요', 'err'); }
    });
    $('#commentForm').addEventListener('submit', async e => {
      e.preventDefault();
      const body = $('#commentInput').value.trim();
      if (!body) return;
      await Naom.addComment({ dateKey: this.dayKey, memberId: Naom.getSettings().user, body });
      $('#commentInput').value = '';
    });
  },
  shiftDay(n) {
    const d = keyToDate(this.dayKey);
    d.setDate(d.getDate() + n);
    const k = Naom.dateKey(d);
    if (k > Naom.dateKey(new Date())) return;
    this.dayKey = k;
    this.monthKey = k.slice(0, 7);
    this.renderLog();
  },
  shiftMonth(n) {
    const [y, m] = this.monthKey.split('-').map(Number);
    const k = Naom.dateKey(new Date(y, m - 1 + n, 1)).slice(0, 7);
    if (k > Naom.dateKey(new Date()).slice(0, 7)) return;
    this.monthKey = k;
    this.renderCalendar();
  },
  async renderLog() {
    this.revoke('log');
    Naom.connection().then(c => {
      const warn = $('#syncWarn');
      warn.hidden = c.shared || c.demo || Naom.getSettings().mode !== 'phone';
      warn.textContent = '지금은 이 기기 안에만 저장되고 있어서 현관 기기의 기록이 여기 보이지 않아요.';
    });
    $('#logStatus').innerHTML = await this.statusChips();
    const key = this.dayKey;
    $('#dayTitle').textContent = longDate(key);
    $('#dayNext').disabled = key >= Naom.dateKey(new Date());
    // 기록 화면에는 메모를 보여 주지 않아요 (메모는 메모 탭에서만)
    const [logs, comments] = await Promise.all([Naom.getLogsByDate(key), Naom.getComments(key)]);
    if (key !== this.dayKey) return;
    logs.sort((a, b) => a.time - b.time);
    this.dayLogs = logs;
    $('#clipGrid').innerHTML = logs.length ? logs.map(l => this.clipCard(l)).join('') : '<p class="empty">이 날은 현관 기록이 없어요</p>';
    const hasVideo = logs.some(l => l.video);
    $('#playDay').disabled = !hasVideo;
    $('#saveDay').disabled = !hasVideo;

    $('#commentList').innerHTML = comments.length
      ? comments.map(c => `<li><b>${this.whoLabel(c.memberId)}</b><p>${esc(c.body)}</p><time>${hhmm(c.time)}</time></li>`).join('')
      : '<li class="empty">아직 코멘트가 없어요</li>';
    this.renderUndo();
    this.renderCalendar();
  },
  // '마지막 기록 되돌리기': 몸짓을 잘못했을 때 (오늘 기록만)
  async renderUndo() {
    const btn = $('#undoBtn');
    if (this.undoArmed) return;
    const l = this.isParent() || this.dayKey !== Naom.dateKey(new Date()) ? null : await Naom.lastLog();
    btn.hidden = !l || l.dateKey !== Naom.dateKey(new Date());
    if (l) btn.textContent = `↩ 마지막 기록 되돌리기 · ${Naom.nameOf(l.memberId)} ${hhmm(l.time)} ${TYPES[l.type].label}`;
  },
  clipCard(l) {
    const t = TYPES[l.type];
    const media = l.video
      ? `<video src="${this.url(l.video, 'log')}" muted playsinline loop preload="metadata"></video>`
      : `<div class="no-video">${t.emoji}</div>`;
    return `<figure class="clip ${l.type}">${media}<figcaption><span class="badge">${t.emoji} ${t.say}</span><b>${esc(Naom.nameOf(l.memberId))}</b><time>${hhmm(l.time)}</time></figcaption></figure>`;
  },
  playDay() {
    const clips = this.dayLogs.filter(l => l.video);
    if (!clips.length) return;
    this.revoke('player');
    const box = $('#dayPlayer'), v = $('#dayPlayerVideo'), cap = $('#dayPlayerCap');
    box.hidden = false;
    let i = 0;
    const next = () => {
      if (i >= clips.length) { this.closePlayer(); return; }
      const l = clips[i++];
      v.src = this.url(l.video, 'player');
      cap.textContent = `${i}/${clips.length} · ${hhmm(l.time)} · ${Naom.nameOf(l.memberId)} · ${TYPES[l.type].say}`;
      v.play().catch(() => {});
    };
    v.onended = next;
    next();
  },
  closePlayer() {
    const v = $('#dayPlayerVideo');
    v.pause();
    v.onended = null;
    v.removeAttribute('src');
    v.load();
    $('#dayPlayer').hidden = true;
    this.revoke('player');
  },
  async renderCalendar() {
    const mk = this.monthKey;
    const [y, m] = mk.split('-').map(Number);
    $('#monTitle').textContent = `${y}년 ${m}월`;
    $('#monNext').disabled = mk >= Naom.dateKey(new Date()).slice(0, 7);
    const logs = await Naom.getLogsByMonth(mk);
    const byDay = {};
    logs.forEach(l => { (byDay[l.dateKey] ||= { out: 0, home: 0, gym: 0 })[l.type]++; });
    $('#saveMonth').disabled = !logs.some(l => l.video || l.hasVideo);
    const startDow = new Date(y, m - 1, 1).getDay();
    const days = new Date(y, m, 0).getDate();
    const todayKey = Naom.dateKey(new Date());
    let html = '';
    for (let i = 0; i < startDow; i++) html += '<span class="cal-cell blank"></span>';
    for (let d = 1; d <= days; d++) {
      const key = `${mk}-${two(d)}`;
      const c = byDay[key];
      const dots = c ? Object.entries(c).filter(([, n]) => n).map(([t]) => `<i class="dot ${t}"></i>`).join('') : '';
      const cls = ['cal-cell'];
      if (key === todayKey) cls.push('today');
      if (key === this.dayKey) cls.push('selected');
      html += `<button type="button" class="${cls.join(' ')}" data-key="${key}" ${key > todayKey ? 'disabled' : ''}><span class="num">${d}</span><span class="dots">${dots}</span></button>`;
    }
    $('#calGrid').innerHTML = html;
  },

  /* ---------- 설정 ---------- */
  bindSettings() {
    $('#setUser').innerHTML = Naom.members().map(m => `<option value="${m.id}">${m.emoji} ${esc(m.name)}</option>`).join('');
    $('#setUser').addEventListener('change', e => {
      Naom.saveSettings({ user: e.target.value });
      this.applyMode();
      this.show('settings');
    });
    $('#modeSeg').addEventListener('click', e => {
      const b = e.target.closest('[data-mode]');
      if (!b) return;
      Naom.saveSettings({ mode: b.dataset.mode });
      this.applyMode();
      this.show('settings');
      this.toast(b.dataset.mode === 'door' ? '이 기기를 현관 기기로 바꿨어요' : '이 기기를 내 폰으로 바꿨어요', 'home');
    });
    $('#homeAlert').addEventListener('change', async e => {
      const on = e.target.checked;
      try {
        await Naom.setHomeAlert(Naom.getSettings().user, on);
        this.prefs = await Naom.getPrefs();
        this.toast(on ? '귀가 알림을 켰어요' : '귀가 알림을 껐어요', 'home');
      } catch (err) { e.target.checked = !on; this.toast('설정을 저장하지 못했어요', 'err'); }
    });
    $('#copyTopic').addEventListener('click', async () => {
      const t = $('#myTopic').textContent;
      try { await navigator.clipboard.writeText(t); this.toast('토픽 이름을 복사했어요', 'home'); }
      catch (e) { this.toast(t, 'memo'); }
    });
    $('#notifBtn').addEventListener('click', async () => {
      if (!('Notification' in window)) { this.toast('이 브라우저는 알림을 지원하지 않아요', 'err'); return; }
      await Notification.requestPermission();
      this.renderSettings();
    });
    const to = new Date(), from = new Date(); from.setDate(from.getDate() - 2);
    $('#demoFrom').value = Naom.dateKey(from);
    $('#demoTo').value = Naom.dateKey(to);
    $('#demoExport').addEventListener('click', () => this.exportDemo());
    $('#demoReset').addEventListener('click', async () => {
      await Naom.resetDemo();
      this.toast('샘플 기록으로 되돌렸어요', 'home');
      this.show(this.defaultView());
    });
    $('#wipeDay').value = Naom.dateKey(new Date());
    $('#wipeDay').max = Naom.dateKey(new Date());
    $('#wipeDay').addEventListener('change', () => { this.wipeArmed = false; $('#wipeBtn').textContent = '이 날 지우기'; });
    $('#wipeBtn').addEventListener('click', async () => {
      const btn = $('#wipeBtn');
      const key = $('#wipeDay').value;
      if (!key) { this.toast('지울 날짜를 골라 주세요', 'err'); return; }
      if (!this.wipeArmed) {
        this.wipeArmed = true;
        btn.textContent = `${longDate(key)} 정말 지울까요?`;
        setTimeout(() => { this.wipeArmed = false; btn.textContent = '이 날 지우기'; }, 3000);
        return;
      }
      this.wipeArmed = false;
      btn.disabled = true;
      btn.textContent = '지우는 중…';
      try {
        await Naom.clearDay(key);
        this.toast(`${longDate(key)} 기록을 지웠어요`, 'err');
      } catch (e) { console.error(e); this.toast('지우지 못했어요', 'err'); }
      finally { btn.disabled = false; btn.textContent = '이 날 지우기'; }
    });
  },
  async exportDemo() {
    const from = $('#demoFrom').value, to = $('#demoTo').value;
    if (!from || !to || from > to) { this.toast('날짜를 다시 골라 주세요', 'err'); return; }
    const btn = $('#demoExport');
    btn.disabled = true;
    btn.textContent = '만드는 중…';
    try {
      const pack = await Naom.exportDemo(from, to, { memos: $('#demoMemos').checked });
      if (!pack.logs.length) { this.toast('그 기간에는 현관 기록이 없어요', 'err'); return; }
      const blob = new Blob([JSON.stringify(pack)], { type: 'application/json' });
      downloadBlob(blob, 'demo-data.json');
      const mb = (blob.size / 1048576).toFixed(1);
      this.toast(`demo-data.json (${mb}MB, 기록 ${pack.logs.length}개)을 받았어요${blob.size > 24 * 1048576 ? ' · 25MB가 넘어서 기간을 줄여 주세요' : ''}`, 'home');
    } catch (e) { console.error(e); this.toast('샘플을 만들지 못했어요', 'err'); }
    finally { btn.disabled = false; btn.textContent = '샘플 파일 만들기'; }
  },
  async renderSettings() {
    const st = Naom.getSettings();
    const me = Naom.member(st.user);
    $('#accountIco').textContent = me ? me.emoji : '👤';
    $('#accountWho').textContent = me ? me.name : '';
    $('#setUser').value = st.user;
    $$('#modeSeg button').forEach(b => b.classList.toggle('active', b.dataset.mode === st.mode));
    $('#homeAlert').checked = !!(this.prefs && this.prefs[st.user]);
    const perm = ('Notification' in window) ? Notification.permission : 'unsupported';
    const nb = $('#notifBtn');
    nb.textContent = perm === 'granted' ? '켜짐' : perm === 'denied' ? '막힘' : perm === 'unsupported' ? '미지원' : '허용';
    nb.disabled = perm !== 'default';

    const c = await Naom.connection();
    $('#accountEmail').textContent = c.demo ? '체험 모드 · 로그인 없이 둘러보는 중' : c.email;
    $('#pushStatus').textContent = c.demo ? '체험 모드에서는 가족 폰으로 알림을 보내지 않아요'
      : c.pushOn ? (this.isParent() ? '귀가 알림을 켰을 때만 이 토픽으로 와요' : '다른 가족의 외출·귀가·운동·메모가 와요')
        : '꺼져 있어요 (가족 명단에 토픽 앞부분이 없어요)';
    $('#pushHow').hidden = !c.pushOn;
    if (c.pushOn) $('#myTopic').textContent = c.topic;
    $('#connStatus').textContent = c.demo
      ? (c.demoSource === 'pack' ? '🟡 체험 모드 · 가민의 실사용 샘플 기록' : '🟡 체험 모드 · 기본 샘플 기록')
      : c.shared ? '🟢 가족 공유 중 · 모든 폰에 실시간 반영'
        : c.configured ? `🔴 연결 실패 → 이 기기에만 저장 중 (${c.error})` : '⚪ 이 기기에만 저장 중';
  },

  /* ---------- 체험 모드: 파트 고르기 ---------- */
  bindDemo() {
    $('#demoParts').addEventListener('click', e => {
      const b = e.target.closest('[data-part]');
      if (b) this.openPart(b.dataset.part);
    });
    $('#tourSkip').addEventListener('click', () => { $('#tour').hidden = true; });
  },
  openPart(id) {
    const p = DEMO_PARTS[id];
    // 체험 기록이 있는 마지막 날을 먼저 보여 줘요
    Naom.lastLog().then(l => { if (l && p.view === 'log' && this.dayKey === Naom.dateKey(new Date())) { this.dayKey = l.dateKey; this.monthKey = l.dateKey.slice(0, 7); this.renderLog(); } });
    const [user, mode] = p.who.split(':');
    Naom.saveSettings({ user, mode, part: id });
    this.applyMode();
    this.show(p.view);
    this.markPart();
    $('#tourTitle').textContent = p.title;
    $('#tourBody').textContent = p.body;
    $('#tour').hidden = false;
  },
  markPart() {
    const part = Naom.getSettings().part;
    $$('#demoParts button').forEach(b => b.classList.toggle('active', b.dataset.part === part));
  },
};
