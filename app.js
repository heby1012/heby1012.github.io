'use strict';

// index.html 의 <script data-version> 값. 휴대폰이 최신 버전인지 설정 화면에서 확인할 수 있다
const APP_VERSION = document.querySelector('script[data-version]')?.dataset.version || '';

// 기본 단어는 같은 폴더의 words.csv 에서 읽는다 (구글 시트를 연결하면 시트 단어를 대신 쓴다)
const BUILTIN_CSV = 'words.csv';

// ───────── 저장소 ─────────
const store = {
  get(k, fallback) {
    try {
      const v = localStorage.getItem('wordbook.' + k);
      return v == null ? fallback : JSON.parse(v);
    } catch { return fallback; }
  },
  set(k, v) {
    try { localStorage.setItem('wordbook.' + k, JSON.stringify(v)); } catch {}
  },
};

// ───────── CSV ─────────
const HEADERS = {
  english: ['영어', '영단어', '단어', 'english', 'word', 'words'],
  korean: ['뜻', '한글', '한국어', '의미', 'korean', 'meaning', 'meanings'],
  example: ['예문', 'example', 'sentence'],
  unit: ['단원', 'unit', 'lesson', 'day', '과'],
};

function parseRows(text) {
  const rows = [];
  let row = [], field = '', inQuotes = false;
  const s = text.replace(/^﻿/, '');
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (inQuotes) {
      if (c === '"') {
        if (s[i + 1] === '"') { field += '"'; i++; } else inQuotes = false;
      } else field += c;
    } else if (c === '"') inQuotes = true;
    else if (c === ',') { row.push(field); field = ''; }
    else if (c === '\n') { row.push(field); field = ''; rows.push(row); row = []; }
    else if (c !== '\r') field += c;
  }
  if (field || row.length) { row.push(field); rows.push(row); }
  return rows;
}

// 1행이 제목이면 열 이름으로 찾고, 아니면 A=영어, B=뜻, C=예문, D=단원으로 읽는다. "No." 등 다른 열은 무시.
function parseWords(text) {
  const rows = parseRows(text).filter(r => r.some(c => c.trim()));
  if (!rows.length) return [];
  const header = rows[0].map(c => c.trim().toLowerCase());
  const find = names => header.findIndex(h => names.includes(h));
  const iEng = find(HEADERS.english), iKor = find(HEADERS.korean);
  const hasHeader = iEng >= 0 || iKor >= 0;
  const cols = {
    eng: iEng >= 0 ? iEng : 0,
    kor: iKor >= 0 ? iKor : 1,
    ex: hasHeader ? find(HEADERS.example) : 2,
    unit: hasHeader ? find(HEADERS.unit) : 3,
  };
  const seen = new Set();
  const words = [];
  for (const r of rows.slice(hasHeader ? 1 : 0)) {
    const col = i => (i >= 0 && r[i] != null ? r[i].trim() : '');
    const w = { english: col(cols.eng), korean: col(cols.kor), example: col(cols.ex), unit: col(cols.unit) };
    if (!w.english || !w.korean || seen.has(keyOf(w))) continue;
    seen.add(keyOf(w));
    words.push(w);
  }
  return words;
}

// ───────── 구글 시트 ─────────
const SHARE_HELP = "시트를 열 수 없어요. 구글 시트의 [공유]에서 '링크가 있는 모든 사용자'로 바꿔 주세요.";

function toCsvUrl(input) {
  const url = input.trim();
  if (!url) return null;
  const gid = (url.match(/[#&?]gid=(\d+)/) || [])[1];
  // [파일] → [공유] → [웹에 게시]로 만든 링크
  if (url.includes('/spreadsheets/d/e/')) {
    const base = url.split(/[?#]/)[0].replace(/\/(pubhtml|pub)?\/?$/, '');
    return `${base}/pub?output=csv${gid ? '&gid=' + gid : ''}`;
  }
  const m = url.match(/\/spreadsheets\/d\/([a-zA-Z0-9_-]+)/);
  const id = m ? m[1] : (/^[a-zA-Z0-9_-]{20,}$/.test(url) ? url : null);
  if (!id) return null;
  return `https://docs.google.com/spreadsheets/d/${id}/gviz/tq?tqx=out:csv&headers=1${gid ? '&gid=' + gid : ''}`;
}

async function importSheet(url) {
  const csvUrl = toCsvUrl(url);
  if (!csvUrl) throw new Error('구글 시트 링크가 올바르지 않아요.');
  let res;
  try {
    res = await fetch(csvUrl, { cache: 'no-store' });
  } catch {
    throw new Error('시트를 열 수 없어요. 인터넷 연결과 공유 설정(링크가 있는 모든 사용자)을 확인해 주세요.');
  }
  if ([401, 403, 404].includes(res.status)) throw new Error(SHARE_HELP);
  if (!res.ok) throw new Error(`시트를 불러오지 못했어요. (오류 ${res.status})`);
  const text = await res.text();
  // 공유가 안 된 시트는 CSV 대신 로그인 페이지(HTML)가 온다
  if (/^\s*</.test(text)) throw new Error(SHARE_HELP);
  const words = parseWords(text);
  if (!words.length) throw new Error('시트에서 단어를 찾지 못했어요. 1행에 Word, Meaning 제목을 적어 주세요.');

  state.words = words;
  state.sheetUrl = url.trim();
  if (state.unit && !units().includes(state.unit)) setUnit(null);
  store.set('words', words);
  store.set('sheetUrl', state.sheetUrl);
  return words.length;
}

// ───────── 상태 ─────────
// 같은 단어가 여러 단원에 나올 수 있어서 단원까지 묶어서 구분한다
const keyOf = w => `${w.unit}|${w.english}`.trim().toLowerCase();

// 교재(Bricks1/Bricks2): 단원 이름이 교재 이름으로 시작하는 단어만 쓴다
const BOOKS = ['Bricks1', 'Bricks2', 'Writing3'];
// 홈 화면에는 시리즈(Bricks / Writing)만 보이고, 몇 권인지는 설정에서 고른다
const SERIES = [
  { name: 'Bricks', books: ['Bricks1', 'Bricks2'], def: 'Bricks2' },
  { name: 'Writing', books: ['Writing3'], def: 'Writing3' },
];
const seriesOf = b => SERIES.find(x => x.books.includes(b)) || SERIES[0];
const bookPick = () => ({ ...Object.fromEntries(SERIES.map(x => [x.name, x.def])), ...store.get('bookPick', {}) });
const inBook = (w, b) => (w.unit || '').toLowerCase().startsWith(b.toLowerCase());

const state = {
  // 지난번에 받아 둔 단어로 먼저 그리고, 새 단어는 아래에서 받아 온다
  allWords: store.get(store.get('sheetUrl', '') ? 'words' : 'builtinWords', null) || [],
  book: store.get('book', 'Bricks2'),
  // 교재 이름이 붙은 단어가 없으면(구글 시트 등) 전부 쓴다
  get words() {
    const b = this.allWords.filter(w => inBook(w, this.book));
    return b.length ? b : this.allWords;
  },
  set words(v) { this.allWords = v; },
  unit: store.get('unit', null),
  sheetUrl: store.get('sheetUrl', ''),
  screen: 'home',
  src: 'all',
};

const LABEL = { all: '단어' };

async function loadBuiltin() {
  const res = await fetch(`${BUILTIN_CSV}?t=${Date.now()}`, { cache: 'no-store' });
  if (!res.ok) throw new Error(`단어 파일을 불러오지 못했어요. (오류 ${res.status})`);
  const words = parseWords(await res.text());
  state.words = words;
  if (state.unit && !units().includes(state.unit)) setUnit(null);
  store.set('builtinWords', words);
}

// 단어가 바뀌면 공부 중인 카드·퀴즈는 그대로 두고, 목록 화면만 다시 그린다
function refreshView() {
  if (state.screen === 'home') renderHome();
  else if (state.screen === 'settings') renderSettings();
  else if (state.screen === 'cross' && !cross) renderCrossList();
}

function units() {
  return [...new Set(state.words.map(w => w.unit).filter(Boolean))];
}

function hasBooks() {
  return state.allWords.some(w => BOOKS.some(b => inBook(w, b)));
}

// 설정에서 시리즈의 몇 권을 쓸지 고른다. 지금 보고 있는 시리즈면 바로 바꾼다
function pickBook(b) {
  const sr = seriesOf(b);
  store.set('bookPick', { ...bookPick(), [sr.name]: b });
  if (seriesOf(state.book) === sr) setBook(b);
}

function setBook(b) {
  state.book = b;
  store.set('book', b);
  if (state.unit && !units().includes(state.unit)) setUnit(null);
}

function setUnit(u) {
  state.unit = u;
  store.set('unit', u);
}

function wordsFor(src) {
  return state.unit ? state.words.filter(w => w.unit === state.unit) : state.words;
}


// ───────── 발음 ─────────
let voice = null;
let utterance = null; // 크롬이 말하는 도중에 지워 버리지 않게 붙잡아 둔다

// 안드로이드는 언어 코드가 en_US 처럼 올 때도 있다
const isEnglish = v => /^en[-_]/i.test(v.lang);
const isUS = v => /^en[-_]us$/i.test(v.lang);

function pickVoice() {
  const en = speechSynthesis.getVoices().filter(isEnglish);
  // 기기에 들어 있는(인터넷 없이 되는) 미국 영어 음성을 먼저 고른다
  voice = en.find(v => isUS(v) && v.localService) || en.find(isUS) || en.find(v => v.localService) || en[0] || null;
}
if ('speechSynthesis' in window) {
  pickVoice();
  speechSynthesis.onvoiceschanged = pickVoice;
}

function speak(text) {
  if (!('speechSynthesis' in window)) return;
  const say = () => {
    const u = new SpeechSynthesisUtterance(text);
    u.lang = voice ? voice.lang.replace('_', '-') : 'en-US';
    if (voice) u.voice = voice;
    u.rate = 0.85;
    u.volume = 1;
    utterance = u;
    speechSynthesis.speak(u);
    if (speechSynthesis.paused) speechSynthesis.resume();
  };
  // 말하는 중에 cancel 하고 바로 speak 하면 안드로이드 크롬이 새 말을 버릴 때가 있다
  if (speechSynthesis.speaking || speechSynthesis.pending) {
    speechSynthesis.cancel();
    setTimeout(say, 100);
  } else {
    say();
  }
}

// ───────── 화면 조각 ─────────
const $app = document.getElementById('app');

const esc = s => String(s).replace(/[&<>"']/g, c =>
  ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

const svg = d => `<svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="${d}"/></svg>`;
const ICON = {
  back: svg('M20 11H7.83l5.59-5.59L12 4l-8 8 8 8 1.41-1.41L7.83 13H20v-2z'),
  gear: svg('M19.14 12.94a7.07 7.07 0 0 0 .06-.94 7.07 7.07 0 0 0-.06-.94l2.03-1.58a.49.49 0 0 0 .12-.61l-1.92-3.32a.49.49 0 0 0-.59-.22l-2.39.96a7.03 7.03 0 0 0-1.63-.94l-.36-2.54A.48.48 0 0 0 13.92 2h-3.84a.48.48 0 0 0-.48.41l-.36 2.54a7.37 7.37 0 0 0-1.63.94l-2.39-.96a.49.49 0 0 0-.59.22L2.71 8.47a.48.48 0 0 0 .12.61l2.03 1.58a7.4 7.4 0 0 0 0 1.88l-2.03 1.58a.49.49 0 0 0-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.04.7 1.63.94l.36 2.54c.05.24.25.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54a7.03 7.03 0 0 0 1.63-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32a.48.48 0 0 0-.12-.61l-2.01-1.58zM12 15.6A3.6 3.6 0 1 1 12 8.4a3.6 3.6 0 0 1 0 7.2z'),
  speak: svg('M3 9v6h4l5 5V4L7 9H3zm13.5 3A4.5 4.5 0 0 0 14 7.97v8.05A4.47 4.47 0 0 0 16.5 12zM14 3.23v2.06a7 7 0 0 1 0 13.42v2.06A9 9 0 0 0 14 3.23z'),
  shuffle: svg('M10.59 9.17 5.41 4 4 5.41l5.17 5.17 1.42-1.41zM14.5 4l2.04 2.04L4 18.59 5.41 20 17.96 7.46 20 9.5V4h-5.5zm.33 9.41-1.41 1.41 3.13 3.13L14.5 20H20v-5.5l-2.04 2.04-3.13-3.13z'),
  check: svg('M12 2a10 10 0 1 0 0 20 10 10 0 0 0 0-20zm-2 15-5-5 1.41-1.41L10 14.17l7.59-7.59L19 8l-9 9z'),
};

function header(title, { back = true, right = '' } = {}) {
  return `<header class="bar">
    ${back ? `<button class="icon" data-act="back" aria-label="뒤로">${ICON.back}</button>` : ''}
    <h1>${esc(title)}</h1>
    <div class="right">${right}</div>
    <span class="ver">${esc(APP_VERSION)}</span>
  </header>`;
}

const speakBtn = text =>
  `<button class="icon speak" data-act="speak" data-text="${esc(text)}" aria-label="발음 듣기">${ICON.speak}</button>`;


const empty = text => `<div class="empty">${esc(text)}</div>`;

// 카카오톡 등 앱 안의 브라우저는 발음 기능이 없어서 크롬으로 열도록 안내한다
const inKakao = /KAKAOTALK/i.test(navigator.userAgent);
const inAppBrowser = inKakao || /; wv\)|NAVER|Instagram|FBAN|FBAV|Line\//i.test(navigator.userAgent);

function openInChrome() {
  const url = location.href.split('#')[0];
  location.href = inKakao
    ? 'kakaotalk://web/openExternal?url=' + encodeURIComponent(url)
    : `intent://${location.host}${location.pathname}#Intent;scheme=https;package=com.android.chrome;end`;
}

const chromeBanner = () => inAppBrowser || !('speechSynthesis' in window)
  ? `<div class="banner">
      <b>🔇 여기서는 발음 소리가 안 나요</b>
      <span>${inKakao ? '카카오톡' : '앱'} 안에서 열려서 그래요. 크롬으로 열면 소리가 나요.</span>
      <button class="btn small" data-act="openChrome">크롬으로 열기</button>
    </div>`
  : '';

// ───────── 홈 ─────────
function renderHome() {
  const us = units();
  const option = (u, label, n) =>
    `<option value="${esc(u)}" ${(state.unit || '') === u ? 'selected' : ''}>${esc(label)} (${n}개)</option>`;
  const menu = (emoji, title, sub, color, href) =>
    `<button class="menu" style="background:${color}" data-act="nav" data-href="${href}">
      <span class="emoji">${emoji}</span><span><b>${title}</b><small>${esc(sub)}</small></span>
    </button>`;

  $app.innerHTML = header('초3 영어 단어장', {
    back: false,
    right: `<button class="icon" data-act="nav" data-href="#/settings" aria-label="설정">${ICON.gear}</button>`,
  }) + `<main>
    ${chromeBanner()}
    ${hasBooks() ? `<div class="book-tabs">${SERIES.map(x => `<button class="${seriesOf(state.book) === x ? 'on' : ''}" data-act="series" data-v="${x.name}">${x.name}</button>`).join('')}</div>` : ''}
    ${us.length ? `<label class="unit-pick"><span>단원</span>
      <select id="unit">
        ${option('', '전체', state.words.length)}
        ${us.map(u => option(u, hasBooks() ? u.replace(/^[a-z]+\d+ /i, '') : u, state.words.filter(w => w.unit === u).length)).join('')}
      </select></label>` : ''}
    ${menu('📖', '카드 학습', '카드를 넘기며 단어 외우기', '#FFCC80', '#/cards/all')}
    ${menu('✏️', '퀴즈', '뜻 맞히기 10문제', '#90CAF9', '#/quiz/all')}
    ${menu('✍️', '철자 쓰기', '뜻 보고 영어 철자 쓰기 10문제', '#F48FB1', '#/spell/all')}
    ${menu('🎙️', '자유 녹음', '하고 싶은 말을 녹음하고 문장 적기', '#A5D6A7', '#/free')}
    ${menu('🧩', '크로스 퍼즐', crossMenuText(), '#FFF59D', '#/cross')}
    ${menu('🎧', 'Shadowing', '영상 보며 문장마다 따라 말하기', '#CE93D8', '#/shadow')}
  </main>`;
}

// ───────── 카드 학습 ─────────
let cards = null;

function startCards(src) {
  const base = wordsFor(src);
  cards = { src, base, list: base, i: 0, flipped: false, shuffled: false };
  renderCards();
  if (base.length) speak(base[0].english);
}

function renderCards() {
  const c = cards;
  const right = `<button class="icon toggle ${c.shuffled ? 'on' : ''}" data-act="shuffle" aria-label="섞기">${ICON.shuffle}</button>`;
  if (!c.list.length) {
    $app.innerHTML = header(`${LABEL[c.src]} 카드`, { right }) + empty('공부할 단어가 없어요.');
    return;
  }
  const w = c.list[c.i];
  const tools = `<div class="tools">${speakBtn(w.english)}</div>`;
  $app.innerHTML = header(`${LABEL[c.src]} 카드`, { right }) + `<main class="cards">
    <div class="progress-text">${c.i + 1} / ${c.list.length}</div>
    <div class="progress"><div style="width:${((c.i + 1) / c.list.length) * 100}%"></div></div>
    <div class="card-wrap" id="swipe">
      <div class="flip ${c.flipped ? 'flipped' : ''}" data-act="flip">
        <div class="face front">${tools}
          <div class="word-big">${esc(w.english)}</div>
          <div class="hint">눌러서 뜻 보기 👆</div>
        </div>
        <div class="face back">${tools}
          <div class="meaning">${esc(w.korean)}</div>
          <div class="sub">${esc(w.english)}</div>
          ${w.example ? `<div class="example">${esc(w.example)}</div>` : ''}
        </div>
      </div>
    </div>
    <div class="row">
      <button class="btn outline" data-act="prev" ${c.i === 0 ? 'disabled' : ''}>◀ 이전</button>
      <button class="btn" data-act="next" ${c.i === c.list.length - 1 ? 'disabled' : ''}>다음 ▶</button>
    </div>
  </main>`;

  // 좌우로 밀어서 넘기기
  const area = document.getElementById('swipe');
  let sx = 0, sy = 0;
  area.addEventListener('touchstart', e => { sx = e.touches[0].clientX; sy = e.touches[0].clientY; }, { passive: true });
  area.addEventListener('touchend', e => {
    const dx = e.changedTouches[0].clientX - sx, dy = e.changedTouches[0].clientY - sy;
    if (Math.abs(dx) > 50 && Math.abs(dx) > Math.abs(dy)) moveCard(dx < 0 ? 1 : -1);
  });
}

function moveCard(step) {
  const c = cards;
  const i = c.i + step;
  if (i < 0 || i >= c.list.length) return;
  c.i = i;
  c.flipped = false;
  renderCards();
  speak(c.list[i].english);
}

// ───────── 퀴즈 ─────────
let quiz = null;

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function makeQuestions(pool, all, count = 10) {
  const distractorPool = pool.length >= 4 ? pool : all;
  return shuffle(pool).slice(0, count).map(w => {
    const askEnglish = Math.random() < 0.5; // true: 영어 보고 뜻 고르기, false: 뜻 보고 영어 고르기
    const text = x => (askEnglish ? x.korean : x.english);
    const correct = text(w);
    // 영어나 뜻이 같은 단어(color/paint = 색칠하다 등)는 오답 보기에서 뺀다
    const same = x => x.korean === w.korean || x.english.toLowerCase() === w.english.toLowerCase();
    const wrongs = shuffle([...new Set(distractorPool.filter(x => !same(x)).map(text))]).slice(0, 3);
    const choices = shuffle([...wrongs, correct]);
    return { word: w, askEnglish, choices, answer: choices.indexOf(correct) };
  });
}

function startQuiz(src) {
  quiz = { src, questions: makeQuestions(wordsFor(src), state.words), i: 0, selected: null, score: 0 };
  renderQuiz();
}

function renderQuiz() {
  const z = quiz;
  const top = header(`${LABEL[z.src]} 퀴즈`);
  if (!z.questions.length) {
    $app.innerHTML = top + empty('퀴즈를 낼 단어가 없어요.');
    return;
  }
  const total = z.questions.length;
  if (z.i >= total) {
    const ratio = z.score / total;
    const [emoji, cheer] =
      z.score === total ? ['🏆', '모두 맞았어요! 최고예요!'] :
      ratio >= 0.8 ? ['🌟', '아주 잘했어요!'] :
      ratio >= 0.5 ? ['👍', '잘했어요! 조금만 더 연습해요.'] :
      ['💪', '괜찮아요! 다시 한 번 연습해요.'];
    $app.innerHTML = top + `<main><div class="result">
      <div class="emoji">${emoji}</div>
      <h2>${total}문제 중 ${z.score}개 맞았어요!</h2>
      <p>${cheer}</p>
      <button class="btn" data-act="retry">다시 하기</button>
      <button class="btn outline" data-act="nav" data-href="#/">처음으로</button>
    </div></main>`;
    return;
  }

  const q = z.questions[z.i];
  const answered = z.selected != null;
  const choices = q.choices.map((c, i) => {
    const cls = !answered ? '' : i === q.answer ? 'correct' : i === z.selected ? 'wrong' : '';
    return `<button class="choice ${cls}" data-act="choice" data-i="${i}">${esc(c)}</button>`;
  }).join('');
  const right = z.selected === q.answer;

  $app.innerHTML = top + `<main>
    <div class="progress-text">${z.i + 1} / ${total}</div>
    <div class="progress"><div style="width:${((z.i + 1) / total) * 100}%"></div></div>
    <div class="question">
      <div class="ask">${q.askEnglish ? '이 단어의 뜻은?' : '이 뜻의 영어 단어는?'}</div>
      <div class="prompt"><span>${esc(q.askEnglish ? q.word.english : q.word.korean)}</span>
        ${q.askEnglish ? speakBtn(q.word.english) : ''}</div>
    </div>
    ${choices}
    ${answered ? `
      <div class="feedback ${right ? 'ok' : 'no'}">${right ? '정답이에요! 🎉' : `아쉬워요! 정답은 '${esc(q.choices[q.answer])}' 이에요.`}</div>
      <button class="btn block" data-act="qnext">${z.i + 1 < total ? '다음 문제 ▶' : '결과 보기'}</button>` : ''}
  </main>`;
}

function chooseAnswer(i) {
  const z = quiz;
  if (z.selected != null) return;
  const q = z.questions[z.i];
  z.selected = i;
  if (i === q.answer) z.score++;
  if (!q.askEnglish) speak(q.word.english);
  renderQuiz();
  document.querySelector('[data-act="qnext"]')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function nextQuestion() {
  quiz.i++;
  quiz.selected = null;
  renderQuiz();
  window.scrollTo(0, 0);
  const q = quiz.questions[quiz.i];
  if (q?.askEnglish) speak(q.word.english);
}

// ───────── 철자 쓰기 ─────────
let spell = null;

// 대소문자, 앞뒤·여러 칸 띄어쓰기, 휴대폰 키보드의 둥근 따옴표 차이는 틀린 걸로 치지 않는다
const normSpell = s => s.trim().toLowerCase().replace(/[‘’]/g, "'").replace(/\s+/g, ' ');

const spellHint = () => store.get('spellHint', 'none'); // 'none' 전부 쓰기 | 'first' 첫 글자 알려주기

function startSpell(src) {
  spell = { src, words: shuffle(wordsFor(src)).slice(0, 10), i: 0, typed: '', result: null, score: 0 };
  renderSpell();
}

// 글자 수만큼 칸을 보여 준다. 띄어쓰기·하이픈은 그대로 두고, 힌트를 고르면 첫 글자를 보여 준다
function spellPattern(word) {
  let first = true;
  return [...word].map(ch => {
    if (ch === ' ') return '<i class="gap"></i>';
    if (!/[a-z]/i.test(ch)) return `<span>${esc(ch)}</span>`;
    const show = first && spellHint() === 'first';
    first = false;
    return show ? `<span class="on">${esc(ch)}</span>` : '<span>_</span>';
  }).join('');
}

function renderSpell() {
  const z = spell;
  const top = header(`${LABEL[z.src]} 철자 쓰기`);
  if (!z.words.length) {
    $app.innerHTML = top + empty('철자를 쓸 단어가 없어요.');
    return;
  }
  const total = z.words.length;
  if (z.i >= total) {
    const ratio = z.score / total;
    const [emoji, cheer] =
      z.score === total ? ['🏆', '철자를 모두 맞혔어요! 최고예요!'] :
      ratio >= 0.8 ? ['🌟', '아주 잘했어요!'] :
      ratio >= 0.5 ? ['👍', '잘했어요! 조금만 더 연습해요.'] :
      ['💪', '괜찮아요! 다시 한 번 연습해요.'];
    $app.innerHTML = top + `<main><div class="result">
      <div class="emoji">${emoji}</div>
      <h2>${total}문제 중 ${z.score}개 맞았어요!</h2>
      <p>${cheer}</p>
      <button class="btn" data-act="spellRetry">다시 하기</button>
      <button class="btn outline" data-act="nav" data-href="#/">처음으로</button>
    </div></main>`;
    return;
  }

  const w = z.words[z.i];
  const answered = z.result != null;
  const hint = spellHint();
  const opt = (v, label) => `<button class="opt ${hint === v ? 'on' : ''}" data-act="spellHint" data-v="${v}">${label}</button>`;
  $app.innerHTML = top + `<main>
    <div class="progress-text">${z.i + 1} / ${total}</div>
    <div class="progress"><div style="width:${((z.i + 1) / total) * 100}%"></div></div>
    <div class="opts"><span>힌트</span>${opt('none', '전부 쓰기')}${opt('first', '첫 글자 알려주기')}</div>
    <div class="question">
      <div class="ask">이 뜻의 영어 단어를 써 보세요</div>
      <div class="prompt"><span>${esc(w.korean)}</span></div>
      <div class="pattern">${spellPattern(w.english)}</div>
      <button class="btn small outline" data-act="speak" data-text="${esc(w.english)}">🔊 발음 듣기</button>
    </div>
    <form class="spell-form" data-form="spell">
      <input id="spell-in" type="text" value="${esc(z.typed)}" placeholder="영어로 쓰기"
        autocomplete="off" autocapitalize="off" autocorrect="off" spellcheck="false" enterkeyhint="done" ${answered ? 'disabled' : ''}>
      ${answered ? '' : '<button class="btn" type="submit">확인</button>'}
    </form>
    ${answered ? `
      <div class="feedback ${z.result ? 'ok' : 'no'}">${z.result ? '정답이에요! 🎉' : `아쉬워요! 정답은 <b class="answer">${esc(w.english)}</b> 이에요.`}</div>
      <button class="btn block" data-act="spellNext">${z.i + 1 < total ? '다음 문제 ▶' : '결과 보기'}</button>` : ''}
  </main>`;

  if (!answered) {
    const input = document.getElementById('spell-in');
    // 첫 글자 힌트면 입력 칸에도 첫 글자를 미리 넣어 준다
    if (hint === 'first' && !input.value) input.value = w.english.match(/[a-z]/i)?.[0] || '';
    input.addEventListener('input', () => { spell.typed = input.value; });
    input.focus();
    input.setSelectionRange(input.value.length, input.value.length);
  }
}

function checkSpell() {
  const z = spell;
  if (z.result != null) return;
  const input = document.getElementById('spell-in');
  z.typed = input.value;
  if (!z.typed.trim()) return;
  const w = z.words[z.i];
  z.result = normSpell(z.typed) === normSpell(w.english);
  if (z.result) z.score++;
  speak(w.english);
  renderSpell();
  document.querySelector('[data-act="spellNext"]')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

function nextSpell() {
  spell.i++;
  spell.typed = '';
  spell.result = null;
  renderSpell();
  window.scrollTo(0, 0);
}

// ───────── 단어 불러오기 ─────────
let settingsMsg = null; // { text, ok }
let loading = false;

function renderSettings() {
  const draft = document.getElementById('sheet')?.value ?? state.sheetUrl;
  const same = draft.trim() && draft.trim() === state.sheetUrl;
  const pick = bookPick();
  const bookOpt = b => `<button class="opt ${pick[seriesOf(b).name] === b ? 'on' : ''}" data-act="pickBook" data-v="${b}">${b.replace(/^[a-z]+/i, '')}권</button>`;
  $app.innerHTML = header('설정') + `<main>
    ${hasBooks() ? `<div class="label">교재 선택</div>
    ${SERIES.map(x => `<div class="opts book-opts"><span>${x.name}</span>${x.books.map(bookOpt).join('')}</div>`).join('')}
    <div class="info">홈 화면의 Bricks · Writing 탭을 누르면 여기서 고른 책이 나와요.</div>
    <hr>` : ''}
    <div class="label">구글 시트에서 단어 가져오기 (선택)</div>
    <div class="info">시트를 연결하지 않으면 웹사이트에 들어 있는 단어를 써요.</div>
    <div class="box">
      <ol>
        <li>1행에 제목을 적어요: <b>Word | Meaning | Unit</b><br>(영어 | 뜻 | 단원 | 예문 도 돼요. No. 열은 있어도 괜찮아요)</li>
        <li>2행부터 단어를 적어요. 단원·예문은 비워도 돼요.</li>
        <li>[공유] → 일반 액세스를 <b>'링크가 있는 모든 사용자'</b>로 바꿔요.</li>
        <li>링크를 복사해서 아래에 붙여 넣어요.</li>
      </ol>
      <div class="note">※ 탭이 여러 개면, 원하는 탭을 연 상태에서 주소창의 링크를 복사하세요.<br>※ 연결해 두면 앱을 열 때마다 시트의 새 단어를 자동으로 받아 와요.</div>
    </div>
    <label class="field">구글 시트 링크
      <textarea id="sheet" placeholder="https://docs.google.com/spreadsheets/d/...">${esc(draft)}</textarea>
    </label>
    <button class="btn block" data-act="load" ${loading ? 'disabled' : ''}>${loading ? '불러오는 중…' : same ? '다시 불러오기' : '불러오기'}</button>
    ${settingsMsg ? `<div class="msg ${settingsMsg.ok ? 'ok' : 'err'}">${esc(settingsMsg.text)}</div>` : ''}
    <div class="info">지금 단어 ${state.words.length}개 · 단원 ${units().length}개</div>
    <hr>
    <button class="btn outline block" data-act="reset">기본 단어로 되돌리기</button>
    <div class="info" style="text-align:center">버전 ${esc(APP_VERSION)}</div>
  </main>`;
}

async function loadFromSettings() {
  const url = document.getElementById('sheet').value;
  if (!url.trim()) return;
  loading = true;
  settingsMsg = null;
  renderSettings();
  try {
    const n = await importSheet(url);
    settingsMsg = { text: `단어 ${n}개를 불러왔어요! 🎉`, ok: true };
  } catch (e) {
    settingsMsg = { text: e.message, ok: false };
  }
  loading = false;
  if (state.screen === 'settings') renderSettings();
}

async function resetWords() {
  if (!confirm('기본 단어로 되돌릴까요?\n시트 연결이 풀리고, 별표 기록은 그대로 남아요.')) return;
  state.sheetUrl = '';
  store.set('words', null);
  store.set('sheetUrl', '');
  const box = document.getElementById('sheet');
  if (box) box.value = '';
  try {
    await loadBuiltin();
    settingsMsg = { text: '기본 단어로 되돌렸어요.', ok: true };
  } catch (e) {
    settingsMsg = { text: e.message, ok: false };
  }
  refreshView();
}

// ───────── Shadowing / 따라 말하기 ─────────
// 같은 영상(shadowing.json)을 두 가지 방식으로 쓴다.
//  - Shadowing ('shadow'): 문장마다 녹음. 문장 글자는 비밀번호로 암호화해 둔 것을 연다.
//  - 따라 말하기 ('repeat'): 원하는 만큼 듣고 자유롭게 녹음. 녹음마다 '방금 들은 영상 구간'을 붙인다.
let shadowVideos = null;
let sh = null; // 지금 열려 있는 화면의 상태
let ytApi = null;

const SHADOW_MODES = {
  shadow: { title: 'Shadowing', intro: '영상을 한 문장씩 듣고 바로 따라 말해 보세요.', file: 'Shadowing' },
  repeat: { title: '따라 말하기', intro: '영상을 듣고 멈춘 다음, 따라 말하며 녹음해 보세요.', file: '따라 말하기' },
};

const fmtTime = sec => `${Math.floor(sec / 60)}:${String(Math.floor(sec % 60)).padStart(2, '0')}`;

// 숙제 구간 [시작, 끝): 앞쪽 titles 개(제목·소개)와 뒤쪽 outro 개(종료)는 숙제에서 뺀다
const homework = v => [v.titles || 0, v.segments.length - (v.outro || 0)];

async function loadShadowVideos() {
  if (!shadowVideos) {
    // GitHub Pages 가 최대 10분 캐시하므로 주소를 바꿔서 항상 새 파일을 받는다
    const res = await fetch(`shadowing.json?t=${Date.now()}`, { cache: 'no-store' });
    if (!res.ok) throw new Error(`영상 목록을 불러오지 못했어요. (오류 ${res.status})`);
    shadowVideos = await res.json();
  }
  return shadowVideos;
}

function loadYouTubeApi() {
  if (!ytApi) {
    ytApi = new Promise(resolve => {
      window.onYouTubeIframeAPIReady = () => resolve(window.YT);
      const s = document.createElement('script');
      s.src = 'https://www.youtube.com/iframe_api';
      document.head.appendChild(s);
    });
  }
  return ytApi;
}

async function renderShadowList(mode) {
  const { title, intro } = SHADOW_MODES[mode];
  $app.innerHTML = header(title) + empty('불러오는 중…');
  let videos;
  try {
    videos = await loadShadowVideos();
  } catch (e) {
    $app.innerHTML = header(title) + empty(e.message);
    return;
  }
  if (location.hash !== `#/${mode}`) return; // 그 사이에 다른 화면으로 나갔다
  $app.innerHTML = header(title) + `<main>
    <div class="info">${intro}</div>
    ${videos.map(v => `
      <button class="video-card" data-act="nav" data-href="#/${mode}/${esc(v.id)}">
        <img src="https://i.ytimg.com/vi/${esc(v.id)}/mqdefault.jpg" alt="" loading="lazy">
        <span><b>${esc(v.title)}</b><small>${esc(v.level || '')} · ${homework(v)[1] - homework(v)[0]}문장</small></span>
      </button>`).join('')}
  </main>`;
}

async function startShadow(id, mode) {
  const { title } = SHADOW_MODES[mode];
  let video;
  try {
    video = (await loadShadowVideos()).find(v => v.id === id);
  } catch (e) {
    $app.innerHTML = header(title) + empty(e.message);
    return;
  }
  if (!video) {
    $app.innerHTML = header(title) + empty('영상을 찾지 못했어요.');
    return;
  }
  sh = {
    mode, video, i: video.titles || 0, player: null, playing: false, left: 0, timer: null, wait: null,
    opts: { rate: 1, repeat: 1, auto: true, ...store.get('shadowOpts', {}) },
    once: false, // 문장(번호)을 눌러 그 문장만 한 번 듣는 중
    // 녹음 공통
    recorder: null, recStarting: false, recSince: 0, tick: null,
    audio: null, audioDone: null, allPlaying: null, exporting: false,
    // Shadowing: 문장 번호 → 내 녹음
    recIndex: null, recs: new Map(), texts: [], lockMsg: '',
    // 따라 말하기: 자유 녹음 { key, blob, start, end, len, created }
    clips: [], heardFrom: null, lastRange: null, recRange: null, playingClip: null,
  };
  $app.innerHTML = header(video.title) + `<main class="shadow">
    <div class="video-box"><div id="yt"></div>${mode === 'repeat'
      // 영상을 직접 누르면 YouTube 메뉴가 떠서, 투명한 막을 씌우고 누르면 재생/멈춤만 한다
      ? '<button class="video-shield" data-act="rpPlay" aria-label="재생 또는 멈춤"></button>' : ''}</div>
    <div id="sh-panel"></div>
  </main>`;
  renderShadowPanel();
  loadRecordings(video);
  // 이 기기에서 전에 맞힌 비밀번호가 있으면 문장 글자를 바로 연다
  if (mode === 'shadow' && video.enc && store.get('shadowPass', '')) unlockShadow(store.get('shadowPass', ''), { silent: true });

  const YT = await loadYouTubeApi();
  if (!sh || sh.video !== video) return; // 그 사이에 다른 화면으로 나갔다
  sh.player = new YT.Player('yt', {
    videoId: video.id,
    playerVars: mode === 'repeat'
      // 따라 말하기: 책 글자를 가리지 않게 YouTube 조작 바·자막·주석을 끈다 (재생은 아래 버튼으로)
      ? { playsinline: 1, rel: 0, controls: 0, disablekb: 1, fs: 0, iv_load_policy: 3, cc_load_policy: 0, hl: 'ko' }
      : { playsinline: 1, rel: 0, cc_load_policy: 1, cc_lang_pref: 'en', hl: 'ko' },
    events: {
      onReady: () => sh?.player?.setPlaybackRate(sh.opts.rate),
      // 영상 화면의 재생 버튼으로 들어도 '들은 구간'이 기록되도록 재생 시작을 지켜본다
      onStateChange: e => onPlayerState(e.data),
    },
  });
}

// ── 화면 ──
function renderShadowPanel() {
  const panel = document.getElementById('sh-panel');
  if (!sh || !panel) return;
  const { video, i, opts } = sh;
  const n = video.segments.length;
  const [s, e] = video.segments[i];
  const opt = (act, v, label, on) => `<button class="opt ${on ? 'on' : ''}" data-act="${act}" data-v="${v}">${label}</button>`;
  // 앞쪽 제목·소개와 뒤쪽 종료 구간은 숙제가 아니라서 번호를 매기지 않고 녹음도 받지 않는다
  const [T, end] = homework(video);
  const isTitle = k => k < T || k >= end;
  const tag = k => (k < T ? '제목' : '종료');
  const no = k => k - T + 1; // 화면에 보이는 문장 번호
  const total = end - T;
  const text = k => sh.texts[k] || '';

  const top = `
    <div class="progress-text">${isTitle(i) ? tag(i) : `문장 ${no(i)} / ${total}`} <small>${e - s < 0.1 ? "영상에 없는 문장" : `${fmtTime(s)} – ${fmtTime(e)}`}</small></div>
    <div class="progress"><div style="width:${isTitle(i) ? 0 : (no(i) / total) * 100}%"></div></div>
    ${sh.mode === 'shadow' && text(i) ? `<div class="sh-now">${esc(text(i))}</div>` : ''}
    <div class="sh-controls">
      <button class="round" data-act="shPrev" ${i === 0 ? 'disabled' : ''} aria-label="이전 문장">⏮</button>
      <button class="round" data-act="shReplay" aria-label="다시 듣기">🔁</button>
      <button class="round big" data-act="shPlay" aria-label="${sh.playing ? '멈추기' : '듣기'}">${sh.playing ? '⏸' : '▶'}</button>
      <button class="round" data-act="shNext" ${i === n - 1 ? 'disabled' : ''} aria-label="다음 문장">⏭</button>
    </div>`;
  const options = `
    <div class="opts">
      <span>속도</span>${[0.5, 0.75, 1].map(v => opt('shRate', v, v + 'x', opts.rate === v)).join('')}
    </div>
    <div class="opts">
      <span>반복</span>${[1, 2, 3].map(v => opt('shRepeat', v, v + '번', opts.repeat === v)).join('')}
      <button class="opt ${opts.auto ? 'on' : ''}" data-act="shAuto">자동 넘김</button>
    </div>`;
  const ctx = { i, T, isTitle, tag, no, total, text };
  if (sh.mode === 'shadow') {
    panel.innerHTML = top + shadowRecRow(ctx) + options + shadowBottom(ctx);
    return;
  }
  // 따라 말하기: 문장 단위 없이 영상을 아이가 직접 틀고 멈춘다
  const now = sh.player?.getCurrentTime?.() ?? 0;
  panel.innerHTML = `
    <div class="sh-controls">
      <button class="round big" data-act="rpPlay" aria-label="${sh.playing ? '멈추기' : '듣기'}" ${sh.recorder ? 'disabled' : ''}>${sh.playing ? '⏸' : '▶'}</button>
    </div>
    <div class="progress-text"><small data-now>${fmtTime(now)}</small></div>
    <div class="opts">
      <span>속도</span>${[0.5, 0.75, 1].map(v => opt('shRate', v, v + 'x', opts.rate === v)).join('')}
    </div>` + repeatBottom();
}

// Shadowing: 지금 문장 녹음 버튼
function shadowRecRow({ i, isTitle, tag, no }) {
  const recording = !!sh.recorder;
  return `
    <div class="rec-row">
      <button class="btn ${recording && sh.recIndex === i ? 'rec-on' : ''}" data-act="shRec" data-i="${i}" ${isTitle(i) && !recording ? 'disabled' : ''}>${
        sh.recStarting && sh.recIndex === i ? '⏳ 준비 중…' : recording && sh.recIndex === i ? '⏹ 녹음 끝내기' : isTitle(i) ? `🎤 ${tag(i)} 부분은 녹음 안 해요` : `🎤 ${no(i)}번 녹음`}</button>
      <button class="btn outline" data-act="shMine" data-i="${i}" ${sh.recs.has(i) && !isTitle(i) && !recording ? '' : 'disabled'}>🔊 내 목소리</button>
    </div>`;
}

// Shadowing: 문장 목록(글자 + 문장마다 녹음)
function shadowBottom({ i, isTitle, tag, no, total, text }) {
  const video = sh.video;
  const recording = !!sh.recorder;
  const done = myTakes().length;
  const locked = video.enc && !sh.texts.length;
  const typed = document.getElementById('sh-pass')?.value || ''; // 재생 중 다시 그려도 입력 중인 비밀번호를 지키기
  return `
    <div class="label">${total} 문장</div>
    ${locked ? `<form class="lock" data-form="unlock">
      <b>🔒 비밀번호를 넣으면 문장 글자가 보여요</b>
      <div class="row">
        <input id="sh-pass" type="password" inputmode="numeric" autocomplete="off" placeholder="비밀번호" value="${esc(typed)}">
        <button class="btn small" type="submit">확인</button>
      </div>
      ${sh.lockMsg ? `<div class="msg err">${esc(sh.lockMsg)}</div>` : ''}
    </form>` : ''}
    <div class="rec-sum">
      <div><b>🎤 내 녹음 ${done} / ${total}</b>
        <span>${done === total ? '모두 녹음했어요! 🎉' : '숙제에 있는 문장만 녹음해도 돼요'}</span></div>
      <button class="btn small block outline-white" data-act="shPlayAll" ${done && !recording ? '' : 'disabled'}>
        ${sh.allPlaying ? '⏹ 그만 듣기' : `▶ 전체 듣기 (${done}문장)`}</button>
      <button class="btn small block" data-act="shExport" ${done && !sh.exporting && !recording ? '' : 'disabled'}>
        ${sh.exporting ? '파일 만드는 중…' : `⬇️ 녹음 내려받기 (${done}문장)`}</button>
      ${sh.recs.size ? '<button class="link" data-act="shRecClear">녹음 모두 지우기</button>' : ''}
    </div>
    <div class="info">문장을 누르면 그 문장을 한 번 들려줘요. 🎤를 누르면 녹음, 한 번 더 누르면 끝나요.</div>
    <div class="sent-list">${video.segments.map(([a], k) => {
      const looping = sh.once && sh.playing && k === i;
      const recNow = recording && sh.recIndex === k;
      const starting = sh.recStarting && sh.recIndex === k;
      const line = `<button class="sent-main" data-act="shOnce" data-i="${k}">
          <span class="num">${looping ? '🔊' : isTitle(k) ? tag(k) : no(k)}</span>
          <span class="txt">${text(k) ? esc(text(k)) : `<small>${fmtTime(a)}</small>`}</span>
        </button>`;
      if (isTitle(k)) return `<div class="sent title ${k === i ? 'on' : ''}">${line}</div>`;
      return `<div class="sent ${k === i ? 'on' : ''}">${line}
        ${sh.recs.has(k) && !recNow && !starting ? `<button class="mini play" data-act="shMine" data-i="${k}" aria-label="내 녹음 듣기">▶</button>` : ''}
        <button class="mini mic ${recNow || starting ? 'rec-on' : sh.recs.has(k) ? 'done' : ''}" data-act="shRec" data-i="${k}"
          aria-label="${recNow ? '녹음 끝내기' : '녹음하기'}">${starting ? '⏳' : recNow ? '⏹' : '🎤'}</button>
      </div>`;
    }).join('')}</div>`;
}

// 따라 말하기: 자유 녹음 + 녹음 목록
function repeatBottom() {
  const recording = !!sh.recorder;
  const busy = recording || sh.recStarting;
  const clips = sortedClips();
  const range = sh.recRange || pendingRange();
  return `
    <div class="rec-box">
      <div class="heard">🎧 ${recording ? '녹음 중인 구간' : '들은 구간'}: <b data-heard>${rangeText(range)}</b></div>
      <button class="btn rec-big ${recording ? 'rec-on' : ''}" data-act="rpRec" data-rec-timer ${sh.recStarting ? 'disabled' : ''}>
        ${sh.recStarting ? '⏳ 준비 중…' : recording ? `■ 녹음 끝내기 ${fmtTime((Date.now() - sh.recSince) / 1000)}` : '● 녹음 시작'}</button>
      <div class="info">듣고 싶은 만큼 듣고 멈춘 다음, 녹음을 눌러 따라 말해요.</div>
    </div>
    <div class="rec-sum">
      <div><b>🎤 내 녹음 ${clips.length}개</b><span>영상 순서대로 이어져요</span></div>
      <button class="btn small block outline-white" data-act="shPlayAll" ${clips.length && !busy ? '' : 'disabled'}>
        ${sh.allPlaying ? '⏹ 그만 듣기' : '▶ 전체 듣기'}</button>
      <button class="btn small block" data-act="shExport" ${clips.length && !sh.exporting && !busy ? '' : 'disabled'}>
        ${sh.exporting ? '파일 만드는 중…' : '⬇️ 합쳐서 내려받기'}</button>
      ${clips.length ? '<button class="link" data-act="shRecClear">녹음 모두 지우기</button>' : ''}
    </div>
    ${clips.length ? `<div class="clip-list">${clips.map((c, k) => `
      <div class="clip ${sh.playingClip === c.key ? 'on' : ''}">
        <span class="num">${k + 1}</span>
        <span class="txt"><b>${rangeText([c.start, c.end])}</b><small>녹음 ${Math.max(1, Math.round(c.len))}초</small></span>
        <button class="mini play" data-act="clipPlay" data-key="${esc(c.key)}" aria-label="내 녹음 듣기">▶</button>
        <button class="mini" data-act="clipScene" data-key="${esc(c.key)}" aria-label="그 장면 다시 듣기">🎬</button>
        <button class="mini" data-act="clipDel" data-key="${esc(c.key)}" aria-label="지우기">🗑</button>
      </div>`).join('')}</div>` : ''}`;
}

// 자동으로 넘어간 문장이 목록에서 보이도록 스크롤한다
function scrollToSentence() {
  document.querySelector('.sent.on')?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

// ── Shadowing 문장 글자: 책 본문이라 비밀번호로 암호화해서 shadowing.json 에 넣어 두었다 (tools/encrypt-shadow.mjs) ──
const b64bytes = s => Uint8Array.from(atob(s), c => c.charCodeAt(0));

async function decryptTexts(enc, pass) {
  const base = await crypto.subtle.importKey('raw', new TextEncoder().encode(pass), 'PBKDF2', false, ['deriveKey']);
  const key = await crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: b64bytes(enc.salt), iterations: 200000, hash: 'SHA-256' },
    base, { name: 'AES-GCM', length: 256 }, false, ['decrypt'],
  );
  const plain = await crypto.subtle.decrypt({ name: 'AES-GCM', iv: b64bytes(enc.iv) }, key, b64bytes(enc.data));
  return JSON.parse(new TextDecoder().decode(plain));
}

async function unlockShadow(pass, { silent = false } = {}) {
  const video = sh.video;
  try {
    const texts = await decryptTexts(video.enc, pass.trim());
    if (sh?.video !== video) return;
    sh.texts = texts;
    sh.lockMsg = '';
    store.set('shadowPass', pass.trim()); // 다음부터는 묻지 않는다
  } catch {
    if (sh?.video !== video) return;
    if (silent) store.set('shadowPass', ''); // 비밀번호가 바뀌었으면 다시 묻는다
    else sh.lockMsg = '비밀번호가 맞지 않아요.';
  }
  renderShadowPanel();
}

// ── 따라 말하기: 들은 구간 ──
function noteListening() {
  if (sh?.player?.getCurrentTime && sh.heardFrom == null) sh.heardFrom = sh.player.getCurrentTime();
}

const rangeText = ([a, b]) => `${fmtTime(a)}~${fmtTime(b)}`;

// 지금 녹음하면 붙을 '들은 구간': 지난 녹음 뒤 처음 들은 곳부터 지금 멈춘 곳까지
function pendingRange() {
  const now = sh.player?.getCurrentTime?.() ?? 0;
  if (sh.heardFrom != null && sh.heardFrom < now - 0.3) return [sh.heardFrom, now];
  return sh.lastRange || [now, now]; // 다시 듣지 않고 또 녹음하면 앞 녹음과 같은 구간
}

// 따라 말하기: 영상 화면이나 ▶ 버튼으로 틀고 멈출 때마다 상태를 맞춘다
function onPlayerState(state) {
  if (!sh) return;
  if (state === 1) noteListening();
  if (sh.mode !== 'repeat' || sh.scene) return; // 🎬 장면 다시 듣기 중에는 그쪽이 관리한다
  const playing = state === 1;
  if (playing === sh.playing) return;
  sh.playing = playing;
  clearInterval(sh.heardTick);
  // 듣는 동안 '들은 구간'과 현재 시간을 계속 보여 준다
  if (playing) {
    sh.heardTick = setInterval(() => {
      const heard = document.querySelector('[data-heard]');
      const now = document.querySelector('[data-now]');
      if (heard && !sh.recorder) heard.textContent = rangeText(pendingRange());
      if (now) now.textContent = fmtTime(sh.player.getCurrentTime());
    }, 500);
  }
  renderShadowPanel();
}

function toggleFreePlay() {
  const p = sh.player;
  if (!p?.playVideo || sh.recorder) return;
  stopAllMine();
  stopMine();
  clearShadowTimers();
  // 화면의 표시 대신 영상의 실제 상태(1 재생, 3 불러오는 중)를 보고 정한다
  const state = p.getPlayerState?.();
  if (state === 1 || state === 3) {
    p.pauseVideo();
  } else {
    p.setPlaybackRate(sh.opts.rate);
    p.playVideo();
  }
}

const sortedClips = () => [...sh.clips].sort((a, b) => a.start - b.start || a.created - b.created);

// ── 영상 재생 ──
// 문장을 누르면 그 문장을 한 번 들려준다. 듣는 중에 다시 누르면 멈춘다
function playOnce(k) {
  if (sh.once && sh.playing && sh.i === k) {
    pauseShadow();
    return;
  }
  playSentence(k, { once: true });
}

function clearShadowTimers() {
  clearInterval(sh.timer);
  clearTimeout(sh.wait);
  sh.timer = null;
  sh.scene = false;
}

// i 번째 문장을 처음부터 (반복 횟수만큼) 들려준다. once 면 반복·자동 넘김 없이 한 번만
function playSentence(i, { once = false } = {}) {
  if (!sh || sh.recorder) return;
  const n = sh.video.segments.length;
  sh.i = Math.max(0, Math.min(n - 1, i));
  sh.left = once ? 1 : sh.opts.repeat;
  sh.once = once;
  stopAllMine();
  stopMine();
  playSegment();
}

function playSegment() {
  clearShadowTimers();
  const p = sh.player;
  if (!p?.seekTo) { renderShadowPanel(); return; } // 영상이 아직 준비되지 않았다
  const [s, e] = sh.video.segments[sh.i];
  // 영상에 없는 문장(책에만 있는 문장)은 영상을 틀지 않고, 글을 보고 말할 시간만 준다
  if (e - s < 0.1) {
    p.pauseVideo();
    sh.playing = true;
    renderShadowPanel();
    const say = Math.max(3000, (sh.texts[sh.i] || '').length * 90);
    sh.wait = setTimeout(() => {
      sh.left--;
      if (sh.left > 0) playSegment();
      else if (!sh.once && sh.opts.auto && sh.i < sh.video.segments.length - 1) { playSentence(sh.i + 1); scrollToSentence(); }
      else { sh.playing = false; renderShadowPanel(); }
    }, say);
    return;
  }
  p.setPlaybackRate(sh.opts.rate);
  p.seekTo(s, true);
  p.playVideo();
  sh.playing = true;
  renderShadowPanel();
  sh.timer = setInterval(() => {
    if (p.getCurrentTime() < e - 0.05) return;
    p.pauseVideo();
    clearInterval(sh.timer);
    sh.left--;
    // 문장을 들은 만큼 따라 말할 시간을 준다
    const gap = Math.max(1500, ((e - s) / sh.opts.rate) * 1000 + 500);
    if (sh.left > 0) {
      sh.wait = setTimeout(playSegment, gap);
    } else if (!sh.once && sh.opts.auto && sh.i < sh.video.segments.length - 1) {
      sh.wait = setTimeout(() => { playSentence(sh.i + 1); scrollToSentence(); }, gap);
    } else {
      sh.playing = false;
      renderShadowPanel();
    }
  }, 50);
}

// 녹음에 붙은 영상 구간을 한 번 다시 들려준다
function playRange(a, b) {
  if (!sh || sh.recorder) return;
  stopAllMine();
  stopMine();
  clearShadowTimers();
  const p = sh.player;
  if (!p?.seekTo) return;
  p.setPlaybackRate(sh.opts.rate);
  p.seekTo(a, true);
  p.playVideo();
  sh.playing = true;
  sh.once = false;
  sh.scene = true; // 따라 말하기의 재생 상태 맞추기(onPlayerState)가 끼어들지 않게
  renderShadowPanel();
  sh.timer = setInterval(() => {
    if (p.getCurrentTime() < b - 0.05) return;
    clearShadowTimers();
    p.pauseVideo();
    sh.playing = false;
    renderShadowPanel();
  }, 50);
}

function pauseShadow() {
  clearShadowTimers();
  sh.player?.pauseVideo?.();
  sh.playing = false;
  renderShadowPanel();
}

function setShadowOption(key, value) {
  sh.opts[key] = value;
  store.set('shadowOpts', sh.opts);
  if (key === 'rate') sh.player?.setPlaybackRate?.(value);
  renderShadowPanel();
}

// ── 내 녹음 저장소: 휴대폰(IndexedDB)에 저장해서 화면을 닫았다 열어도 남는다 ──
// Shadowing 은 '<영상>:<문장번호>', 따라 말하기는 '<영상>:clip:<만든 시각>' 으로 따로 저장한다.
const recStore = (() => {
  let dbp = null;
  const open = () => dbp || (dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open('wordbook', 1);
    req.onupgradeneeded = () => req.result.createObjectStore('recordings');
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  }));
  const run = async (mode, fn) => {
    const db = await open();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('recordings', mode);
      const req = fn(tx.objectStore('recordings'));
      tx.oncomplete = () => resolve(req?.result);
      tx.onerror = () => reject(tx.error);
    });
  };
  return {
    get: key => run('readonly', s => s.get(key)),
    put: (key, value) => run('readwrite', s => s.put(value, key)),
    del: key => run('readwrite', s => s.delete(key)),
    keys: () => run('readonly', s => s.getAllKeys()),
  };
})();

const recKey = (id, k) => `${id}:${k}`;
const isSentenceKey = (id, key) => new RegExp(`^${id.replace(/[-\\^$.*+?()[\]{}|]/g, '\\$&')}:\\d+$`).test(key);
const isClipKey = (id, key) => String(key).startsWith(`${id}:clip:`);

// Shadowing 숙제용 녹음 문장 번호들 (제목·종료 구간은 빼고, 번호 순서대로)
function myTakes() {
  const [T, end] = homework(sh.video);
  return [...sh.recs.keys()].filter(k => k >= T && k < end).sort((a, b) => a - b);
}

async function loadRecordings(video) {
  try {
    for (const key of await recStore.keys()) {
      const sentence = isSentenceKey(video.id, key);
      if (!sentence && !isClipKey(video.id, key)) continue;
      const value = await recStore.get(key);
      if (sh?.video !== video) return;
      if (sentence && value) sh.recs.set(Number(String(key).split(':').pop()), value);
      else if (value?.blob) sh.clips.push({ ...value, key });
    }
    renderShadowPanel();
  } catch {} // 사생활 보호 모드 등에서는 저장 없이 이 화면에서만 쓴다
}

// ── 녹음 공통: 마이크를 켜고 녹음을 시작한다. 끝나면 onStop(blob, 길이초, video) ──
async function beginRecording(onStop) {
  stopAllMine();
  stopMine();
  clearShadowTimers();
  sh.player?.pauseVideo?.();
  sh.playing = false;
  sh.recStarting = true;
  renderShadowPanel(); // '준비 중'이 바로 보이게
  const video = sh.video;
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch {
    if (sh?.video === video) sh.recStarting = false;
    alert('마이크를 쓸 수 없어요. 크롬에서 열고 마이크 사용을 허용해 주세요.');
    return false;
  }
  if (sh?.video !== video) { stream.getTracks().forEach(t => t.stop()); return false; }
  sh.recStarting = false;
  const chunks = [];
  const rec = new MediaRecorder(stream);
  const started = Date.now();
  rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
  rec.onstop = () => {
    stream.getTracks().forEach(t => t.stop());
    const blob = new Blob(chunks, { type: rec.mimeType });
    const here = sh?.video === video;
    if (here) {
      clearInterval(sh.tick);
      if (sh.recorder === rec) sh.recorder = null;
    }
    if (!blob.size && here) alert('녹음이 안 됐어요. 조금 더 길게 말하고 다시 눌러 주세요.');
    onStop(blob, (Date.now() - started) / 1000, video);
    if (sh?.video === video) renderShadowPanel();
  };
  sh.recorder = rec;
  sh.recSince = started;
  rec.start(250); // 0.25초마다 조각을 받아서 짧게 녹음해도 소리가 남게 한다
  renderShadowPanel();
  // 녹음 시간 표시만 바꾼다 (화면 전체를 다시 그리지 않음)
  sh.tick = setInterval(() => {
    const b = document.querySelector('[data-rec-timer]');
    if (b && sh?.recorder) b.textContent = `■ 녹음 끝내기 ${fmtTime((Date.now() - started) / 1000)}`;
  }, 500);
  // 깜빡하고 안 끄면 3분 뒤 저절로 멈춘다
  setTimeout(() => { if (rec.state === 'recording') rec.stop(); }, 180000);
  return true;
}

// Shadowing: 그 문장에 녹음 (한 번 누르면 시작, 한 번 더 누르면 끝)
async function toggleSentenceRecord(k) {
  if (sh.recStarting) return; // 마이크를 켜는 중에 또 누르면 녹음이 두 개 생기므로 무시한다
  if (sh.recorder) { sh.recorder.stop(); return; }
  const [T, end] = homework(sh.video);
  if (k < T || k >= end) return; // 제목·종료 구간은 녹음하지 않는다
  sh.recIndex = k;
  sh.i = k;
  const ok = await beginRecording((blob, len, video) => {
    if (sh?.video === video) sh.recIndex = null;
    if (!blob.size) return;
    recStore.put(recKey(video.id, k), blob).catch(() => {});
    if (sh?.video === video) sh.recs.set(k, blob);
  });
  if (!ok && sh) { sh.recIndex = null; renderShadowPanel(); }
}

// 따라 말하기: 자유 녹음 (한 번 누르면 시작, 한 번 더 누르면 끝)
async function toggleFreeRecord() {
  if (sh.recStarting) return;
  if (sh.recorder) { sh.recorder.stop(); return; }
  const range = pendingRange();
  sh.recRange = range;
  const ok = await beginRecording((blob, len, video) => {
    if (sh?.video === video) sh.recRange = null;
    if (!blob.size) return;
    const created = Date.now();
    const clip = { blob, start: range[0], end: range[1], len, created };
    const key = `${video.id}:clip:${created}`;
    recStore.put(key, clip).catch(() => {});
    if (sh?.video !== video) return;
    sh.clips.push({ ...clip, key });
    sh.lastRange = range;
    sh.heardFrom = null; // 다음 녹음은 이제부터 듣는 구간으로 잡는다
  });
  if (!ok && sh) { sh.recRange = null; renderShadowPanel(); }
}

// ── 내 녹음 듣기 ──
function stopMine() {
  if (!sh?.audio) return;
  sh.audio.pause();
  URL.revokeObjectURL(sh.audio.src);
  sh.audio = null;
  sh.audioDone?.(); // 기다리던 '전체 듣기'를 다음으로 넘긴다
}

// 녹음 하나를 틀고, 끝나거나 멈추면 끝나는 Promise
function playTake(blob) {
  stopMine();
  const audio = new Audio(URL.createObjectURL(blob));
  sh.audio = audio;
  return new Promise(resolve => {
    sh.audioDone = resolve;
    audio.onended = audio.onerror = resolve;
    audio.play().catch(resolve);
  });
}

function playMine(k) {
  if (!sh?.recs.has(k) || sh.recorder) return;
  stopAllMine();
  pauseShadow();
  playTake(sh.recs.get(k));
}

const findClip = key => sh.clips.find(c => c.key === key);

async function playClip(key) {
  const clip = findClip(key);
  if (!clip || sh.recorder) return;
  stopAllMine();
  pauseShadow();
  sh.playingClip = key;
  renderShadowPanel();
  await playTake(clip.blob);
  if (sh?.playingClip === key && !sh.allPlaying) {
    sh.playingClip = null;
    renderShadowPanel();
  }
}

function showClipScene(key) {
  const clip = findClip(key);
  if (!clip) return;
  let [a, b] = [clip.start, clip.end];
  if (b - a < 0.5) b = a + 3; // 구간이 거의 없으면 그 자리부터 3초
  sh.heardFrom = null;
  playRange(a, b);
}

async function deleteClip(key) {
  const clip = findClip(key);
  if (!clip || !confirm(`${rangeText([clip.start, clip.end])} 녹음을 지울까요?`)) return;
  if (sh.playingClip === key) stopMine();
  await recStore.del(key).catch(() => {});
  sh.clips = sh.clips.filter(c => c.key !== key);
  renderShadowPanel();
}

// 지금 화면 방식의 녹음들을 순서대로: Shadowing 은 문장 번호 순, 따라 말하기는 영상 시간 순
function takesInOrder() {
  const T = sh.video.titles || 0;
  if (sh.mode === 'shadow') {
    return myTakes().map(k => ({ blob: sh.recs.get(k), label: `${k - T + 1}번 문장`, mark: () => { sh.i = k; }, sel: '.sent.on' }));
  }
  return sortedClips().map((c, n) => ({ blob: c.blob, label: `${n + 1}번째 녹음`, mark: () => { sh.playingClip = c.key; }, sel: '.clip.on' }));
}

async function playAllMine() {
  if (sh.allPlaying) {
    stopAllMine();
    return;
  }
  const order = takesInOrder();
  if (!order.length) return;
  pauseShadow();
  const run = sh.allPlaying = {};
  for (const take of order) {
    take.mark();
    renderShadowPanel();
    document.querySelector(take.sel)?.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
    await playTake(take.blob);
    if (sh?.allPlaying !== run) return; // 그만 듣기를 눌렀거나 화면을 나갔다
    await new Promise(r => setTimeout(r, 400));
    if (sh?.allPlaying !== run) return;
  }
  stopMine();
  sh.allPlaying = null;
  sh.playingClip = null;
  renderShadowPanel();
}

function stopAllMine() {
  if (!sh?.allPlaying) return;
  sh.allPlaying = null;
  sh.playingClip = null;
  stopMine();
  renderShadowPanel();
}

async function clearRecordings() {
  if (!confirm('이 영상의 내 녹음을 모두 지울까요?')) return;
  const video = sh.video;
  const mine = sh.mode === 'shadow' ? key => isSentenceKey(video.id, key) : key => isClipKey(video.id, key);
  stopAllMine();
  stopMine();
  try {
    await Promise.all((await recStore.keys()).filter(mine).map(key => recStore.del(key)));
  } catch {}
  if (sh?.video !== video) return;
  if (sh.mode === 'shadow') sh.recs.clear();
  else { sh.clips = []; sh.lastRange = null; }
  renderShadowPanel();
}

// ── 내려받기: 녹음들을 순서대로 이어 붙여 하나의 WAV 파일로 만든다 ──
const EXPORT_RATE = 22050;

// 휴대폰은 AudioContext 를 몇 개밖에 못 만들어서, 소리 장치를 쓰지 않는 OfflineAudioContext 하나로 모두 푼다.
// OfflineAudioContext 로 풀면 EXPORT_RATE 로 맞춰서 나온다.
let decoder = null;

async function toMono(blob) {
  decoder = decoder || new OfflineAudioContext(1, 1, EXPORT_RATE);
  const decoded = await decoder.decodeAudioData(await blob.arrayBuffer());
  if (decoded.numberOfChannels === 1) return decoded.getChannelData(0);
  const mono = new Float32Array(decoded.length);
  for (let c = 0; c < decoded.numberOfChannels; c++) {
    const ch = decoded.getChannelData(c);
    for (let i = 0; i < ch.length; i++) mono[i] += ch[i] / decoded.numberOfChannels;
  }
  return mono;
}

function encodeWav(samples, rate) {
  const view = new DataView(new ArrayBuffer(44 + samples.length * 2));
  const str = (o, s) => [...s].forEach((c, i) => view.setUint8(o + i, c.charCodeAt(0)));
  str(0, 'RIFF'); view.setUint32(4, 36 + samples.length * 2, true); str(8, 'WAVE');
  str(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, rate, true); view.setUint32(28, rate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
  str(36, 'data'); view.setUint32(40, samples.length * 2, true);
  samples.forEach((x, i) => view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, x)) * 0x7fff, true));
  return new Blob([view], { type: 'audio/wav' });
}

async function exportRecordings() {
  const video = sh.video;
  const order = takesInOrder();
  if (!order.length) return;
  sh.exporting = true;
  renderShadowPanel();
  try {
    const parts = [];
    const bad = [];
    for (const take of order) {
      try {
        parts.push(await toMono(take.blob));
      } catch {
        // 너무 짧게 녹음하면 소리가 없어서 못 읽는다. 전체를 멈추지 않고 그 자리는 짧은 무음으로 채운다
        bad.push(take.label);
        parts.push(new Float32Array(Math.round(EXPORT_RATE * 0.3)));
      }
    }
    const gap = Math.round(EXPORT_RATE * 0.5); // 녹음 사이 0.5초 쉼
    const out = new Float32Array(parts.reduce((sum, p) => sum + p.length, 0) + gap * (parts.length - 1));
    let pos = 0;
    parts.forEach(p => { out.set(p, pos); pos += p.length + gap; });

    const a = document.createElement('a');
    a.href = URL.createObjectURL(encodeWav(out, EXPORT_RATE));
    // 저장할 때마다 이름이 겹치지 않게 날짜와 시각을 붙인다 (예: … 2026-10-24 14-30.wav)
    const now = new Date();
    const pad = x => String(x).padStart(2, '0');
    const stamp = `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}-${pad(now.getMinutes())}`;
    a.download = `${video.title} - ${SHADOW_MODES[sh.mode].file} ${stamp}.wav`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
    if (bad.length) alert(`파일을 만들었어요. 다만 ${bad.join(', ')}은 너무 짧아서 소리가 비어 있어요.`);
  } catch (e) {
    alert(`녹음 파일을 만들지 못했어요. (${e.message})`);
  }
  if (sh?.video !== video) return;
  sh.exporting = false;
  renderShadowPanel();
}

// 화면을 떠날 때 영상과 녹음을 정리한다
function stopShadow() {
  if (!sh) return;
  clearShadowTimers();
  clearInterval(sh.tick);
  clearInterval(sh.heardTick);
  if (sh.recorder?.state === 'recording') sh.recorder.stop();
  stopMine();
  try { sh.player?.destroy?.(); } catch {}
  sh = null;
}

// ───────── 자유 녹음 ─────────
// 영상 없이 마음대로 녹음하고, 녹음마다 말한 영어 문장을 적어 둔다. 'free:<만든 시각>' 으로 저장한다.
let fr = null;

async function startFree() {
  fr = { takes: [], recorder: null, starting: false, since: 0, tick: null, draft: null, audio: null, playing: null, all: null, exporting: false };
  renderFree();
  try {
    const mine = (await recStore.keys()).filter(k => String(k).startsWith('free:'));
    const takes = [];
    for (const key of mine) {
      const v = await recStore.get(key);
      if (v?.blob) takes.push({ ...v, key });
    }
    if (!fr) return;
    fr.takes = takes.sort((a, b) => a.created - b.created);
    renderFree();
  } catch {} // 사생활 보호 모드 등에서는 저장 없이 이 화면에서만 쓴다
}

function renderFree() {
  if (!fr || state.screen !== 'free') return;
  const f = fr;
  const top = header('자유 녹음');
  const rec = f.recorder || f.starting;
  const redoKey = f.draft ? f.draft.redo : f.redo;
  const redoNo = redoKey ? f.takes.findIndex(t => t.key === redoKey) + 1 : 0;
  let main;
  if (f.draft) {
    main = `<div class="free-draft">
      <div class="label">${redoNo ? `${redoNo}번을 다시 녹음했어요. 문장을 확인해 주세요` : '방금 말한 영어 문장을 적어 주세요'}</div>
      <button class="btn small outline" data-act="frHearDraft">▶ 방금 녹음 듣기 (${fmtTime(f.draft.len)})</button>
      ${f.draft.stt === 'wait' ? '<div class="free-wait"><span class="spin"></span>글자로 바꾸는 중이에요. 잠깐만 기다려요…</div>'
        : f.draft.stt === 'done' ? '<div class="info">✍️ 들린 대로 적었어요. 틀린 곳이 있으면 고쳐 주세요.</div>'
        : f.draft.stt === 'none' ? `<div class="info">글자로 바꾸지 못했어요${f.draft.sttErr ? ` (${esc(f.draft.sttErr)})` : ''}.</div>` : ''}
      <textarea id="free-text" rows="2" placeholder="${f.draft.stt === 'wait' ? '곧 여기에 문장이 나와요…' : '예: I like pizza.'}" autocapitalize="sentences" spellcheck="false">${esc(f.draft.text || '')}</textarea>
      <div class="row">
        <button class="btn" data-act="frSave">저장하기</button>
        <button class="btn outline" data-act="frDiscard">${redoNo ? '원래대로' : '버리기'}</button>
      </div>
    </div>`;
  } else {
    main = `${redoNo && rec ? `<div class="label">🎤 ${redoNo}번을 다시 녹음하고 있어요</div>` : ''}
    <button class="btn block free-rec ${rec ? 'on' : ''}" data-act="frRec" ${f.starting ? 'disabled' : ''} data-free-timer>
      ${f.starting ? '마이크 켜는 중…' : f.recorder ? `■ 녹음 끝내기 ${fmtTime((Date.now() - f.since) / 1000)}` : '🎤 녹음하기'}</button>
    ${f.recorder && f.stt ? `<div class="free-live" data-free-live>${esc(sttText(f.stt) || '👂 듣고 있어요…')}</div>` : ''}
    <div class="info">하고 싶은 말을 영어로 자유롭게 녹음해요. 끝나면 말한 문장이 저절로 적혀요.</div>`;
  }
  const list = f.takes.map((t, n) => `
    <div class="clip ${f.playing === t.key || redoKey === t.key ? 'on' : ''}">
      <button class="icon" data-act="frPlay" data-key="${esc(t.key)}" aria-label="듣기">${f.playing === t.key ? '■' : '▶'}</button>
      <div class="txt" data-act="frEdit" data-key="${esc(t.key)}"><b>${n + 1}. ${esc(t.text)}</b><small>${fmtTime(t.len)} · 눌러서 고치기</small></div>
      <button class="icon" data-act="frRedo" data-key="${esc(t.key)}" aria-label="다시 녹음" ${f.draft || (rec && f.redo !== t.key) ? 'disabled' : ''}>${rec && f.redo === t.key ? '■' : '🎤'}</button>
      <button class="icon" data-act="frDel" data-key="${esc(t.key)}" aria-label="지우기" ${rec || f.draft ? 'disabled' : ''}>🗑</button>
    </div>`).join('');
  $app.innerHTML = top + `<main>
    ${main}
    <div class="label">내 녹음 ${f.takes.length}개</div>
    ${f.takes.length ? `<div class="row">
        <button class="btn small outline" data-act="frAll" ${rec ? 'disabled' : ''}>${f.all ? '■ 그만 듣기' : '▶ 전체 듣기'}</button>
        <button class="btn small outline" data-act="frExport" ${rec || f.exporting ? 'disabled' : ''}>${f.exporting ? '만드는 중…' : '⬇️ 내려받기'}</button>
      </div>
      <div class="clip-list">${list}</div>` : empty('아직 녹음이 없어요.')}
  </main>`;
  const box = document.getElementById('free-text');
  if (box) {
    const fit = () => { box.style.height = 'auto'; box.style.height = box.scrollHeight + 4 + 'px'; };
    fit();
    box.addEventListener('input', e => {
      fit();
      if (fr?.draft) Object.assign(fr.draft, { text: e.target.value, typed: true });
    });
  }
}

// ── 녹음하면서 크롬 음성 인식으로 말한 문장을 받아 적는다 (무료, 인터넷 필요) ──
const SpeechRec = window.SpeechRecognition || window.webkitSpeechRecognition;

// 녹음 파일을 받아 적어 주는 Cloudflare 서버 (tools/stt-worker). 비어 있으면 크롬 음성 인식만 쓴다
const STT_URL = 'https://wordbook-stt.devosiros.workers.dev';

// 녹음이 끝나면 파일을 서버로 보내 문장을 받아 온다
async function transcribeDraft(f, d) {
  let text = '', err = '';
  try {
    const wav = encodeWav(await toMono(d.blob), EXPORT_RATE);
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), 30000);
    const res = await fetch(STT_URL, { method: 'POST', headers: { 'Content-Type': 'audio/wav' }, body: wav, signal: ctl.signal });
    clearTimeout(timer);
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || `서버 ${res.status}`);
    text = tidySentence(body.text || '');
  } catch (e) {
    err = e.name === 'AbortError' ? '시간 초과' : navigator.onLine === false ? '인터넷 연결 없음' : e.message;
  }
  if (fr !== f || f.draft !== d || d.stt !== 'wait') return;
  d.stt = text ? 'done' : 'none';
  d.sttErr = err;
  if (!d.typed && text) d.text = text; // 아이가 먼저 적기 시작했으면 덮어쓰지 않는다
  renderFree();
}

// 받아 적은 글: 끝난 조각들 + 지금 듣고 있는 조각
const sttText = s => [s.done, s.final, s.interim].join(' ').replace(/\s+/g, ' ').trim();

// 첫 글자를 대문자로, i 는 I 로, 끝에 마침표가 없으면 붙인다
function tidySentence(t) {
  t = t.replace(/\s+/g, ' ').trim().replace(/\bi\b/g, 'I');
  if (!t) return '';
  t = t[0].toUpperCase() + t.slice(1);
  return /[.?!]$/.test(t) ? t : t + '.';
}

function startStt(f) {
  if (!SpeechRec) return null;
  const s = { on: true, done: '', final: '', interim: '', rec: null, end: null };
  const begin = () => {
    const rec = new SpeechRec();
    rec.lang = 'en-US';
    rec.continuous = true;
    rec.interimResults = true;
    rec.onresult = e => {
      s.final = ''; s.interim = '';
      for (const r of e.results) s[r.isFinal ? 'final' : 'interim'] += ' ' + r[0].transcript;
      const live = document.querySelector('[data-free-live]');
      if (live && fr === f) live.textContent = sttText(s) || '👂 듣고 있어요…';
    };
    rec.onerror = e => { if (e.error !== 'no-speech' && e.error !== 'aborted') s.err = e.error; if (/not-allowed|service-not-allowed|audio-capture|network/.test(e.error)) s.on = false; };
    rec.onend = () => {
      // 이번 조각을 쌓아 둔다. 말을 쉬면 크롬이 듣기를 멈추므로 녹음 중이면 다시 켠다
      s.done = sttText(s);
      s.final = s.interim = '';
      if (s.on && f.recorder && fr === f) {
        try { rec.start(); return; } catch {}
      }
      s.rec = null;
      s.end?.();
    };
    s.rec = rec;
    try { rec.start(); } catch { s.rec = null; }
  };
  begin();
  return s;
}

// 녹음을 끝낼 때: 남은 말을 마저 받고 나서 문장 칸을 채운다
function finishStt(f) {
  const s = f.stt;
  f.stt = null;
  f.pendingStt = s; // 곧 만들어질 이 녹음의 문장 칸에 채운다
  if (!s) return;
  s.on = false;
  const fill = () => {
    if (s.finished) return;
    s.end = null;
    clearTimeout(s.timer);
    s.finished = true;
    s.text = tidySentence(s.done || sttText(s));
    if (fr === f) applyStt(f, s);
  };
  if (!s.rec) { fill(); return; }
  s.end = fill;
  s.timer = setTimeout(() => { s.rec?.abort(); s.done = s.done || sttText(s); fill(); }, 4000);
  try { s.rec.stop(); } catch { fill(); }
}

// 받아 적기가 끝났고 그 녹음의 문장 칸이 열려 있으면 채운다 (늦게 온 결과가 다음 녹음에 들어가지 않게)
function applyStt(f, s) {
  const d = f.draft;
  if (!s.finished || !d || d.sttRef !== s || d.stt !== 'wait') return;
  d.stt = s.text ? 'done' : 'none';
  d.sttErr = s.err || '';
  if (!d.typed && s.text) d.text = s.text; // 아이가 먼저 적기 시작했으면 덮어쓰지 않는다
  renderFree();
}

async function toggleFreeTake(redoKey = null) {
  const f = fr;
  if (f.starting) return;
  if (f.recorder) { f.recorder.stop(); finishStt(f); return; }
  if (f.draft) return;
  stopFreeAll();
  stopFreeAudio();
  f.redo = redoKey;
  f.starting = true;
  renderFree();
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true });
  } catch {
    f.starting = false;
    f.redo = null;
    renderFree();
    alert('마이크를 쓸 수 없어요. 크롬에서 열고 마이크 사용을 허용해 주세요.');
    return;
  }
  if (fr !== f) { stream.getTracks().forEach(t => t.stop()); return; }
  f.starting = false;
  const chunks = [];
  const rec = new MediaRecorder(stream);
  rec.ondataavailable = e => { if (e.data.size) chunks.push(e.data); };
  rec.onstop = () => {
    stream.getTracks().forEach(t => t.stop());
    clearInterval(f.tick);
    f.recorder = null;
    const blob = new Blob(chunks, { type: rec.mimeType });
    if (fr !== f) return; // 녹음 중에 화면을 나갔다
    const old = f.takes.find(t => t.key === f.redo);
    f.redo = null;
    if (!blob.size) alert('녹음이 안 됐어요. 조금 더 길게 말하고 다시 눌러 주세요.');
    // 다시 녹음이면 원래 문장을 넣어 두고, 받아 적은 문장이 오면 바꾼다
    else f.draft = { blob, len: (Date.now() - f.since) / 1000, created: old ? old.created : Date.now(), redo: old?.key || null, text: old?.text || '', stt: STT_URL || f.pendingStt ? 'wait' : null, sttRef: f.pendingStt };
    renderFree();
    if (f.draft?.stt !== 'wait') document.getElementById('free-text')?.focus();
    else if (STT_URL) transcribeDraft(f, f.draft);
    else applyStt(f, f.pendingStt); // 받아 적기가 녹음보다 먼저 끝났을 때
  };
  f.recorder = rec;
  f.since = Date.now();
  rec.start(250);
  f.stt = STT_URL ? null : startStt(f);
  f.pendingStt = null;
  renderFree();
  f.tick = setInterval(() => {
    const b = document.querySelector('[data-free-timer]');
    if (b && f.recorder) b.textContent = `■ 녹음 끝내기 ${fmtTime((Date.now() - f.since) / 1000)}`;
  }, 500);
  setTimeout(() => { if (rec.state === 'recording' && fr === f) toggleFreeTake(); }, 180000); // 깜빡하면 3분 뒤 멈춘다
}

async function saveFreeDraft() {
  const f = fr, d = f.draft;
  const text = (document.getElementById('free-text')?.value ?? d.text).trim();
  if (!text) { alert('말한 문장을 적어 주세요.'); return; }
  stopFreeAudio();
  const take = { blob: d.blob, text, len: d.len, created: d.created };
  const key = d.redo || `free:${d.created}`;
  await recStore.put(key, take).catch(() => {});
  const at = f.takes.findIndex(t => t.key === key);
  if (at >= 0) f.takes[at] = { ...take, key };
  else f.takes.push({ ...take, key });
  f.draft = null;
  renderFree();
}

function stopFreeAudio() {
  if (!fr?.audio) return;
  fr.audio.pause();
  URL.revokeObjectURL(fr.audio.src);
  fr.audio = null;
  fr.playing = null;
  fr.audioDone?.();
}

// 녹음 하나를 틀고, 끝나거나 멈추면 끝나는 Promise
function playFreeBlob(blob, key = null) {
  stopFreeAudio();
  const audio = new Audio(URL.createObjectURL(blob));
  fr.audio = audio;
  fr.playing = key;
  renderFree();
  return new Promise(resolve => {
    fr.audioDone = resolve;
    audio.onended = audio.onerror = () => { if (fr?.audio === audio) { fr.playing = null; renderFree(); } resolve(); };
    audio.play().catch(resolve);
  });
}

const findFree = key => fr.takes.find(t => t.key === key);

function playFree(key) {
  if (fr.recorder) return;
  if (fr.playing === key) { stopFreeAll(); stopFreeAudio(); renderFree(); return; }
  stopFreeAll();
  const t = findFree(key);
  if (t) playFreeBlob(t.blob, key);
}

async function playFreeAll() {
  if (fr.all) { stopFreeAll(); stopFreeAudio(); renderFree(); return; }
  const run = fr.all = {};
  for (const t of [...fr.takes]) {
    await playFreeBlob(t.blob, t.key);
    if (fr?.all !== run) return;
    await new Promise(r => setTimeout(r, 400));
    if (fr?.all !== run) return;
  }
  fr.all = null;
  stopFreeAudio();
  renderFree();
}

function stopFreeAll() { if (fr) fr.all = null; }

async function editFree(key) {
  const t = findFree(key);
  if (!t || fr.recorder) return;
  const text = prompt('문장 고치기', t.text);
  if (text == null || !text.trim()) return;
  t.text = text.trim();
  const { key: _, ...value } = t;
  await recStore.put(key, value).catch(() => {});
  renderFree();
}

async function deleteFree(key) {
  const n = fr.takes.findIndex(t => t.key === key);
  if (n < 0 || !confirm(`${n + 1}번 녹음 "${fr.takes[n].text}"을(를) 지울까요?`)) return;
  if (fr.playing === key) { stopFreeAll(); stopFreeAudio(); }
  await recStore.del(key).catch(() => {});
  fr.takes = fr.takes.filter(t => t.key !== key);
  renderFree();
}

// 녹음들을 순서대로 이어 붙인 WAV 파일 하나로 내려받는다
async function exportFree() {
  const f = fr;
  if (!f.takes.length) return;
  f.exporting = true;
  renderFree();
  try {
    const parts = [];
    for (const t of f.takes) {
      try { parts.push(await toMono(t.blob)); } catch { parts.push(new Float32Array(Math.round(EXPORT_RATE * 0.3))); }
    }
    const gap = Math.round(EXPORT_RATE * 0.5);
    const out = new Float32Array(parts.reduce((s, p) => s + p.length, 0) + gap * (parts.length - 1));
    let pos = 0;
    parts.forEach(p => { out.set(p, pos); pos += p.length + gap; });
    const now = new Date();
    const pad = x => String(x).padStart(2, '0');
    const a = document.createElement('a');
    a.href = URL.createObjectURL(encodeWav(out, EXPORT_RATE));
    a.download = `자유 녹음 ${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())} ${pad(now.getHours())}-${pad(now.getMinutes())}.wav`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  } catch (e) {
    alert(`녹음 파일을 만들지 못했어요. (${e.message})`);
  }
  f.exporting = false;
  renderFree();
}

// 화면을 떠날 때 녹음과 재생을 멈춘다. 적던 문장이 있으면 녹음과 함께 그대로 저장한다
function stopFree() {
  if (!fr) return;
  const f = fr;
  stopFreeAll();
  stopFreeAudio();
  fr = null;
  clearInterval(f.tick);
  if (f.recorder?.state === 'recording') f.recorder.stop();
  if (f.stt) { f.stt.on = false; f.stt.end = null; f.stt.rec?.abort(); }
  const d = f.draft;
  if (d) recStore.put(d.redo || `free:${d.created}`, { blob: d.blob, text: (d.text || '').trim() || '(문장을 안 적었어요)', len: d.len, created: d.created }).catch(() => {});
}

// ───────── 크로스 퍼즐 ─────────
// 단어장의 모든 단어를 앞 단원부터 차례로 스테이지에 나눠 담는다.
// 새 단원이 뒤에 붙어도 앞 스테이지는 그대로라서 깬 기록이 유지된다
const CROSS_W = 11, CROSS_H = 14; // 휴대폰 폭에 맞춘 판 크기. 긴 단어는 세로로 놓는다
const CROSS_KEYS = ['QWERTYUIOP', 'ASDFGHJKL', 'ZXCVBNM'];
let crossCache = null; // { sig, stages }
let cross = null; // 지금 푸는 스테이지

const crossLetters = s => s.toUpperCase().replace(/[^A-Z]/g, '');

// 같은 단어가 여러 단원에 나오면 한 번만 쓰고 뜻을 합친다
function crossWords() {
  const seen = new Map();
  const book1 = state.allWords.filter(w => inBook(w, 'Bricks1'));
  for (const w of book1.length ? book1 : state.allWords) {
    const ans = crossLetters(w.english);
    if (ans.length < 2) continue;
    const prev = seen.get(ans);
    if (prev) {
      if (!prev.korean.split(', ').includes(w.korean.trim())) prev.korean += ', ' + w.korean.trim();
      continue;
    }
    seen.set(ans, { ans, english: w.english.trim(), korean: w.korean.trim() });
  }
  return [...seen.values()];
}

// 스테이지마다 같은 모양이 나오게 정해진 씨앗으로 섞는다
function seeded(seed) {
  return () => {
    seed = (seed + 0x6D2B79F5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// 첫 단어는 꼭 넣고, 나머지는 이미 놓인 글자와 겹치는 자리를 찾아 target 개까지 넣는다
function layoutCross(cands, target, rnd) {
  const cells = new Map(); // 'x,y' -> { ch, h, v }
  const placed = [];
  let box = null;
  const at = (x, y) => cells.get(`${x},${y}`);

  function check(ans, x, y, dir) {
    const [dx, dy] = dir === 'h' ? [1, 0] : [0, 1];
    const n = ans.length;
    if (at(x - dx, y - dy) || at(x + dx * n, y + dy * n)) return -1;
    let cross = 0;
    for (let i = 0; i < n; i++) {
      const cx = x + dx * i, cy = y + dy * i;
      const c = at(cx, cy);
      if (c) {
        if (c.ch !== ans[i] || c[dir]) return -1;
        cross++;
      } else if (at(cx + dy, cy + dx) || at(cx - dy, cy - dx)) return -1; // 옆 단어에 붙으면 안 된다
    }
    if (box) {
      const w = Math.max(box.x1, x + dx * (n - 1)) - Math.min(box.x0, x) + 1;
      const h = Math.max(box.y1, y + dy * (n - 1)) - Math.min(box.y0, y) + 1;
      if (w > CROSS_W || h > CROSS_H) return -1;
    }
    return cross;
  }

  function put(word, x, y, dir) {
    const [dx, dy] = dir === 'h' ? [1, 0] : [0, 1];
    for (let i = 0; i < word.ans.length; i++) {
      const k = `${x + dx * i},${y + dy * i}`;
      const c = cells.get(k) || { ch: word.ans[i], h: false, v: false };
      c[dir] = true;
      cells.set(k, c);
    }
    const x1 = x + dx * (word.ans.length - 1), y1 = y + dy * (word.ans.length - 1);
    box = box
      ? { x0: Math.min(box.x0, x), y0: Math.min(box.y0, y), x1: Math.max(box.x1, x1), y1: Math.max(box.y1, y1) }
      : { x0: x, y0: y, x1, y1 };
    placed.push({ ...word, x, y, dir });
  }

  function tryPlace(word) {
    let best = null;
    for (const [k, c] of cells) {
      const [cx, cy] = k.split(',').map(Number);
      for (let i = 0; i < word.ans.length; i++) {
        if (word.ans[i] !== c.ch) continue;
        for (const dir of ['h', 'v']) {
          if (c[dir]) continue;
          const x = dir === 'h' ? cx - i : cx, y = dir === 'v' ? cy - i : cy;
          const cross = check(word.ans, x, y, dir);
          if (cross < 1) continue;
          const n = word.ans.length - 1;
          const area = (Math.max(box.x1, dir === 'h' ? x + n : x) - Math.min(box.x0, x) + 1) *
            (Math.max(box.y1, dir === 'v' ? y + n : y) - Math.min(box.y0, y) + 1);
          const score = cross * 40 - area + rnd() * 12;
          if (!best || score > best.score) best = { x, y, dir, score };
        }
      }
    }
    if (best) put(word, best.x, best.y, best.dir);
    return !!best;
  }

  const [first, ...rest] = cands;
  put(first, 0, 0, first.ans.length <= CROSS_W ? 'h' : 'v');
  let left = rest;
  for (let pass = 0; pass < 2 && placed.length < target; pass++) {
    left = left.filter(w => placed.length >= target || !tryPlace(w));
  }

  // 왼쪽 위를 0,0 으로 옮기고, 읽는 순서대로 번호를 붙인다
  const words = placed.map(p => ({ ...p, x: p.x - box.x0, y: p.y - box.y0 }));
  const starts = [...new Set(words.map(p => `${p.y},${p.x}`))]
    .map(s => s.split(',').map(Number)).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  for (const p of words) p.num = starts.findIndex(([y, x]) => y === p.y && x === p.x) + 1;
  words.sort((a, b) => (a.dir === b.dir ? a.num - b.num : a.dir === 'h' ? -1 : 1));
  return { w: box.x1 - box.x0 + 1, h: box.y1 - box.y0 + 1, words, sig: words.map(p => p.ans).sort().join(',') };
}

function crossStages() {
  const words = crossWords();
  const sig = words.map(w => w.ans).join(',');
  if (crossCache?.sig === sig) return crossCache.stages;
  const queue = words.slice();
  const stages = [];
  while (queue.length) {
    // 처음엔 4단어, 두 스테이지마다 한 단어씩 늘려서 8단어까지
    const n = Math.min(8, 4 + Math.floor(stages.length / 2));
    const lay = layoutCross(queue.slice(0, n + 6), n, seeded(stages.length + 1));
    const used = new Set(lay.words.map(p => p.ans));
    for (let i = queue.length - 1; i >= 0; i--) if (used.has(queue[i].ans)) queue.splice(i, 1);
    stages.push(lay);
  }
  crossCache = { sig, stages };
  return stages;
}

// 기록: { done: { 스테이지번호: 1 }, cur: { 스테이지번호: { sig, fill } } }
// 크로스 퍼즐은 지금 Bricks1 단어로만 만든다
const crossSave = () => store.get('cross', { done: {}, cur: {} });
const crossStore = rec => store.set('cross', rec);

function crossUnlocked(stages, done) {
  let i = 0;
  while (i < stages.length && done[i]) i++;
  return Math.min(i, stages.length - 1); // 이 번호까지 열려 있다
}

function crossMenuText() {
  const total = crossStages().length;
  if (!total) return '단어로 만드는 낱말 퍼즐';
  const n = Object.keys(crossSave().done).filter(i => i < total).length;
  return `${n} / ${total} 스테이지 깼어요`;
}

function renderCrossList() {
  cross = null;
  const stages = crossStages();
  const { done } = crossSave();
  if (!stages.length) {
    $app.innerHTML = header('크로스 퍼즐') + empty('퍼즐을 만들 단어가 없어요.');
    return;
  }
  const open = crossUnlocked(stages, done);
  const cleared = stages.filter((_, i) => done[i]).length;
  $app.innerHTML = header('크로스 퍼즐') + `<main>
    <div class="cross-sum">
      <div><b>${cleared}</b> / ${stages.length} 스테이지</div>
    </div>
    <div class="info">뜻을 보고 영어 단어를 칸에 채워요. 다 맞히면 다음 스테이지가 열려요!</div>
    <div class="stages">${stages.map((st, i) => {
      const s = !!done[i];
      const locked = i > open;
      return `<button class="stage ${s ? 'clear' : ''} ${i === open && !s ? 'next' : ''}" data-act="nav"
        data-href="#/cross/${i + 1}" ${locked ? 'disabled' : ''} aria-label="스테이지 ${i + 1}">
        <b>${locked ? '🔒' : i + 1}</b>
        <small>${s ? '✅' : locked ? '' : `${st.words.length}단어`}</small>
      </button>`;
    }).join('')}</div>
  </main>`;
  requestAnimationFrame(() => document.querySelector('.stage.next')?.scrollIntoView({ block: 'center' }));
}

function startCross(idx) {
  const stages = crossStages();
  const { done, cur } = crossSave();
  if (!(idx >= 0 && idx < stages.length) || idx > crossUnlocked(stages, done)) {
    location.replace('#/cross');
    return;
  }
  const lay = stages[idx];
  const saved = cur[idx]?.sig === lay.sig ? cur[idx] : null;
  cross = {
    idx, lay,
    fill: new Map(Object.entries(saved?.fill || {})),
    wi: 0, pos: 0, finished: false,
  };
  const firstOpen = lay.words.findIndex((_, i) => !crossSolved(i));
  if (firstOpen < 0) return finishCross();
  selectCrossWord(firstOpen);
  renderCross();
}

const crossCellsOf = p => [...p.ans].map((ch, i) =>
  ({ x: p.x + (p.dir === 'h' ? i : 0), y: p.y + (p.dir === 'v' ? i : 0), ch }));
const crossSolved = i => crossCellsOf(cross.lay.words[i]).every(c => cross.fill.get(`${c.x},${c.y}`) === c.ch);
const crossFull = i => crossCellsOf(cross.lay.words[i]).every(c => cross.fill.get(`${c.x},${c.y}`));
// 맞힌 단어의 칸은 더 이상 바뀌지 않는다
const crossLocked = (x, y) =>
  cross.lay.words.some((p, i) => crossSolved(i) && crossCellsOf(p).some(c => c.x === x && c.y === y));

function selectCrossWord(i, pos) {
  cross.wi = i;
  const cells = crossCellsOf(cross.lay.words[i]);
  cross.pos = pos ?? Math.max(0, cells.findIndex(c => !cross.fill.get(`${c.x},${c.y}`)));
}

function saveCross() {
  const rec = crossSave();
  rec.cur[cross.idx] = {
    sig: cross.lay.sig,
    fill: Object.fromEntries(cross.fill),
  };
  crossStore(rec);
}

const crossLenText = english => {
  const parts = english.split(/[^A-Za-z]+/).filter(Boolean);
  return parts.length > 1 ? parts.map(p => p.length).join('+') + '글자' : `${parts[0]?.length || 0}글자`;
};

function renderCross() {
  const z = cross, { lay } = z;
  const cur = lay.words[z.wi];
  const curCells = crossCellsOf(cur);
  const focus = curCells[z.pos];
  const solved = lay.words.map((_, i) => crossSolved(i));
  const wrong = lay.words.map((_, i) => !solved[i] && crossFull(i));
  const cellInfo = new Map();
  lay.words.forEach((p, i) => crossCellsOf(p).forEach(c => {
    const k = `${c.x},${c.y}`;
    const o = cellInfo.get(k) || { ok: false, no: false, num: 0 };
    if (solved[i]) o.ok = true;
    if (wrong[i]) o.no = true;
    if (c.x === p.x && c.y === p.y) o.num = p.num;
    cellInfo.set(k, o);
  }));
  const inCur = new Set(curCells.map(c => `${c.x},${c.y}`));

  let grid = '';
  for (let y = 0; y < lay.h; y++) {
    for (let x = 0; x < lay.w; x++) {
      const k = `${x},${y}`;
      const o = cellInfo.get(k);
      if (!o) { grid += '<span class="cb"></span>'; continue; }
      const cls = [
        'cc',
        o.ok ? 'ok' : o.no ? 'no' : '',
        inCur.has(k) ? 'sel' : '',
        focus.x === x && focus.y === y ? 'cur' : '',
      ].join(' ');
      grid += `<button class="${cls}" data-act="crossCell" data-x="${x}" data-y="${y}">
        ${o.num ? `<i>${o.num}</i>` : ''}${esc(z.fill.get(k) || '')}</button>`;
    }
  }

  const clue = (p, i) => `<button class="clue ${i === z.wi ? 'on' : ''} ${solved[i] ? 'ok' : ''}" data-act="crossClue" data-i="${i}">
      <b>${p.num}</b><span>${esc(p.korean)} <small>(${crossLenText(p.english)})</small></span>${solved[i] ? '✅' : ''}</button>`;
  const across = lay.words.map((p, i) => p.dir === 'h' ? clue(p, i) : '').join('');
  const down = lay.words.map((p, i) => p.dir === 'v' ? clue(p, i) : '').join('');

  $app.innerHTML = header(`스테이지 ${z.idx + 1}`, {
    right: `<button class="icon" data-act="nav" data-href="#/cross" aria-label="스테이지 목록">🗺️</button>`,
  }) + `<main class="cross">
    <div class="cgrid" style="--cols:${lay.w}">${grid}</div>
    <div class="clues">
      ${across ? `<div><div class="label">가로 ➡</div>${across}</div>` : ''}
      ${down ? `<div><div class="label">세로 ⬇</div>${down}</div>` : ''}
    </div>
    <div class="ckb">
      <div class="cclue"><b>${cur.num} ${cur.dir === 'h' ? '가로' : '세로'}</b>
        <span>${esc(cur.korean)} <small>(${crossLenText(cur.english)})</small></span></div>
      ${CROSS_KEYS.map((row, r) => `<div class="krow">${[...row].map(ch =>
        `<button class="key" data-act="crossKey" data-k="${ch}">${ch}</button>`).join('')}${
        r === 2 ? '<button class="key wide" data-act="crossKey" data-k="back" aria-label="지우기">⌫</button>' : ''}</div>`).join('')}
    </div>
  </main>`;
}

function crossFocusCell() {
  const c = crossCellsOf(cross.lay.words[cross.wi])[cross.pos];
  return c;
}

// 다음 칸으로. 이미 맞힌 칸은 건너뛴다
function crossAdvance(step) {
  const cells = crossCellsOf(cross.lay.words[cross.wi]);
  let p = cross.pos + step;
  while (p >= 0 && p < cells.length && crossLocked(cells[p].x, cells[p].y)) p += step;
  if (p >= 0 && p < cells.length) cross.pos = p;
}

function crossType(k) {
  const z = cross;
  if (!z || z.finished) return;
  const cells = crossCellsOf(z.lay.words[z.wi]);
  if (k === 'back') {
    let c = cells[z.pos];
    if (!z.fill.get(`${c.x},${c.y}`) || crossLocked(c.x, c.y)) {
      crossAdvance(-1);
      c = cells[z.pos];
    }
    if (!crossLocked(c.x, c.y)) z.fill.delete(`${c.x},${c.y}`);
    saveCross();
    renderCross();
    return;
  }
  let c = cells[z.pos];
  if (crossLocked(c.x, c.y)) {
    crossAdvance(1);
    c = cells[z.pos];
    if (crossLocked(c.x, c.y)) return renderCross();
  }
  z.fill.set(`${c.x},${c.y}`, k);
  afterCrossChange(true);
}

// 글자를 넣은 뒤: 단어를 맞혔으면 소리를 들려주고 다음 단어로, 다 맞혔으면 스테이지 완성
function afterCrossChange(advance) {
  const z = cross;
  saveCross();
  if (z.lay.words.every((_, i) => crossSolved(i))) {
    speak(z.lay.words[z.wi].english);
    return finishCross();
  }
  if (crossSolved(z.wi)) {
    speak(z.lay.words[z.wi].english);
    const n = z.lay.words.length;
    for (let s = 1; s <= n; s++) {
      const j = (z.wi + s) % n;
      if (!crossSolved(j)) { selectCrossWord(j); break; }
    }
  } else if (advance) crossAdvance(1);
  renderCross();
}

function crossTapCell(x, y) {
  const z = cross;
  const hits = z.lay.words.map((p, i) => ({ i, pos: crossCellsOf(p).findIndex(c => c.x === x && c.y === y) }))
    .filter(h => h.pos >= 0);
  if (!hits.length) return;
  const focus = crossFocusCell();
  const here = focus.x === x && focus.y === y;
  // 같은 칸을 또 누르면 가로·세로를 바꾼다
  const pick = here && hits.length > 1 ? hits.find(h => h.i !== z.wi) : hits.find(h => h.i === z.wi) || hits[0];
  selectCrossWord(pick.i, pick.pos);
  renderCross();
}

function finishCross() {
  const z = cross;
  z.finished = true;
  const rec = crossSave();
  rec.done[z.idx] = 1;
  delete rec.cur[z.idx];
  crossStore(rec);
  const total = crossStages().length;
  const last = z.idx + 1 >= total;
  $app.innerHTML = header(`스테이지 ${z.idx + 1}`) + `<main><div class="result">
    <div class="emoji">🏆</div>
    <h2>스테이지 ${z.idx + 1} 완성!</h2>
    <p>단어를 모두 맞혔어요! 최고예요!</p>
    <div class="list">${z.lay.words.map(p => `
      <div class="item">
        <div class="text"><b>${esc(p.english)}</b><span>${esc(p.korean)}</span></div>
        ${speakBtn(p.english)}
      </div>`).join('')}
    </div>
    ${last ? '<p>🎉 마지막 스테이지까지 모두 깼어요!</p>' :
      `<button class="btn" data-act="nav" data-href="#/cross/${z.idx + 2}">다음 스테이지 ▶</button>`}
    <button class="btn outline" data-act="nav" data-href="#/cross">스테이지 목록</button>
  </div></main>`;
}

// 컴퓨터 키보드로도 풀 수 있게 한다
document.addEventListener('keydown', e => {
  if (state.screen !== 'cross' || !cross || cross.finished || e.ctrlKey || e.metaKey || e.altKey) return;
  if (/^[a-z]$/i.test(e.key)) { e.preventDefault(); crossType(e.key.toUpperCase()); }
  else if (e.key === 'Backspace') { e.preventDefault(); crossType('back'); }
  else if (e.key === 'ArrowRight' || e.key === 'ArrowDown') { crossAdvance(1); renderCross(); }
  else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') { crossAdvance(-1); renderCross(); }
});

// ───────── 화면 이동 ─────────
function route() {
  const [, screen = '', src = 'all'] = location.hash.replace(/^#/, '').split('/');
  const s = LABEL[src] ? src : 'all';
  state.screen = screen || 'home';
  state.src = s;
  if (screen !== 'settings') settingsMsg = null;
  stopShadow();
  stopFree();
  cross = null;
  if (screen === 'shadow' || screen === 'repeat') {
    // 따라 말하기 메뉴는 없앴다. 예전 #/repeat 주소는 Shadowing 으로 연다
    if (src && src !== 'all') startShadow(src, 'shadow'); else renderShadowList('shadow');
  }
  else if (screen === 'cards') startCards(s);
  else if (screen === 'spell') startSpell(s);
  else if (screen === 'quiz') startQuiz(s);
  else if (screen === 'free') startFree();
  else if (screen === 'cross') src && src !== 'all' ? startCross(Number(src) - 1) : renderCrossList();
  else if (screen === 'settings') renderSettings();
  else { state.screen = 'home'; renderHome(); }
  window.scrollTo(0, 0);
}

const actions = {
  back: () => history.back(),
  nav: el => { location.hash = el.dataset.href; },
  speak: el => speak(el.dataset.text),
  flip: el => { cards.flipped = !cards.flipped; el.classList.toggle('flipped', cards.flipped); },
  prev: () => moveCard(-1),
  next: () => moveCard(1),
  shuffle: () => {
    const c = cards;
    c.shuffled = !c.shuffled;
    c.list = c.shuffled ? shuffle(c.base) : c.base;
    c.i = 0;
    c.flipped = false;
    renderCards();
    if (c.list.length) speak(c.list[0].english);
  },
  choice: el => chooseAnswer(Number(el.dataset.i)),
  qnext: () => nextQuestion(),
  retry: () => startQuiz(quiz.src),
  load: () => loadFromSettings(),
  reset: () => resetWords(),
  openChrome: () => openInChrome(),
  shPlay: () => (sh.playing ? pauseShadow() : playSentence(sh.i)),
  shReplay: () => playSentence(sh.i),
  shPrev: () => playSentence(sh.i - 1),
  shNext: () => playSentence(sh.i + 1),
  shOnce: el => playOnce(Number(el.dataset.i)),
  shRate: el => setShadowOption('rate', Number(el.dataset.v)),
  shRepeat: el => setShadowOption('repeat', Number(el.dataset.v)),
  shAuto: () => setShadowOption('auto', !sh.opts.auto),
  shRec: el => toggleSentenceRecord(Number(el.dataset.i)),
  shMine: el => playMine(Number(el.dataset.i)),
  shRecClear: () => clearRecordings(),
  shExport: () => exportRecordings(),
  shPlayAll: () => playAllMine(),
  spellHint: el => { store.set('spellHint', el.dataset.v); renderSpell(); },
  series: el => { setBook(bookPick()[el.dataset.v]); renderHome(); },
  pickBook: el => { pickBook(el.dataset.v); renderSettings(); },
  spellNext: () => nextSpell(),
  crossKey: el => crossType(el.dataset.k),
  crossCell: el => crossTapCell(Number(el.dataset.x), Number(el.dataset.y)),
  crossClue: el => { selectCrossWord(Number(el.dataset.i)); renderCross(); },
  frRec: () => toggleFreeTake(),
  frRedo: el => toggleFreeTake(el.dataset.key),
  frSave: () => saveFreeDraft(),
  frDiscard: () => { if (confirm(fr.draft.redo ? '다시 녹음한 것을 버리고 원래 녹음을 그대로 둘까요?' : '방금 녹음을 버릴까요?')) { stopFreeAudio(); fr.draft = null; renderFree(); } },
  frHearDraft: () => playFreeBlob(fr.draft.blob),
  frPlay: el => playFree(el.dataset.key),
  frEdit: el => editFree(el.dataset.key),
  frDel: el => deleteFree(el.dataset.key),
  frAll: () => playFreeAll(),
  frExport: () => exportFree(),
  spellRetry: () => startSpell(spell.src),
  rpPlay: () => toggleFreePlay(),
  rpRec: () => toggleFreeRecord(),
  clipPlay: el => playClip(el.dataset.key),
  clipScene: el => showClipScene(el.dataset.key),
  clipDel: el => deleteClip(el.dataset.key),
};

$app.addEventListener('click', e => {
  const el = e.target.closest('[data-act]');
  if (el && !el.disabled) actions[el.dataset.act]?.(el, e);
});

$app.addEventListener('submit', e => {
  if (e.target.dataset.form === 'spell') {
    e.preventDefault();
    checkSpell();
    return;
  }
  if (e.target.dataset.form !== 'unlock') return;
  e.preventDefault();
  const pass = document.getElementById('sh-pass').value;
  if (pass.trim()) unlockShadow(pass);
});

$app.addEventListener('change', e => {
  if (e.target.id === 'unit') setUnit(e.target.value || null);
});

window.addEventListener('hashchange', route);

// 다른 화면 주소로 바로 열어도 '뒤로'를 누르면 홈으로 가게 한다
if (location.hash && location.hash !== '#/') {
  const target = location.hash;
  history.replaceState(null, '', '#/');
  history.pushState(null, '', target);
}
route();

// 열 때마다 새 단어를 받아 온다 (시트가 연결돼 있으면 시트, 아니면 words.csv)
(state.sheetUrl ? importSheet(state.sheetUrl) : loadBuiltin())
  .then(refreshView)
  .catch(() => {
    // 시트를 못 받았는데 화면에 단어가 하나도 없으면 기본 단어라도 보여 준다
    if (!state.words.length) loadBuiltin().then(refreshView).catch(() => {});
  });

if ('serviceWorker' in navigator && location.protocol !== 'file:') {
  // 새 버전이 올라오면 바로 받아서, 새 서비스워커가 자리를 잡는 순간 한 번 새로고침한다
  const hadController = !!navigator.serviceWorker.controller;
  let reloaded = false;
  navigator.serviceWorker.addEventListener('controllerchange', () => {
    if (!hadController || reloaded || sh?.recorder) return; // 처음 설치일 때와 녹음 중에는 새로고침하지 않는다
    reloaded = true;
    location.reload();
  });
  navigator.serviceWorker.register('sw.js', { updateViaCache: 'none' })
    .then(reg => reg.update())
    .catch(() => {});
}
