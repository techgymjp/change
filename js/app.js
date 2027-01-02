/* お釣りピッタリ — 画面制御 */
(function () {
  'use strict';
  const C = window.OtsuriCore;
  const $ = (id) => document.getElementById(id);
  const S = window.OtsuriSound;
  const ART = window.OtsuriArt;
  const BGM = window.OtsuriBGM;
  const I = window.OtsuriI18n;
  const t = I.t;
  const money = (v) => I.money(state.cur, v);
  const A = window.Ads;
  // Android アプリ(Capacitor)で動いているか。Web 版では Capacitor がないので何もしない
  const NATIVE = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform());
  const plugin = (name) => (NATIVE && window.Capacitor.Plugins ? window.Capacitor.Plugins[name] : null);
  const SHARE_URL = 'https://techgymjp.github.io/change/'; // シェアボタンで送る URL（Web 版のゲーム、GitHub Pages）
  const SHARE_TAG = '#techgym'; // 共有文に付けるハッシュタグ（全言語）
  const REDO_MAX = 5;      // リワード広告の「やり直し」は 1 ゲーム 5 回まで
  const REDO_DELAY = 2500; // 失敗の結果を見届けてから案内を出す
  const REDO_WAIT = 6;     // 案内は 6 秒で自動的に消して先へ進む
  const AUTO_MS = 6000; // 結果表示から自動で次の会計に進むまでの時間
  let autoTimer = null;

  const state = {
    cur: null,
    code: '',
    seed: '',
    rounds: [],
    index: 0,
    wallet: [],
    tray: [],
    score: 0,
    perfect: 0,
    history: [],
    pieces: [],
  };

  // ---------- 保存（使えない環境でも動くように） ----------
  function load(key) {
    try { return JSON.parse(localStorage.getItem(key)); } catch (e) { return null; }
  }
  function save(key, v) {
    try { localStorage.setItem(key, JSON.stringify(v)); } catch (e) { /* ignore */ }
  }

  // ---------- お金の見た目 ----------
  function moneyEl(cur, i, extra) {
    const d = cur.denoms[i];
    const el = document.createElement(extra && extra.tag ? extra.tag : 'div');
    el.className = (d.coin ? 'coin' : 'bill') + ' ' + cur.code.toLowerCase() + '-' + d.v + (d.hole ? ' hole' : '');
    el.innerHTML = '<img src="' + ART.moneyImage(cur.code, d.v) + '" alt="" draggable="false">';
    el.title = d.name;
    el.setAttribute('aria-label', d.name);
    return el;
  }

  function moneyLine(cur, counts) {
    const box = document.createElement('div');
    box.className = 'money-line';
    for (let i = cur.denoms.length - 1; i >= 0; i--) {
      for (let k = 0; k < counts[i]; k++) box.appendChild(moneyEl(cur, i));
    }
    if (!box.children.length) box.innerHTML = '<span class="none">' + t('none') + '</span>';
    return box;
  }

  function describe(cur, counts) {
    const parts = [];
    for (let i = cur.denoms.length - 1; i >= 0; i--) {
      if (counts[i]) parts.push(I.coinName(cur, cur.denoms[i].v, cur.denoms[i].name) + '×' + counts[i]);
    }
    return parts.join(t('listSep')) || t('none');
  }

  // ---------- 画面切り替え ----------
  function show(id) {
    ['screenStart', 'screenHowto', 'screenGame', 'screenEnd'].forEach((s) => ($(s).hidden = s !== id));
    $('hud').hidden = id !== 'screenGame';
    document.body.classList.toggle('playing', id === 'screenGame');
    window.scrollTo(0, 0);
    if (typeof updateBanner === 'function') updateBanner();
  }

  function randomSeed() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let s = '';
    for (let i = 0; i < 6; i++) s += chars[Math.floor(Math.random() * chars.length)];
    return s;
  }

  // ---------- ゲーム進行 ----------
  function startGame(code, seed) {
    state.code = code;
    state.cur = C.CURRENCIES[code];
    state.seed = seed || randomSeed();
    state.rounds = C.generateGame(code, state.seed);
    state.index = 0;
    state.score = 0;
    state.perfect = 0;
    state.history = [];
    state.elapsed = 0;
    state.roundStart = null;
    state.redoUsed = 0;
    state.paused = false;
    document.body.dataset.cur = code.toLowerCase();
    try {
      const url = new URL(location.href);
      url.searchParams.set('cur', code);
      url.searchParams.set('code', state.seed);
      history.replaceState(null, '', url);
    } catch (e) { /* ignore */ }
    show('screenGame');
    startRound();
  }

  // ---------- 小銭入れ（硬貨の山）と自動釣銭機 ----------
  // 硬貨の直径（mm）。表示サイズは小銭入れの幅に合わせて拡大縮小する
  const DIAMETER_MM = {
    JPY: { 1: 20, 5: 22, 10: 23.5, 50: 21, 100: 22.6, 500: 26.5 },
    USD: { 1: 19.05, 5: 21.21, 10: 17.91, 25: 24.26 },
  };
  // 厚さ（mm）。影の落ち方に使う
  const THICK_MM = {
    JPY: { 1: 1.5, 5: 1.5, 10: 1.5, 50: 1.7, 100: 1.7, 500: 1.8 },
    USD: { 1: 1.52, 5: 1.95, 10: 1.35, 25: 1.75 },
  };
  let pieceSeq = 0;
  let zTop = 1;
  let drag = null;

  function gauss(rnd) {
    rnd = rnd || Math.random;
    let u = 0, v = 0;
    while (!u) u = rnd();
    while (!v) v = rnd();
    return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
  }
  const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));

  function pxPerMm() {
    const box = $('purse');
    const w = Math.min(box.clientWidth || 340, (box.clientHeight || 280) * 1.25);
    // 小さい小銭入れでは硬貨も小さくする（下限を低めにして、積み重なりすぎないように）
    return clamp((w / 260) * 2.55, 1.9, 3.4);
  }
  function diameter(p) {
    return DIAMETER_MM[state.code][state.cur.denoms[p.i].v] * pxPerMm();
  }
  function isCoin(p) {
    return state.cur.denoms[p.i].coin;
  }

  function createPieceEl(p) {
    const cur = state.cur;
    const d = cur.denoms[p.i];
    const el = document.createElement('div');
    el.className = 'pcoin';
    el.dataset.v = d.v;
    el.innerHTML = '<img src="' + ART.moneyImage(cur.code, d.v, p.face) + '" alt="" draggable="false">';
    el.title = d.name;
    el.setAttribute('role', 'button');
    el.setAttribute('aria-label', d.name);
    el.addEventListener('pointerdown', (e) => onDown(e, p));
    p.el = el;
    return el;
  }

  // 山の中心付近に正規分布で散らす（重なりやすい）
  function scatter(p, spread, rnd) {
    rnd = rnd || Math.random;
    p.x = clamp(0.5 + gauss(rnd) * (spread || 0.13), 0.1, 0.9);
    p.y = clamp(0.58 + gauss(rnd) * (spread || 0.13) * 1.1, 0.12, 0.88);
    p.rot = Math.floor(rnd() * 360);
  }

  function startRound() {
    const r = state.rounds[state.index];
    state.wallet = r.wallet.slice();
    state.tray = C.zeros(state.cur);
    state.pieces = [];
    $('purse').innerHTML = '';
    // 硬貨はシャッフルしてから順に積む（後から積んだものほど上）。
    // 並びは問題ごとの乱数の種から作る（やり直しで同じ山を再現するため）
    const rnd = C.makeRng(state.code + ':' + state.seed + ':layout:' + state.index);
    const coins = [];
    state.wallet.forEach((n, i) => {
      // 表と裏はランダム
      for (let k = 0; k < n; k++) coins.push({ id: ++pieceSeq, i, where: 'purse', face: rnd() < 0.5 ? 'a' : 'b' });
    });
    for (let k = coins.length - 1; k > 0; k--) {
      const j = Math.floor(rnd() * (k + 1));
      [coins[k], coins[j]] = [coins[j], coins[k]];
    }
    zTop = 1;
    coins.forEach((p) => {
      scatter(p, 0, rnd);
      p.z = zTop++;
      state.pieces.push(p);
    });
    state.pieces.forEach((p) => {
      createPieceEl(p);
      $('purse').appendChild(p.el);
    });
    $('price').textContent = money(r.price);
    $('price').classList.remove('pop');
    void $('price').offsetWidth;
    $('price').classList.add('pop');
    $('purseOuter').classList.remove('shake');
    state.roundAcc = 0; // ポーズ前までにこの会計でかかった秒数
    state.roundStart = performance.now();
    render();
    // 中身メモまで描いてから、残りの高さに小銭入れを合わせる
    fitPurse();
    layoutPurse();
    fitButtons();
  }

  /**
   * 小銭入れの大きさを、画面に残っている高さにぴったり合わせる（プレイ画面がスクロールしないように）。
   * 背の低い画面では横長にして、幅を確保する
   */
  function fitPurse() {
    if (!state.cur || $('screenGame').hidden) return;
    const outer = $('purseOuter');
    const card = outer.parentElement;
    outer.style.height = '0px';
    outer.style.width = '0px';
    const cs = getComputedStyle(card);
    const maxW = Math.min(card.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight), 340);
    // 小銭入れを 0 にしたときの、プレイ画面の下端（画面は固定なので scrollHeight ではなく実際の位置で測る）
    const bottom = card.getBoundingClientRect().bottom + window.scrollY;
    // 高さ 0 でも内側の余白（padding）ぶんは場所を取っているので、その分を足し戻す
    const ocs = getComputedStyle(outer);
    const padV = parseFloat(ocs.paddingTop) + parseFloat(ocs.paddingBottom);
    const avail = Math.max(150, window.innerHeight - bottom - 16 + padV); // 16 = カードの下の余白
    const w = Math.min(maxW, avail / 0.72); // 背が低いときは横長（縦:横 = 0.72）まで広げる
    const h = Math.min(avail, w * 1.06);
    outer.style.width = Math.round(w) + 'px';
    outer.style.height = Math.round(h) + 'px';
    // 文字の折り返しなどで、まだはみ出していたらその分だけ縮める
    const over = card.getBoundingClientRect().bottom + window.scrollY + 16 - window.innerHeight;
    if (over > 0) {
      const h2 = Math.max(140, h - over);
      outer.style.height = Math.round(h2) + 'px';
      outer.style.width = Math.round(Math.min(w, h2 / 0.72)) + 'px';
    }
  }

  function layoutPurse() {
    const box = $('purse');
    const W = box.clientWidth, H = box.clientHeight;
    const list = state.pieces.filter((p) => p.where === 'purse' && isCoin(p) && p !== (drag && drag.lifted && drag.p));
    list.forEach((p) => {
      const d = diameter(p);
      p._d = d;
      p._cx = clamp(p.x * W, d / 2, W - d / 2);
      p._cy = clamp(p.y * H, d / 2, H - d / 2);
    });
    list.forEach((p) => {
      // 上に重なっている硬貨の数だけ暗く（下にあるほど見えにくい）
      let over = 0;
      list.forEach((q) => {
        if (q.z > p.z && Math.hypot(q._cx - p._cx, q._cy - p._cy) < (q._d + p._d) * 0.46) over++;
      });
      const el = p.el;
      el.style.width = el.style.height = p._d + 'px';
      el.style.left = p._cx - p._d / 2 + 'px';
      el.style.top = p._cy - p._d / 2 + 'px';
      el.style.zIndex = p.z;
      el.style.setProperty('--rot', p.rot + 'deg');
      el.style.setProperty('--shade', Math.max(0.55, 1 - over * 0.13));
      el.style.setProperty('--t', (THICK_MM[state.code][state.cur.denoms[p.i].v] * pxPerMm()).toFixed(1) + 'px');
    });
  }

  function render() {
    const cur = state.cur;
    const r = state.rounds[state.index];
    $('hudRound').textContent = state.index + 1 + '/' + C.ROUNDS;
    $('hudScore').textContent = state.score;
    $('hudPerfect').textContent = state.perfect;

    state.tray = C.zeros(cur);
    const remain = C.zeros(cur);
    state.pieces.forEach((p) => (p.where === 'machine' ? state.tray : remain)[p.i]++);

    layoutPurse();
    $('walletCoins').textContent = C.coinCount(remain, cur);
    $('walletSum').textContent = money(C.total(remain, cur));
    // 中身メモ
    const memo = [];
    for (let i = cur.denoms.length - 1; i >= 0; i--) {
      if (remain[i]) memo.push('<span class="chip"><img src="' + ART.moneyImage(cur.code, cur.denoms[i].v) + '" alt="">' + (cur.code === 'JPY' ? money(cur.denoms[i].v) : cur.denoms[i].label) + ' ×' + remain[i] + '</span>');
    }
    $('memo').innerHTML = '<small>' + t('memo') + '</small>' + (memo.join('') || t('empty'));

    // 投入したお金
    const ins = $('inserted');
    ins.innerHTML = '';
    state.pieces.filter((p) => p.where === 'machine').forEach((p) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'ins-coin';
      b.innerHTML = '<img src="' + ART.moneyImage(cur.code, cur.denoms[p.i].v, p.face) + '" alt="">';
      b.title = t('returnOne', { name: I.coinName(cur, cur.denoms[p.i].v, cur.denoms[p.i].name) });
      b.addEventListener('click', () => returnPieces([p]));
      ins.appendChild(b);
    });

    const paid = C.total(state.tray, cur);
    $('paidSum').textContent = money(paid);
    const st = $('status');
    if (paid === 0) {
      st.textContent = t('stInsert');
      st.className = 'lcd-row msg';
    } else if (paid < r.price) {
      st.textContent = t('stShort', { v: money(r.price - paid) });
      st.className = 'lcd-row msg short';
    } else if (paid === r.price) {
      st.textContent = t('stExact');
      st.className = 'lcd-row msg ok';
    } else {
      st.textContent = t('stChange', { v: money(paid - r.price) });
      st.className = 'lcd-row msg ok';
    }
    $('btnPay').disabled = paid < r.price;
    $('btnReturn').disabled = paid === 0;
  }

  // ---- ドラッグ操作 ----
  function onDown(e, p) {
    if (drag || e.button > 0) return;
    e.preventDefault();
    const rect = p.el.getBoundingClientRect();
    drag = { p, startX: e.clientX, startY: e.clientY, offX: e.clientX - rect.left, offY: e.clientY - rect.top, w: rect.width, h: rect.height, lifted: false, pid: e.pointerId };
    // 要素を body へ移すとポインターキャプチャが外れるので window で追跡する
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  }

  function lift() {
    const p = drag.p;
    drag.lifted = true;
    document.body.appendChild(p.el);
    p.el.classList.add('dragging');
    p.el.style.width = drag.w + 'px';
    p.el.style.height = drag.h + 'px';
    p.el.style.zIndex = 1000;
    S.pickup(state.code, state.cur.denoms[p.i].v);
    layoutPurse(); // 持ち上げたことで下の硬貨が見えるように陰を更新
  }

  function overSlot(x, y, el) {
    const r = el.getBoundingClientRect();
    const pad = 22;
    return x > r.left - pad && x < r.right + pad && y > r.top - pad && y < r.bottom + pad;
  }

  function onMove(e) {
    if (!drag || e.pointerId !== drag.pid) return;
    if (!drag.lifted) {
      if (Math.hypot(e.clientX - drag.startX, e.clientY - drag.startY) < 5) return;
      lift();
    }
    const el = drag.p.el;
    el.style.left = e.clientX - drag.offX + 'px';
    el.style.top = e.clientY - drag.offY + 'px';
    $('coinSlot').classList.toggle('hot', overSlot(e.clientX, e.clientY, $('coinSlot')));
  }

  function onUp(e) {
    if (!drag || e.pointerId !== drag.pid) return;
    const { p } = drag;
    const el = p.el;
    window.removeEventListener('pointermove', onMove);
    window.removeEventListener('pointerup', onUp);
    window.removeEventListener('pointercancel', onUp);
    $('coinSlot').classList.remove('hot');
    const wasLifted = drag.lifted;
    drag = null;
    if (!wasLifted) {
      // タップだけ: 少し揺らしてヒント
      el.classList.remove('nudge');
      void el.offsetWidth;
      el.classList.add('nudge');
      S.money(state.code, state.cur.denoms[p.i].v, 0, true);
      toast(t('dragHint'));
      return;
    }
    el.classList.remove('dragging');
    const x = e.clientX, y = e.clientY;
    if (overSlot(x, y, $('coinSlot'))) return insert(p, $('coinSlot'));
    {
      const box = $('purse').getBoundingClientRect();
      if (x > box.left && x < box.right && y > box.top && y < box.bottom) {
        // 小銭入れの中に置き直す（いちばん上に乗る）
        const er = el.getBoundingClientRect();
        p.x = (er.left + er.width / 2 - box.left) / box.width;
        p.y = (er.top + er.height / 2 - box.top) / box.height;
        p.x = clamp(p.x, 0, 1);
        p.y = clamp(p.y, 0, 1);
        p.z = ++zTop;
        el.style.left = el.style.top = '';
        $('purse').appendChild(el);
        S.drop(state.code, state.cur.denoms[p.i].v);
        render();
        return;
      }
    }
    flyBack(p);
  }
  // 元の場所へ戻す
  function flyBack(p) {
    const el = p.el;
    el.style.left = el.style.top = el.style.width = el.style.height = '';
    $('purse').appendChild(el);
    S.drop(state.code, state.cur.denoms[p.i].v);
    render();
  }

  function insert(p, slot) {
    const el = p.el;
    const r = slot.querySelector('.slit').getBoundingClientRect();
    const er = el.getBoundingClientRect();
    el.classList.add('inserting');
    el.style.left = r.left + r.width / 2 - er.width / 2 + 'px';
    el.style.top = r.top + r.height / 2 - er.height / 2 + 'px';
    slot.classList.add('eat');
    setTimeout(() => slot.classList.remove('eat'), 400);
    p.where = 'machine';
    S.insert(state.code, state.cur.denoms[p.i].v);
    // がま口の硬貨を全部入れたら即アウト
    if (!state.pieces.some((q) => q.where === 'purse')) {
      setTimeout(() => { S.reject(); pay(true); }, 350);
    }
    setTimeout(() => {
      el.remove();
      el.classList.remove('inserting');
      el.style.left = el.style.top = el.style.width = el.style.height = '';
    }, 260);
    render();
  }

  // 投入したお金を財布に戻す（硬貨は山の上に落ちる）
  function returnPieces(list) {
    list.forEach((p, k) => {
      p.where = 'purse';
      scatter(p, 0.2);
      p.z = ++zTop;
      setFace(p, Math.random() < 0.5 ? 'a' : 'b');
      $('purse').appendChild(p.el);
      p.el.classList.remove('fall');
      void p.el.offsetWidth;
      p.el.classList.add('fall');
      S.money(state.code, state.cur.denoms[p.i].v, 0.15 + k * 0.07);
    });
    if (list.length) S.returnCoins();
    render();
  }

  function shakePurse() {
    const coins = state.pieces.filter((p) => p.where === 'purse' && isCoin(p));
    const order = coins.map((p) => ({ p, k: Math.random() })).sort((a, b) => a.k - b.k);
    order.forEach(({ p }) => {
      // 振ったら小銭入れ全体に散らばる（真ん中に集めない）。下に埋もれた硬貨も見つけやすくなる
      p.x = 0.1 + Math.random() * 0.8;
      p.y = 0.12 + Math.random() * 0.76;
      p.rot = Math.floor(Math.random() * 360);
      p.z = ++zTop;
      // 振ると裏返る硬貨もある
      if (Math.random() < 0.5) setFace(p, p.face === 'a' ? 'b' : 'a');
    });
    const outer = $('purseOuter');
    outer.classList.remove('shake');
    void outer.offsetWidth;
    outer.classList.add('shake');
    $('purse').classList.add('moving');
    setTimeout(() => $('purse').classList.remove('moving'), 500);
    S.shake(state.code, coins.map((p) => state.cur.denoms[p.i].v));
    render();
  }

  function setFace(p, face) {
    p.face = face;
    p.el.querySelector('img').src = ART.moneyImage(state.code, state.cur.denoms[p.i].v, face);
  }

  let toastTimer = null;
  function toast(msg) {
    const t = $('toast');
    t.textContent = msg;
    t.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (t.hidden = true), 1600);
  }

  // 会計を終える。out=true は「がま口の硬貨を全部入れた」ときの即アウト
  function pay(out) {
    if (!$('modal').hidden || state.paused) return;
    const cur = state.cur;
    const r = state.rounds[state.index];
    let res = C.settle(state.wallet, state.tray, r.price, cur);
    if (!res && out !== true) return;
    // 全部入れたら即アウト（お金が足りていてもいなくても）
    if (out === true) {
      const before = C.coinCount(state.wallet, cur);
      res = { paid: C.total(state.tray, cur), change: C.zeros(cur), changeAmount: 0, after: state.wallet.slice(), coinsBefore: before, coinsAfter: before };
    }
    const rule = out === true ? 'all' : C.violation(state.wallet, state.tray, res.change);
    const best = r.best;
    // アウトとムダ払いは「減らした枚数 0」（悪い払い方でマイナスならそのまま）、パーフェクトにはならない
    const actual = res.coinsBefore - res.coinsAfter;
    const gained = rule ? Math.min(0, actual) : actual;
    const isPerfect = !rule && res.coinsAfter <= best.coinsAfter;
    state.score += gained;
    if (isPerfect) state.perfect++;
    // この会計にかかった時間（結果表示中は数えない）
    const sec = (state.roundAcc || 0) + (state.roundStart ? (performance.now() - state.roundStart) / 1000 : 0);
    state.roundAcc = 0;
    state.elapsed += sec;
    state.roundStart = null;
    updateClock();
    state.history.push({ price: r.price, before: res.coinsBefore, after: res.coinsBefore - gained, best: best.coinsAfter, perfect: isPerfect, sec, rule });
    state.lastRound = { gained, isPerfect, sec };

    const red = $('mReduced');
    if (rule) {
      red.innerHTML = '<span class="num">' + (gained < 0 ? -gained : 0) + '</span><span class="unit">' + t(gained < 0 ? 'redDown' : 'redSame') + '</span>';
      red.className = 'reduced down';
    } else if (gained > 0) {
      red.innerHTML = '<span class="num">' + gained + '</span><span class="unit">' + t('redUp') + '</span>';
      red.className = 'reduced up';
    } else if (gained === 0) {
      red.innerHTML = '<span class="num">±0</span><span class="unit">' + t('redSame') + '</span>';
      red.className = 'reduced same';
    } else {
      red.innerHTML = '<span class="num">' + -gained + '</span><span class="unit">' + t('redDown') + '</span>';
      red.className = 'reduced down';
    }
    const v = $('verdict');
    if (rule === 'all') {
      v.innerHTML = '<span class="big">' + t('vOut') + '</span><span>' + t('vOutSub') + '</span>';
      v.className = 'verdict out';
    } else if (rule === 'waste') {
      const back = [];
      cur.denoms.forEach((d, i) => { if (state.tray[i] > 0 && res.change[i] > 0) back.push(I.coinName(cur, d.v, d.name)); });
      v.innerHTML = '<span class="big">' + t('vWaste') + '</span><span>' + t('vWasteSub', { list: back.join(t('wasteSep')) }) + '</span>';
      v.className = 'verdict out';
    } else if (isPerfect) {
      v.innerHTML = '<span class="big">' + t('vPerfect') + '</span><span>' + t('vPerfectSub') + '</span>';
      v.className = 'verdict perfect';
    } else if (gained > 0) {
      v.innerHTML = '<span class="big">' + t('vGood') + '</span><span>' + t('vGoodSub', { n: res.coinsAfter - best.coinsAfter }) + '</span>';
      v.className = 'verdict good';
    } else {
      v.innerHTML = '<span class="big">' + t('vBad') + '</span><span>' + t('vBadSub', { n: best.coinsAfter }) + '</span>';
      v.className = 'verdict bad';
    }
    $('mPaid').textContent = money(res.paid);
    $('mChange').textContent = money(res.changeAmount);
    $('mChangeItems').replaceWith(Object.assign(moneyLine(cur, res.change), { id: 'mChangeItems' }));
    $('mBefore').textContent = t('coinsN', { n: res.coinsBefore });
    $('mAfter').textContent = t('coinsN', { n: res.coinsBefore - gained });
    $('mBest').textContent = t('coinsN', { n: best.coinsAfter });
    $('mBestWay').innerHTML = isPerfect
      ? ''
      : '<small>' + t('bestWay') + '</small><div>' + t('bestWayLine', { paid: money(best.paid), list: describe(cur, best.pay), change: money(best.changeAmount) }) + '</div>';
    const last = state.index + 1 >= C.ROUNDS;
    $('nextLabel').textContent = last ? t('nextLast') : t('next', { n: state.index + 2, total: C.ROUNDS });
    $('modal').hidden = false;
    $('btnNext').focus();

    // 効果音: レジ → お釣りがジャラジャラ → 判定
    S.register();
    const end = S.changeShower(state.code, res.change, cur.denoms);
    if (isPerfect) S.fanfare(end + 0.1);
    else if (gained <= 0) S.thud(end + 0.1);

    // パーフェクトでなければ、リワード広告で「この会計をやり直す」を案内する（アプリのみ）
    if (!isPerfect && A.canReward && state.redoUsed < REDO_MAX) offerRedo(Math.max(REDO_DELAY, end * 1000));
    else startAuto(AUTO_MS + Math.max(0, end - 0.5) * 1000);
  }

  // ---------- リワード広告のチート: パーフェクトにできなかった会計をやり直す ----------
  const redo = { active: false, busy: false, timer: null, tick: null, left: 0 };
  function offerRedo(delay) {
    closeRedo();
    $('nextBar').style.width = '0%';
    $('autoNote').textContent = '';
    redo.timer = setTimeout(showRedo, delay);
  }
  function showRedo() {
    if (state.paused) { redo.timer = setTimeout(showRedo, 500); return; }
    Object.assign(redo, { active: true, busy: false, left: REDO_WAIT });
    $('redoWatch').disabled = false;
    $('redoWatch').textContent = t('redoWatch');
    $('redoNote').textContent = t('redoNote', { n: REDO_MAX - state.redoUsed, max: REDO_MAX });
    $('redoSkip').textContent = t('redoSkip', { s: redo.left });
    $('redo').hidden = false;
    redo.tick = setInterval(() => {
      if (redo.busy || state.paused) return;
      redo.left--;
      $('redoSkip').textContent = t('redoSkip', { s: Math.max(0, redo.left) });
      if (redo.left <= 0) skipRedo();
    }, 1000);
  }
  function closeRedo() {
    clearTimeout(redo.timer);
    clearInterval(redo.tick);
    redo.timer = redo.tick = null;
    redo.active = false;
    $('redo').hidden = true;
  }
  // 案内を閉じて、いつもどおり次の会計へ進む
  function skipRedo() {
    closeRedo();
    if (!$('modal').hidden) startAuto(3000);
  }
  async function watchRedo() {
    if (!redo.active || redo.busy) return;
    redo.busy = true;
    $('redoWatch').disabled = true;
    $('redoWatch').textContent = t('redoLoading');
    const result = await A.showRewarded();
    if (!redo.active) return;
    if (result === 'unavailable') {
      $('redoNote').textContent = t('redoFail');
      setTimeout(skipRedo, 2000);
      return;
    }
    if (result !== 'rewarded') return skipRedo();
    // この会計の成績（減らした枚数・時間）を取り消して、同じ値段・同じ山でもう一度
    closeRedo();
    const last = state.lastRound;
    state.score -= last.gained;
    if (last.isPerfect) state.perfect--;
    state.elapsed -= last.sec;
    state.history.pop();
    state.redoUsed++;
    $('modal').hidden = true;
    startRound();
  }

  function startAuto(ms) {
    stopAuto();
    const bar = $('nextBar');
    bar.style.transition = 'none';
    bar.style.width = '0%';
    void bar.offsetWidth;
    bar.style.transition = 'width ' + ms + 'ms linear';
    bar.style.width = '100%';
    $('autoNote').textContent = t('autoNote');
    autoTimer = setTimeout(next, ms);
  }
  function stopAuto() {
    if (autoTimer) {
      clearTimeout(autoTimer);
      autoTimer = null;
      const bar = $('nextBar');
      bar.style.transition = 'none';
      bar.style.width = '0%';
      $('autoNote').textContent = t('paused');
    }
  }

  function next() {
    stopAuto();
    closeRedo();
    $('modal').hidden = true;
    state.index++;
    if (state.index >= C.ROUNDS) return finish();
    startRound();
  }

  // ---------- 時間 ----------
  function fmtTime(sec) {
    sec = Math.floor(sec);
    const m = Math.floor(sec / 60), s = sec % 60;
    return m + ':' + String(s).padStart(2, '0');
  }
  function currentElapsed() {
    return state.elapsed + (state.roundAcc || 0) + (state.roundStart ? (performance.now() - state.roundStart) / 1000 : 0);
  }
  function updateClock() {
    $('hudTime').textContent = fmtTime(currentElapsed());
  }
  setInterval(() => { if (state.cur && !$('screenGame').hidden) updateClock(); }, 250);

  /**
   * 総合評価（1000 点満点）
   *  硬貨 600: 減らした枚数 ÷ 最大で減らせた枚数
   *  パーフェクト 200: 1 問 10 点
   *  スピード 200: 1 問平均 10 秒以内で満点、60 秒で 0 点。適当に急いでも稼げないよう硬貨の達成率を掛ける
   */
  function evaluate(maxScore) {
    const ratio = maxScore ? Math.max(0, state.score) / maxScore : 0;
    const coins = Math.round(600 * Math.min(1, ratio));
    const perfect = state.perfect * 10;
    const avg = state.elapsed / C.ROUNDS;
    const speedFactor = Math.max(0, Math.min(1, (60 - avg) / 50));
    const speed = Math.round(200 * speedFactor * Math.min(1, ratio));
    return { coins, perfect, speed, total: coins + perfect + speed, ratio, avg };
  }

  function finish() {
    state.adDue = true; // 1 ゲームを遊び終えた: 結果画面から次へ進むときに全画面広告を 1 回出してよい
    const maxScore = state.rounds.reduce((s, r) => s + (C.coinCount(r.wallet, state.cur) - r.best.coinsAfter), 0);
    const ev = evaluate(maxScore);
    state.eval = ev;
    $('endTotal').textContent = ev.total;
    $('bdCoins').textContent = ev.coins;
    $('bdCoinsSub').textContent = t('bdCoinsSub', { n: state.score, max: maxScore });
    $('bdPerfect').textContent = ev.perfect;
    $('bdPerfectSub').textContent = t('bdPerfectSub', { n: state.perfect, total: C.ROUNDS });
    $('bdSpeed').textContent = ev.speed;
    $('bdSpeedSub').textContent = t('bdSpeedSub', { time: fmtTime(state.elapsed), avg: ev.avg.toFixed(1) });
    $('endSub').textContent = t('endSub', { n: state.score }) + (state.redoUsed ? t('redoUsed', { n: state.redoUsed }) : '');
    const tot = ev.total;
    const r = tot >= 900 ? 'S' : tot >= 750 ? 'A' : tot >= 600 ? 'B' : tot >= 400 ? 'C' : 'D';
    const rank = [r, t('rank' + r)];
    state.rankLetter = r;
    $('endRank').innerHTML = '<span class="rank-badge r' + rank[0] + '">' + rank[0] + '</span>' + rank[1];
    $('endCode').textContent = state.seed;
    $('endCur').textContent = t('version', { cur: t('cur' + state.code) });
    updateShareLinks();

    const key = 'otsuri-best-' + state.code;
    const prev = load(key);
    if (!prev || !prev.total || ev.total > prev.total) save(key, { total: ev.total, score: state.score, perfect: state.perfect, time: Math.round(state.elapsed) });

    const tbl = $('history');
    tbl.innerHTML = '<tr><th>' + ['thNo', 'thPrice', 'thBefore', 'thAfter', 'thBest', 'thTime'].map((k) => t(k)).join('</th><th>') + '</th><th></th></tr>' +
      state.history.map((h, i) => '<tr class="' + (h.perfect ? 'p' : h.rule ? 'ng' : '') + '"><td>' + (i + 1) + '</td><td>' + money(h.price) + '</td><td>' + h.before + '</td><td>' + h.after + '</td><td>' + h.best + '</td><td>' + t('sec', { n: h.sec.toFixed(1) }) + '</td><td>' + (h.perfect ? '★' : h.rule === 'all' ? t('markOut') : h.rule ? t('markNg') : '') + '</td></tr>').join('');
    show('screenEnd');
  }

  function renderRecords() {
    const parts = ['JPY', 'USD'].map((code) => {
      const r = load('otsuri-best-' + code);
      if (!r) return null;
      const cur = t('cur' + code);
      return r.total != null
        ? t('record', { cur, total: r.total, n: r.score, p: r.perfect, time: fmtTime(r.time || 0) })
        : t('recordOld', { cur, n: r.score });
    }).filter(Boolean);
    $('records').innerHTML = parts.join('<br>');
  }

  // ---------- シェア ----------
  // シェアするのは Web 版ゲームの URL（Web 版・アプリとも）。同じ問題で遊べるよう通貨とチャレンジコードを付ける
  function shareUrl() {
    const u = new URL(SHARE_URL);
    u.searchParams.set('cur', state.code);
    u.searchParams.set('code', state.seed);
    return u.toString();
  }
  function shareText() {
    // 絵文字は 1 文字が 2 単位のもの（🟩🟨）と 1 単位のもの（⬜）があるので、配列のまま 10 個ずつに分ける
    const marks = state.history.map((h) => (h.perfect ? '🟩' : h.after < h.before ? '🟨' : '⬜'));
    return t('shareText', { cur: t('cur' + state.code), total: state.eval.total, n: state.score, p: state.perfect, rounds: C.ROUNDS, time: fmtTime(state.elapsed), code: state.seed, redo: state.redoUsed ? t('shareRedo', { n: state.redoUsed }) : '' }) +
      '\n' + marks.slice(0, 10).join('') + '\n' + marks.slice(10).join('') + '\n' + SHARE_TAG;
  }
  function updateShareLinks() {
    const text = shareText(), url = shareUrl();
    $('btnShareX').href = 'https://twitter.com/intent/tweet?text=' + encodeURIComponent(text) + '&url=' + encodeURIComponent(url);
    $('btnShareLine').href = 'https://line.me/R/msg/text/?' + encodeURIComponent(text + '\n' + url);
    $('btnShareNative').hidden = !(plugin('Share') || navigator.share);
  }

  // ---------- イベント ----------
  // ---------- 全画面広告(アプリのみ) ----------
  // AdMob の「コンテンツよりも広告が多い」の指摘を受けて、1 ゲーム（20 問）を遊び終えたあとの区切りでだけ出す:
  // 結果画面から「再挑戦」「トップへ」に進むときに 1 回。前回から 3 分たっていなければ出さない。
  // プレイ開始・遊び方・ポーズからの再開・ポーズからトップへでは出さない
  const INTERSTITIAL_GAP_MS = 3 * 60 * 1000;
  let adBusy = false;
  let lastInterstitial = 0;
  async function withInterstitial(next) {
    if (adBusy) return;
    const due = state.adDue && Date.now() - lastInterstitial >= INTERSTITIAL_GAP_MS;
    state.adDue = false;
    if (A.available && due) {
      lastInterstitial = Date.now();
      adBusy = true;
      $('pauseMenu').hidden = true;
      await A.showInterstitial(3000);
      adBusy = false;
    }
    next();
  }
  function goHome() {
    closeRedo();
    stopAuto();
    $('modal').hidden = true;
    $('pauseMenu').hidden = true;
    state.paused = false;
    renderRecords();
    show('screenStart');
  }
  document.querySelectorAll('[data-cur]').forEach((b) =>
    b.addEventListener('click', () => {
      S.unlock();
      BGM.start();
      const seed = $('seedInput').value.trim().toUpperCase();
      startGame(b.dataset.cur, seed);
    })
  );

  // ---------- ポーズ（戻るボタン・別アプリへの切り替え） ----------
  function inGame() { return !$('screenGame').hidden; }
  function pauseGame() {
    if (!inGame() || state.paused) return;
    state.paused = true;
    if (state.roundStart) { state.roundAcc = (state.roundAcc || 0) + (performance.now() - state.roundStart) / 1000; state.roundStart = null; }
    if (autoTimer) { stopAuto(); state.resumeAuto = true; }
    updateClock();
    $('pauseMenu').hidden = false;
    updateBanner();
  }
  function resumeGame() {
    state.paused = false;
    $('pauseMenu').hidden = true;
    if ($('modal').hidden) state.roundStart = performance.now();
    else if (state.resumeAuto && !redo.active && !redo.timer) startAuto(3000);
    state.resumeAuto = false;
    updateBanner();
  }
  $('pauseResume').addEventListener('click', resumeGame);
  $('pauseHome').addEventListener('click', goHome);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) {
      if (NATIVE) pauseGame();
      try { const c = S.context(); if (c) c.suspend(); } catch (e) { /* ignore */ }
    } else if (!A.showing) {
      try { const c = S.context(); if (c) c.resume(); } catch (e) { /* ignore */ }
    }
  });
  // Android の戻るボタン: プレイ中はポーズ（ポーズ中なら再開）、遊び方はトップへ、トップ・結果画面ではアプリを閉じる
  if (plugin('App')) {
    plugin('App').addListener('backButton', () => {
      if (adBusy) return;
      if (inGame()) { if (state.paused) resumeGame(); else pauseGame(); }
      else if (!$('screenHowto').hidden) goHome();
      else plugin('App').exitApp();
    });
  }

  // ---------- バナー広告: 結果画面だけ（中身の少ないトップ・遊び方・ポーズには出さない） ----------
  function updateBanner() {
    const want = !$('screenEnd').hidden;
    A.setBanner(want);
    document.body.classList.toggle('has-banner', A.available && want);
  }
  $('redoWatch').addEventListener('click', watchRedo);
  $('redoSkip').addEventListener('click', skipRedo);
  $('btnPay').addEventListener('click', () => pay());
  $('btnReturn').addEventListener('click', () => returnPieces(state.pieces.filter((p) => p.where === 'machine')));
  $('btnShake').addEventListener('click', shakePurse);
  window.addEventListener('resize', () => { if (state.cur && !$('screenGame').hidden) { fitPurse(); layoutPurse(); } });
  $('btnNext').addEventListener('click', (e) => { e.stopPropagation(); next(); });
  document.querySelector('#modal .modal-box').addEventListener('pointerdown', (e) => { if (!e.target.closest('#btnNext') && !e.target.closest('#redo')) stopAuto(); });
  document.addEventListener('keydown', (e) => {
    if ($('modal').hidden) return;
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); next(); }
  });
  const soundBtn = $('btnSound');
  const syncSound = () => { soundBtn.textContent = S.isMuted() ? '🔇' : '🔊'; soundBtn.classList.toggle('off', S.isMuted()); };
  soundBtn.addEventListener('click', () => { S.setMuted(!S.isMuted()); syncSound(); });
  syncSound();
  const bgmBtn = $('btnBgm');
  const syncBgm = () => bgmBtn.classList.toggle('off', !BGM.isOn());
  bgmBtn.addEventListener('click', () => { S.unlock(); BGM.setOn(!BGM.isOn()); syncBgm(); });
  syncBgm();
  $('btnHowto').addEventListener('click', () => { show('screenHowto'); });
  $('btnHowtoBack').addEventListener('click', goHome);

  // トップと遊び方の絵: 本物の硬貨画像で小銭の山を作る
  document.querySelectorAll('img[data-coin]').forEach((img) => {
    const [code, v] = img.dataset.coin.split('-');
    img.src = ART.moneyImage(code, +v);
  });
  function decoPile(box, list, spread) {
    list.forEach(([code, v, x, y, size, rot]) => {
      const img = document.createElement('img');
      img.src = ART.moneyImage(code, v);
      img.alt = '';
      img.style.cssText = 'left:' + x + '%;top:' + y + '%;width:' + size + '%;transform:translate(-50%,-50%) rotate(' + rot + 'deg)';
      box.appendChild(img);
    });
  }
  decoPile($('heroPile'), [
    ['JPY', 100, 30, 62, 29.4, 20], ['JPY', 1, 52, 70, 26, 80], ['JPY', 10, 70, 58, 30.6, -30], ['JPY', 5, 44, 48, 28.6, 140],
    ['JPY', 50, 24, 38, 27.3, 200], ['JPY', 1, 62, 34, 26, 10], ['JPY', 500, 50, 60, 34.5, -12], ['JPY', 10, 34, 74, 30.6, 60], ['JPY', 1, 76, 76, 26, 300],
  ]);
  decoPile($('howPile'), [['JPY', 10, 36, 56, 45.9, 30], ['JPY', 1, 62, 46, 39.0, 100], ['JPY', 100, 48, 40, 44.1, -20], ['JPY', 50, 66, 66, 41.0, 10]]);
  $('btnRetry').addEventListener('click', () => withInterstitial(() => startGame(state.code, state.seed)));
  $('btnHome').addEventListener('click', () => withInterstitial(goHome));
  $('btnShare').addEventListener('click', () => {
    const text = shareText() + '\n' + shareUrl();
    const done = () => { $('copyLabel').textContent = t('copied'); setTimeout(() => ($('copyLabel').textContent = t('copy')), 1500); };
    if (navigator.clipboard) navigator.clipboard.writeText(text).then(done, () => prompt(t('copyPrompt'), text));
    else prompt(t('copyPrompt'), text);
  });
  $('btnShareNative').addEventListener('click', () => {
    // アプリでは Android の共有メニュー（@capacitor/share）、Web 版では端末の共有機能
    const data = { title: t('appTitle'), text: shareText(), url: shareUrl() };
    if (plugin('Share')) plugin('Share').share(Object.assign({ dialogTitle: t('share') }, data)).catch(() => {});
    else if (navigator.share) navigator.share(data).catch(() => {});
  });
  // 言語切り替え
  // 15 言語のメニュー（その言語での名前で並べる）
  const langSel = $('langSel');
  I.list().forEach(([code, name]) => langSel.add(new Option(name, code)));
  const syncLang = () => (langSel.value = I.lang());
  langSel.addEventListener('change', () => {
    I.setLang(langSel.value);
    syncLang();
    syncPrivacy();
    setTimeout(fitButtons, 0);
    try {
      const u = new URL(location.href);
      u.searchParams.set('lang', I.lang());
      history.replaceState(null, '', u);
    } catch (e) { /* ignore */ }
    renderRecords();
    $('inserted').dataset.empty = t('insertedEmpty');
    if (state.cur && !$('screenGame').hidden) { $('price').textContent = money(state.rounds[state.index].price); fitPurse(); render(); }
    if (!$('screenEnd').hidden) finish();
  });
  // トップ画面の下に、バージョン(アプリ版)・プライバシーポリシー・広告の設定(EU など)を出す
  if (window.APP_VERSION && window.APP_VERSION !== 'dev') $('buildInfo').textContent = window.APP_VERSION;
  A.initDone.then(() => { if (A.privacyOptionsRequired) $('adPrivacy').hidden = false; updateBanner(); });
  $('adPrivacyLink').addEventListener('click', (e) => { e.preventDefault(); A.showPrivacyOptions(); });
  // 釣銭機のボタン（返却・精算）の文字が入りきらない言語では、1 行のまま小さくする
  function fitButtons() {
    document.querySelectorAll('.mbtn').forEach((b) => {
      b.style.fontSize = '';
      if (!b.offsetParent) return;
      let s = parseFloat(getComputedStyle(b).fontSize);
      while (b.scrollWidth > b.clientWidth && s > 9) { s -= 0.5; b.style.fontSize = s + 'px'; }
    });
  }
  window.addEventListener('resize', fitButtons);
  function syncPrivacy() { $('privacyLink').href = t('privacyUrl'); }
  I.apply();
  syncLang();
  fitButtons();
  syncPrivacy();
  updateBanner();
  $('inserted').dataset.empty = t('insertedEmpty');

  // URL の ?code= でチャレンジコードを受け取る
  const params = new URLSearchParams(location.search);
  if (params.get('code')) {
    $('seedInput').value = params.get('code').toUpperCase().slice(0, 16);
    document.querySelector('.seedbox').open = true;
  }
  renderRecords();
})();
