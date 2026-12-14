/*
 * トークデッキ本体
 *
 * 画面は URL の mode で切り替える。
 *   （指定なし）  単体プレビュー。操作卓とカードを1画面に出す
 *   ?mode=source  OBS のブラウザソース。カードだけを透過背景で出す
 *   ?mode=control OBS のカスタムブラウザドック。操作卓だけを出す
 *   ?mode=edit    デッキの編集。GitHub に反映する JSON を作る
 *
 * 質問データは decks/ の JSON を正本とし、ブラウザには保存しない。
 * ブラウザに残すのは配信中の状態（どの問いを出したか、音量、テーマ）だけ。
 */
(function () {
  "use strict";

  /* ------------------------------------------------------------
     効果音ファイル（任意）
     assets/se/ に音源を置いて "assets/se/roll.mp3" のように書くと、
     内蔵の合成音の代わりにそのファイルが鳴る。空なら合成音。
     ------------------------------------------------------------ */
  var SE_FILE = { roll: "", decide: "" };

  var KEY = "talkdeck_state";
  var ACK = "talkdeck_ack";
  var FETCH_TIMEOUT_MS = 8000;
  var SOURCE_RETRY_MS = 15000;
  var S = window.DeckSchema;

  var params = new URLSearchParams(location.search);
  var raw = (params.get("mode") || "solo").toLowerCase();
  var MODE = raw === "source" || raw === "display" ? "source" : raw === "control" ? "control" : raw === "edit" ? "edit" : "solo";
  var REDUCED = !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  var bc = null;
  try { bc = new BroadcastChannel("talkdeck"); } catch (e) { bc = null; }

  function lsGet(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
  function lsSet(k, v) { try { localStorage.setItem(k, v); return true; } catch (e) { return false; } }
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined) n.textContent = text;
    return n;
  }
  function pad(n) { return String(n).padStart(2, "0"); }

  /* ============================================================
     デッキの読み込み
     ============================================================ */
  function DeckError(messages) {
    this.messages = messages;
  }

  function fetchJSON(path) {
    if (location.protocol === "file:") {
      return Promise.reject(new DeckError([
        "ファイルを直接開いた状態（file://）ではデッキを読み込めません。",
        "GitHub Pages の URL か、ローカルサーバー経由で開いてください（README 参照）。"
      ]));
    }
    var ctrl = typeof AbortController === "function" ? new AbortController() : null;
    var timer = setTimeout(function () { if (ctrl) ctrl.abort(); }, FETCH_TIMEOUT_MS);
    var url = path + (path.indexOf("?") < 0 ? "?" : "&") + "v=" + Date.now();
    return fetch(url, { cache: "no-store", signal: ctrl ? ctrl.signal : undefined })
      .then(function (r) {
        if (!r.ok) throw new DeckError([path + " を取得できません（HTTP " + r.status + "）"]);
        return r.json().catch(function () { throw new DeckError([path + " がJSONとして読めません"]); });
      }, function (err) {
        if (err instanceof DeckError) throw err;
        throw new DeckError([path + " を取得できません（" + (err && err.name === "AbortError" ? "時間切れ" : "通信エラー") + "）"]);
      })
      .then(function (v) { clearTimeout(timer); return v; }, function (e) { clearTimeout(timer); throw e; });
  }

  var CATALOG = null;
  var DECK = [], BYID = {}, GROUPS = [], SOURCES = [], POOL_SIZE = 0, FOOTER = "";
  var LOADED_KEY = "";

  function loadCatalog() {
    return fetchJSON("decks/index.json").then(function (x) {
      var e = S.validateIndex(x);
      if (e.length) throw new DeckError(e);
      CATALOG = x;
      FOOTER = x.footer || "";
      return x;
    });
  }

  function defaultDeckIds() {
    var ids = CATALOG.decks.filter(function (d) { return d.default; }).map(function (d) { return d.id; });
    return ids.length ? ids : [CATALOG.decks[0].id];
  }

  function sanitizeIds(ids) {
    if (!Array.isArray(ids)) return [];
    var known = CATALOG.decks.map(function (d) { return d.id; });
    return known.filter(function (id) { return ids.indexOf(id) >= 0; });
  }

  function loadDecks(ids, rev) {
    var key = ids.join(",") + "#" + (rev || 0);
    var entries = ids.map(function (id) {
      return CATALOG.decks.filter(function (d) { return d.id === id; })[0];
    });
    return Promise.all(entries.map(function (d) { return fetchJSON("decks/" + d.file); }))
      .then(function (decks) {
        var errs = [];
        decks.forEach(function (x, i) { errs = errs.concat(S.validateDeck(x, entries[i].id)); });
        if (!errs.length) errs = S.validateSet(decks);
        if (errs.length) throw new DeckError(errs);
        var list = [], byId = {}, groups = [], sources = [];
        decks.forEach(function (d) {
          d.questions.forEach(function (q) {
            var it = {
              id: q.id, s: q.s, g: q.g, c: q.c, w: q.w, p: q.p, q: q.q, d: q.d || "",
              badge: (d.badges && d.badges[q.s]) || "", deck: d.id, n: list.length + 1
            };
            list.push(it);
            byId[it.id] = it;
            if (it.w !== "締" && groups.indexOf(it.g) < 0) groups.push(it.g);
            if (sources.indexOf(it.s) < 0) sources.push(it.s);
          });
        });
        DECK = list; BYID = byId; GROUPS = groups; SOURCES = sources;
        POOL_SIZE = list.filter(function (x) { return x.w !== "締"; }).length;
        LOADED_KEY = key;
        return key;
      });
  }

  var THEMES = [["retro", "レトロ"], ["clear", "白"], ["night", "黒"], ["pastel", "パステル ピンク"], ["pastel-mint", "パステル ミント"], ["pastel-lavender", "パステル ラベンダー"], ["pastel-sky", "パステル そら"], ["pastel-peach", "パステル ピーチ"], ["gold", "ゴールド"], ["magazine", "雑誌"]];
  var THEME_IDS = THEMES.map(function (t) { return t[0]; });
  function themeOf(t) { return THEME_IDS.indexOf(t) >= 0 ? t : "retro"; }
  function setTheme(t) {
    var b = document.body;
    THEME_IDS.forEach(function (id) { b.classList.remove("t-" + id); });
    b.classList.remove("t-pastel");
    var id = themeOf(t);
    b.classList.add("t-" + id);
    // パステルの色違いは、共通の形（t-pastel）に色だけを上書きする
    if (id.indexOf("pastel-") === 0) b.classList.add("t-pastel");
  }

  /* ============================================================
     効果音
     ============================================================ */
  function makeAudio() {
    var ctx = null, on = true, vol = 0.6, theme = "clear", rollEl = null, decideEl = null;
    function ac() {
      if (!ctx) { try { ctx = new (window.AudioContext || window.webkitAudioContext)(); } catch (e) { return null; } }
      if (ctx.state === "suspended") { try { ctx.resume(); } catch (e) { /* 再開できない環境では無音 */ } }
      return ctx;
    }
    function clampVol() { return Math.max(0, Math.min(1, vol)); }
    function play(a) {
      if (!a) return false;
      try { a.currentTime = 0; a.volume = clampVol(); a.play(); return true; } catch (e) { return false; }
    }
    function env(node, peak, attack, decay, t) {
      var g = ctx.createGain();
      g.gain.setValueAtTime(0.0001, t);
      g.gain.exponentialRampToValueAtTime(Math.max(0.0002, peak * vol), t + attack);
      g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay);
      node.connect(g); g.connect(ctx.destination);
      return g;
    }
    function noise(dur) {
      var n = Math.floor(ctx.sampleRate * dur), buf = ctx.createBuffer(1, n, ctx.sampleRate), ch = buf.getChannelData(0);
      for (var i = 0; i < n; i++) ch[i] = (Math.random() * 2 - 1) * (1 - i / n);
      var src = ctx.createBufferSource(); src.buffer = buf;
      return src;
    }
    return {
      config: function (o, v, t) {
        if (typeof o === "boolean") on = o;
        if (typeof v === "number") vol = v;
        if (t) theme = t;
        if (rollEl) rollEl.volume = clampVol();
        if (decideEl) decideEl.volume = clampVol();
        if (on) ac();
      },
      rollStart: function () {
        if (!on) return;
        if (SE_FILE.roll) { if (!rollEl) rollEl = new Audio(SE_FILE.roll); play(rollEl); } else ac();
      },
      rollStop: function () { if (rollEl) { try { rollEl.pause(); rollEl.currentTime = 0; } catch (e) { /* 停止できなくても進行に影響しない */ } } },
      tick: function (prog) {
        if (!on || SE_FILE.roll) return;
        var c = ac(); if (!c) return;
        var t = c.currentTime, o = c.createOscillator();
        if (theme !== "night") {
          o.type = "sine"; o.frequency.setValueAtTime(1500 + prog * 500, t);
          env(o, 0.09, 0.001, 0.03, t); o.start(t); o.stop(t + 0.05);
        } else {
          o.type = "square"; o.frequency.setValueAtTime(880 + prog * 620, t);
          env(o, 0.10, 0.001, 0.035, t); o.start(t); o.stop(t + 0.06);
        }
      },
      decide: function () {
        if (!on) return;
        if (SE_FILE.decide) { if (!decideEl) decideEl = new Audio(SE_FILE.decide); if (play(decideEl)) return; }
        var c = ac(); if (!c) return;
        var t = c.currentTime + 0.01;
        if (theme !== "night") {
          [[1318.5, 0, 0.16], [1975.5, 0.07, 0.12], [2637, 0.07, 0.04]].forEach(function (v) {
            var o = c.createOscillator(); o.type = "sine"; o.frequency.setValueAtTime(v[0], t + v[1]);
            env(o, v[2], 0.005, 0.7, t + v[1]); o.start(t + v[1]); o.stop(t + v[1] + 0.8);
          });
          return;
        }
        var lo = c.createOscillator(); lo.type = "sine";
        lo.frequency.setValueAtTime(190, t); lo.frequency.exponentialRampToValueAtTime(58, t + 0.20);
        env(lo, 0.42, 0.004, 0.24, t); lo.start(t); lo.stop(t + 0.30);
        var sh = noise(0.16), hp = c.createBiquadFilter();
        hp.type = "highpass"; hp.frequency.setValueAtTime(2600, t);
        sh.connect(hp); env(hp, 0.16, 0.003, 0.14, t); sh.start(t); sh.stop(t + 0.18);
        [660, 990].forEach(function (f, i) {
          var o = c.createOscillator(); o.type = "sine"; o.frequency.setValueAtTime(f, t + 0.03);
          env(o, i ? 0.10 : 0.15, 0.006, 0.46, t + 0.03); o.start(t + 0.03); o.stop(t + 0.55);
        });
      }
    };
  }
  var audio = makeAudio();

  /* ============================================================
     表示側（カード）
     ============================================================ */
  function buildDisplay(root) {
    var stage = el("div", "stage"), card = el("div", "card");
    card.id = "card";
    var head = el("div", "head"), qEl = el("p", "q"), extra = el("div"), foot = el("div", "footline", FOOTER);
    head.id = "head"; qEl.id = "q"; extra.id = "extra";

    // レトロテーマ用の窓の部品（タイトルバー、メニュー、ステータスバー）
    var bar = el("div", "titlebar"), barText = el("span", "title-text", "質問");
    var ctrls = el("span", "title-ctrls");
    ["min", "max", "close"].forEach(function (k) { ctrls.appendChild(el("i", "wbtn wbtn-" + k)); });
    bar.appendChild(barText); bar.appendChild(ctrls);
    var menu = el("div", "menubar");
    ["ファイル(F)", "編集(E)", "表示(V)", "ヘルプ(H)"].forEach(function (m) { menu.appendChild(el("span", "", m)); });
    var body = el("div", "winbody");
    var status = el("div", "statusbar");
    var stSrc = el("span", "pane pane-src"), stFmt = el("span", "pane pane-fmt"), stLeft = el("span", "pane pane-left");
    status.appendChild(stSrc); status.appendChild(stFmt); status.appendChild(stLeft);

    body.appendChild(head); body.appendChild(qEl); body.appendChild(extra); body.appendChild(foot);
    card.appendChild(bar); card.appendChild(menu); card.appendChild(body); card.appendChild(status);
    stage.appendChild(card); root.appendChild(stage);

    function setStatus(src, fmt, left) {
      stSrc.textContent = src; stFmt.textContent = fmt; stLeft.textContent = left;
    }
    function leftText(st) {
      return typeof st.left === "number" ? "残り " + st.left + " 問" : "";
    }

    var lastStamp = null, token = 0;
    function chip(cls, txt) { head.appendChild(el("span", cls, txt)); }
    function paint(st) {
      var it = BYID[st.qid];
      if (!it) { card.classList.remove("on"); return; }
      foot.textContent = FOOTER;
      card.classList.remove("rolling");
      barText.textContent = "質問 - " + (it.w === "締" ? "締めの質問" : it.c);
      setStatus(it.badge || "標準の質問", it.p ? "★予想" : "", leftText(st));
      head.textContent = "";
      chip("cat", it.w === "締" ? "締めの質問" : it.c);
      if (it.badge) chip("src", it.badge);
      if (it.p) chip("badge", "★予想");
      qEl.className = "q"; qEl.textContent = it.q;
      extra.textContent = "";
    }
    function roll(st) {
      var me = ++token, t0 = performance.now(), dur = 1750, last = -1;
      var pool = DECK.filter(function (x) { return x.w !== "締"; });
      head.textContent = ""; extra.textContent = ""; qEl.className = "q rolling";
      card.classList.add("rolling");
      barText.textContent = "質問を選んでいます…";
      setStatus("", "", "");
      audio.rollStart();
      function frame(now) {
        if (me !== token) { audio.rollStop(); return; }
        var p = Math.min(1, (now - t0) / dur), e = 1 - Math.pow(1 - p, 3), step = Math.floor(e * 24);
        if (step !== last) {
          last = step;
          qEl.textContent = pool[Math.floor(Math.random() * pool.length)].q;
          audio.tick(e);
        }
        if (p < 1) requestAnimationFrame(frame);
        else { audio.rollStop(); paint(st); audio.decide(); }
      }
      requestAnimationFrame(frame);
    }
    function apply(st) {
      if (!st) { card.classList.remove("on"); return; }
      if (st.stamp === lastStamp) return;
      lastStamp = st.stamp;
      setTheme(st.theme);
      audio.config(st.se !== false, typeof st.vol === "number" ? st.vol : 0.6, themeOf(st.theme));
      if (st.cmd === "ping") { audio.decide(); return; }
      token++;
      if (st.idle) {
        card.classList.add("on"); card.classList.remove("rolling"); head.textContent = ""; extra.textContent = "";
        barText.textContent = "質問";
        setStatus("", "", "");
        qEl.className = "q idle";
        qEl.textContent = "「引く」を押すと、この位置に質問カードが出ます。OBSでは背景が透過され、このカードだけが画面中央に乗ります。";
        return;
      }
      if (!st.visible || !st.qid || !BYID[st.qid]) { card.classList.remove("on"); return; }
      card.classList.add("on");
      if (st.spin && !REDUCED) roll(st); else paint(st);
    }
    function hide() { token++; lastStamp = null; card.classList.remove("on"); }
    return { apply: apply, hide: hide };
  }

  /* ============================================================
     操作卓
     ============================================================ */
  function buildControl(root, sink, remote, display) {
    var wrap = el("div", "ctl");
    wrap.innerHTML =
      '<h1>トークデッキ 操作卓</h1>' +
      '<p class="link" id="link"><i></i><span>ブラウザソース未接続</span></p>' +
      '<div class="alert" id="alert" hidden></div>' +
      '<div class="now" id="now"></div>' +
      '<button class="big" id="spin">引く</button>' +
      '<div class="grid">' +
      '<button class="sub" id="vis">カードを出す</button>' +
      '<button class="sub" id="closer">締めの1問</button>' +
      '<button class="sub" id="undo" disabled>直前の1問を取り消す</button>' +
      '<button class="sub" id="reset">リセット</button>' +
      '</div>' +
      '<p class="cnt" id="cnt"></p>' +
      '<div class="sec"><p>デッキ</p><div class="chips" id="drow"></div>' +
      '<div class="chips dtools"><button class="chip" id="reload">最新のデッキを読み込む</button><span class="dsrc" id="dsrc"></span></div></div>' +
      '<div class="sec"><p>出題元</p><div class="chips" id="srow"></div></div>' +
      '<div class="sec"><p>重さ</p><div class="chips" id="wrow"></div></div>' +
      '<div class="sec"><p>ジャンル</p><div class="chips" id="grow"></div></div>' +
      '<div class="sec"><p>効果音</p><div class="chips">' +
      '<button class="chip on hot" id="setog">効果音オン</button>' +
      '<button class="chip" id="sping">テスト再生</button></div>' +
      '<div class="vol"><span>音量</span><input type="range" id="svol" min="0" max="100" value="60" aria-label="効果音の音量"><b id="svnum">60</b></div></div>' +
      '<div class="sec"><p>カードのテーマ</p><div class="chips" id="trow"></div></div>' +
      '<div class="sec"><p>今日出た問い</p><ul class="hist" id="hist"></ul></div>' +
      '<div class="sec"><div class="chips"><button class="chip" id="edit">デッキを編集</button></div></div>' +
      '<p class="keys">スペース＝引く　　H＝カードの表示切替</p>';
    root.appendChild(wrap);
    var $ = function (id) { return wrap.querySelector("#" + id); };

    var st = {
      stamp: "", qid: null, dig: false, visible: false, spin: false, idle: false, used: [],
      se: true, vol: 0.6, theme: "retro", cmd: "", decks: [], deckRev: 0
    };
    var used = {}, weights = { "軽": 1, "中": 1, "深": 1 }, groups = {}, srcOn = {}, guessOnly = false, seq = 0;
    var ready = false, failed = false;

    function showError(messages, kept) {
      var a = $("alert");
      a.hidden = false; a.textContent = "";
      a.appendChild(el("strong", "", kept
        ? "選んだデッキを読み込めなかったため、切り替えていません（今までのデッキで続けられます）。"
        : "デッキを読み込めませんでした。抽選は止めています。"));
      var ul = el("ul");
      messages.slice(0, 8).forEach(function (m) { ul.appendChild(el("li", "", m)); });
      if (messages.length > 8) ul.appendChild(el("li", "", "ほか " + (messages.length - 8) + " 件"));
      a.appendChild(ul);
      var b = el("button", "sub", "もう一度読み込む");
      b.addEventListener("click", function () { boot(); });
      a.appendChild(b);
    }
    function clearError() { failed = false; $("alert").hidden = true; $("alert").textContent = ""; }

    function usedCount() { return Object.keys(used).filter(function (id) { return BYID[id]; }).length; }
    function activeGroups() {
      var g = [];
      DECK.forEach(function (x) { if (x.w !== "締" && srcOn[x.s] && g.indexOf(x.g) < 0) g.push(x.g); });
      return g;
    }
    function pool() {
      return DECK.filter(function (x) {
        return x.w !== "締" && !used[x.id] && srcOn[x.s] && weights[x.w] && groups[x.g] && (!guessOnly || x.p);
      });
    }
    function push(spin, cmd) {
      seq++;
      st.stamp = Date.now() + "-" + seq;
      st.spin = !!spin; st.cmd = cmd || "";
      st.used = Object.keys(used);
      st.left = ready ? pool().length : null;
      sink(st);
      if (cmd !== "ping") paintNow();
    }
    function paintNow() {
      var it = st.qid ? BYID[st.qid] : null;
      var now = $("now"); now.textContent = "";
      if (it) {
        now.appendChild(el("div", "nmeta", "No." + pad(it.n) + "　" + it.s + "　" + it.c + "　重さ" + it.w + (it.p ? "　★予想" : "")));
        now.appendChild(el("div", "ntext", it.q));
        if (it.d) now.appendChild(el("div", "nnote", "深掘りの例：" + it.d));
      } else {
        now.appendChild(el("p", "nempty", !ready ? "デッキを読み込んでいます…" : (usedCount() ? "いまカードは出ていません。" : "まだ引いていません。")));
      }
      $("vis").textContent = st.visible ? "カードを隠す" : "カードを出す";
      $("vis").classList.toggle("live", st.visible);
      $("vis").disabled = !it;
      $("closer").disabled = !ready;
      $("undo").disabled = Object.keys(used).length === 0;
      var left = ready ? pool().length : 0;
      $("cnt").textContent = ready ? "残り " + left + " 問／全" + POOL_SIZE + "問　（済 " + usedCount() + "）" : "";
      $("spin").disabled = left === 0;
      $("spin").textContent = !ready ? (failed ? "停止中" : "読み込み中") : (left === 0 ? "該当なし" : "引く");
    }
    function addHist(it) {
      var li = el("li"), b = el("button");
      b.appendChild(el("b", "", pad(it.n)));
      b.appendChild(document.createTextNode(it.c + "　" + it.q.slice(0, 22) + "…"));
      b.addEventListener("click", function () {
        st.qid = it.id; st.dig = false; st.visible = true; st.idle = false; push(false);
      });
      li.appendChild(b);
      $("hist").prepend(li);
    }
    function renderHist() {
      $("hist").textContent = "";
      st.used.forEach(function (id) { if (BYID[id]) addHist(BYID[id]); });
    }
    function draw(list) {
      if (!list.length) return;
      var t = list[Math.floor(Math.random() * list.length)];
      used[t.id] = 1; st.qid = t.id; st.dig = false; st.visible = true; st.idle = false;
      addHist(t); push(true);
    }

    /* ---- フィルタ類（デッキが変わるたびに作り直す） ---- */
    function renderDecks() {
      var row = $("drow"); row.textContent = "";
      CATALOG.decks.forEach(function (d) {
        var on = st.decks.indexOf(d.id) >= 0;
        var b = el("button", "chip" + (on ? " on hot" : ""), d.title);
        b.addEventListener("click", function () {
          if (!ready) return;
          var next = st.decks.slice(), i = next.indexOf(d.id);
          if (i >= 0) { if (next.length === 1) return; next.splice(i, 1); } else next.push(d.id);
          next = CATALOG.decks.map(function (x) { return x.id; }).filter(function (id) { return next.indexOf(id) >= 0; });
          switchDecks(next, st.deckRev);
        });
        row.appendChild(b);
      });
      $("dsrc").textContent = ready ? DECK.length + "問を読み込み済み" : "";
    }
    function renderSources() {
      var row = $("srow"); row.textContent = "";
      SOURCES.forEach(function (sn) {
        if (srcOn[sn] === undefined) srcOn[sn] = 1;
        var b = el("button", "chip" + (srcOn[sn] ? " on hot" : ""), sn);
        b.addEventListener("click", function () {
          var n = SOURCES.filter(function (k) { return srcOn[k]; }).length;
          if (srcOn[sn]) { if (n === 1) return; srcOn[sn] = 0; b.classList.remove("on", "hot"); }
          else { srcOn[sn] = 1; b.classList.add("on", "hot"); }
          activeGroups().forEach(function (g) { if (!groups[g]) groups[g] = 1; });
          renderGroups(); paintNow();
        });
        row.appendChild(b);
      });
      if (!SOURCES.some(function (k) { return srcOn[k]; })) SOURCES.forEach(function (k) { srcOn[k] = 1; });
    }
    function renderGroups() {
      var row = $("grow"); row.textContent = "";
      activeGroups().forEach(function (g) {
        if (groups[g] === undefined) groups[g] = 1;
        var b = el("button", "chip" + (groups[g] ? " on" : ""), g);
        b.addEventListener("click", function () {
          var n = activeGroups().filter(function (k) { return groups[k]; }).length;
          if (groups[g]) { if (n === 1) return; groups[g] = 0; b.classList.remove("on"); }
          else { groups[g] = 1; b.classList.add("on"); }
          paintNow();
        });
        row.appendChild(b);
      });
    }
    ["軽", "中", "深"].forEach(function (w) {
      var b = el("button", "chip on" + (w === "深" ? " hot" : ""), w);
      b.addEventListener("click", function () {
        var n = ["軽", "中", "深"].filter(function (k) { return weights[k]; }).length;
        if (weights[w]) { if (n === 1) return; weights[w] = 0; b.classList.remove("on"); }
        else { weights[w] = 1; b.classList.add("on"); }
        paintNow();
      });
      $("wrow").appendChild(b);
    });
    var go = el("button", "chip", "★予想のみ");
    go.addEventListener("click", function () {
      guessOnly = !guessOnly; go.classList.toggle("on", guessOnly); go.classList.toggle("hot", guessOnly); paintNow();
    });
    $("wrow").appendChild(go);

    function paintThemes() {
      [].forEach.call($("trow").children, function (b) {
        var on = b.getAttribute("data-t") === st.theme;
        b.classList.toggle("on", on); b.classList.toggle("hot", on);
      });
    }
    THEMES.forEach(function (t) {
      var b = el("button", "chip", t[1]);
      b.setAttribute("data-t", t[0]);
      b.addEventListener("click", function () {
        if (st.theme === t[0]) return;
        st.theme = t[0]; setTheme(st.theme); paintThemes(); push(false);
      });
      $("trow").appendChild(b);
    });

    /* ---- デッキの切り替えと再読み込み ---- */
    function afterLoad() {
      ready = true;
      clearError();
      if (st.qid && !BYID[st.qid]) { st.qid = null; st.visible = false; st.dig = false; }
      renderDecks(); renderSources(); renderGroups(); renderHist();
      if (display) display.hide();
      if (!remote && !st.qid) st.idle = true;
      push(false);
    }
    function switchDecks(ids, rev) {
      // 読み込みに失敗しても、それまで使えていたデッキはメモリに残っている（loadDecks は成功時だけ差し替える）
      var wasReady = ready;
      ready = false; paintNow(); renderDecks();
      return loadDecks(ids, rev).then(function () {
        st.decks = ids; st.deckRev = rev;
        afterLoad();
      }, function (err) {
        var msgs = err instanceof DeckError ? err.messages : ["予期しないエラー：" + (err && err.message)];
        if (wasReady) {
          ready = true;
          showError(msgs, true);
        } else {
          ready = false; failed = true;
          if (display) display.hide();
          showError(msgs, false);
        }
        renderDecks(); paintNow();
      });
    }
    function boot() {
      ready = false; clearError(); paintNow();
      return loadCatalog().then(function () {
        var ids = sanitizeIds(st.decks);
        return switchDecks(ids.length ? ids : defaultDeckIds(), st.deckRev);
      }, function (err) {
        failed = true;
        showError(err instanceof DeckError ? err.messages : ["予期しないエラー：" + (err && err.message)], false);
        paintNow();
      });
    }

    /* ---- ボタン ---- */
    $("spin").addEventListener("click", function () { if (ready) draw(pool()); });
    $("vis").addEventListener("click", function () {
      if (!st.qid) return;
      st.visible = !st.visible; st.idle = false; push(false);
    });
    $("closer").addEventListener("click", function () {
      if (!ready) return;
      var all = DECK.filter(function (x) { return x.w === "締"; });
      var left = all.filter(function (x) { return !used[x.id]; });
      draw(left.length ? left : all);
    });
    // 最後に引いた問いを「引かなかったこと」にする。履歴から消え、再び抽選の対象に戻る。
    // 続けて押すと、さらに1つ前の問いを取り消す。
    $("undo").addEventListener("click", function () {
      var order = Object.keys(used);
      if (!order.length) return;
      var last = order[order.length - 1];
      delete used[last];
      if (st.qid === last) { st.qid = null; st.visible = false; }
      st.used = Object.keys(used);
      renderHist();
      push(false);
    });
    $("reset").addEventListener("click", function () {
      used = {}; st.qid = null; st.dig = false; st.visible = false; st.idle = !remote;
      $("hist").textContent = ""; push(false);
    });
    $("reload").addEventListener("click", function () {
      if (!CATALOG) { boot(); return; }
      loadCatalog().then(function () {
        var ids = sanitizeIds(st.decks);
        return switchDecks(ids.length ? ids : defaultDeckIds(), (st.deckRev || 0) + 1);
      }, function (err) { showError(err.messages || [String(err)], ready); });
    });
    $("setog").addEventListener("click", function () {
      st.se = !st.se;
      this.textContent = st.se ? "効果音オン" : "効果音オフ";
      this.classList.toggle("on", st.se); this.classList.toggle("hot", st.se);
      push(false);
    });
    $("sping").addEventListener("click", function () { push(false, "ping"); });
    $("svol").addEventListener("input", function () {
      st.vol = Number(this.value) / 100; $("svnum").textContent = this.value; push(false);
    });
    $("edit").addEventListener("click", function () {
      location.href = location.pathname + "?mode=edit&from=" + (remote ? "control" : "solo");
    });
    document.addEventListener("keydown", function (e) {
      var tag = (e.target && e.target.tagName) || "";
      if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT") return;
      if (e.code === "Space") { e.preventDefault(); if (!$("spin").disabled) $("spin").click(); }
      if (e.key === "h" || e.key === "H") { if (!$("vis").disabled) $("vis").click(); }
    });

    /* ---- 前回の状態を復元（ドックを開き直したとき） ---- */
    if (remote) {
      var saved = null;
      try { saved = JSON.parse(lsGet(KEY)); } catch (e) { saved = null; }
      if (saved && Array.isArray(saved.used)) {
        saved.used.filter(function (id) { return typeof id === "string"; }).forEach(function (id) { used[id] = 1; });
        st.qid = typeof saved.qid === "string" ? saved.qid : null;
        st.dig = !!saved.dig; st.visible = !!saved.visible;
        if (Array.isArray(saved.decks)) st.decks = saved.decks;
        if (typeof saved.deckRev === "number") st.deckRev = saved.deckRev;
        if (typeof saved.vol === "number") { st.vol = saved.vol; $("svol").value = Math.round(saved.vol * 100); $("svnum").textContent = $("svol").value; }
        if (saved.se === false) { st.se = false; $("setog").textContent = "効果音オフ"; $("setog").classList.remove("on", "hot"); }
        if (saved.theme) st.theme = themeOf(saved.theme);
        st.used = Object.keys(used);
      }
      setInterval(function () {
        var a = null;
        try { a = JSON.parse(lsGet(ACK)); } catch (e) { a = null; }
        var alive = a && Date.now() - a.t < 2600;
        $("link").classList.toggle("ok", !!(alive && a.ok));
        $("link").classList.toggle("ng", !!(alive && !a.ok));
        $("link").querySelector("span").textContent = !alive ? "ブラウザソース未接続" : (a.ok ? "ブラウザソース接続中" : "ブラウザソース：デッキ読み込みエラー");
      }, 1000);
    } else {
      $("link").hidden = true;
    }
    setTheme(st.theme); paintThemes();
    paintNow();
    boot();
  }

  /* ============================================================
     OBS のブラウザソース
     ============================================================ */
  function runSource() {
    var disp = buildDisplay(document.body);
    var status = { ok: true, msg: "" };
    var pending = null, loading = false, blocked = false, retryTimer = null;

    function ack() { lsSet(ACK, JSON.stringify({ t: Date.now(), ok: status.ok, msg: status.msg })); }
    function wanted(st) {
      var ids = sanitizeIds(st.decks);
      return { ids: ids.length ? ids : defaultDeckIds(), rev: st.deckRev || 0 };
    }
    function handle(st) {
      if (!st) return;
      pending = st;
      if (loading || blocked) return;
      if (!CATALOG) { ensure(); return; }
      var w = wanted(st), key = w.ids.join(",") + "#" + w.rev;
      if (key === LOADED_KEY) { disp.apply(st); return; }
      loading = true;
      loadDecks(w.ids, w.rev).then(function () {
        loading = false; status = { ok: true, msg: "" }; ack();
        // 読み込み待ちの間に届いた状態は、抽選演出なしで反映する（同じ状態を後で演出し直さない）
        var p = pending; pending = null;
        if (p) { var c = JSON.parse(JSON.stringify(p)); c.spin = false; disp.apply(c); }
      }, function (err) {
        loading = false; fail(err);
      });
    }
    function fail(err) {
      status = { ok: false, msg: (err && err.messages ? err.messages[0] : String(err)) };
      ack(); disp.hide();
      blocked = true;
      clearTimeout(retryTimer);
      retryTimer = setTimeout(function () { blocked = false; CATALOG = null; LOADED_KEY = ""; ensure(); }, SOURCE_RETRY_MS);
    }
    function ensure() {
      loading = true;
      loadCatalog().then(function () {
        loading = false;
        var st = pending || readState();
        if (st) { pending = null; handle(st); }
      }, function (err) { loading = false; fail(err); });
    }
    function readState() { try { return JSON.parse(lsGet(KEY)); } catch (e) { return null; } }

    window.addEventListener("storage", function (e) {
      if (e.key === KEY) { try { handle(JSON.parse(e.newValue)); } catch (err) { /* 壊れた状態は無視 */ } }
    });
    if (bc) bc.onmessage = function (ev) { handle(ev.data); };
    setInterval(function () { var s = readState(); if (s && !loading) handle(s); }, 220);
    setInterval(ack, 900);
    var init = readState();
    if (init) { init.spin = false; pending = init; }
    ensure();
  }

  /* ============================================================
     デッキの編集（GitHub に反映する JSON を作る）
     ============================================================ */
  function buildEditor(root) {
    var from = params.get("from") || "solo";
    var wrap = el("div", "ed");
    wrap.innerHTML =
      '<div class="edbar"><h1>デッキの編集</h1><span class="edstat" id="edstat"></span>' +
      '<button class="sub" id="edback">配信画面に戻る</button></div>' +
      '<p class="edhelp">ここで編集しても、このブラウザには保存されません。最後に書き出した JSON を GitHub の <code>decks/</code> に反映すると、全員の環境に行き渡ります。反映後は操作卓の「最新のデッキを読み込む」を押してください。</p>' +
      '<div class="alert" id="ederr" hidden></div>' +
      '<div class="edpick"><label>編集するデッキ <select id="edsel"></select></label>' +
      '<button class="sub" id="ednew">新しいデッキを作る</button></div>' +
      '<div class="ednewform" id="ednewform" hidden>' +
      '<label>ID<input type="text" id="nid" placeholder="例 tanaka（英小文字）"></label>' +
      '<label>表示名<input type="text" id="ntitle" placeholder="例 田中さんコラボ"></label>' +
      '<label>問いIDの接頭辞<input type="text" id="nprefix" placeholder="例 tnk"></label>' +
      '<button class="sub" id="ncreate">作成</button></div>' +
      '<p class="edcount" id="edcount"></p>' +
      '<div class="edbadges" id="edbadges"></div>' +
      '<div id="edrows"></div>' +
      '<div class="edfoot"><button class="sub" id="edadd">質問を追加</button></div>' +
      '<div class="sec edout"><p>GitHub に反映する</p>' +
      '<div class="chips"><button class="big" id="edmake">検証して書き出す</button></div>' +
      '<ol class="edsteps" id="edsteps" hidden></ol>' +
      '<div id="edfiles"></div></div>' +
      '<datalist id="glist"></datalist><datalist id="slist"></datalist>';
    root.appendChild(wrap);
    var $ = function (id) { return wrap.querySelector("#" + id); };
    var meta = null, draft = [], isNew = false, catalogEntry = null;

    function mark(t) { $("edstat").textContent = t; }
    function dirty() { mark("未書き出しの変更があります"); }
    function err(list) {
      var a = $("ederr"); a.textContent = "";
      if (!list || !list.length) { a.hidden = true; return; }
      a.hidden = false;
      a.appendChild(el("strong", "", "直す必要がある箇所があります"));
      var ul = el("ul");
      list.slice(0, 20).forEach(function (m) { ul.appendChild(el("li", "", m)); });
      if (list.length > 20) ul.appendChild(el("li", "", "ほか " + (list.length - 20) + " 件"));
      a.appendChild(ul);
    }
    function uniq(key) {
      var a = [];
      draft.forEach(function (x) { if (x[key] && a.indexOf(x[key]) < 0) a.push(x[key]); });
      return a;
    }
    function nextId() {
      var prefix = meta.idPrefix + "-", taken = {};
      draft.forEach(function (x) { taken[x.id] = 1; });
      var max = 0;
      draft.forEach(function (x) {
        var m = new RegExp("^" + meta.idPrefix + "-(\\d+)$").exec(x.id);
        if (m) max = Math.max(max, Number(m[1]));
      });
      var n = max + 1;
      while (taken[prefix + String(n).padStart(3, "0")]) n++;
      return prefix + String(n).padStart(3, "0");
    }
    function count() {
      var live = draft.filter(function (x) { return String(x.q || "").trim(); });
      $("edcount").textContent = meta.title + "　｜　抽選対象 " + live.filter(function (x) { return x.w !== "締"; }).length +
        "問／締め " + live.filter(function (x) { return x.w === "締"; }).length +
        "問／★予想 " + live.filter(function (x) { return x.p; }).length + "問";
    }
    function renderBadges() {
      var box = $("edbadges"); box.textContent = "";
      var srcs = uniq("s");
      if (!srcs.length) return;
      box.appendChild(el("p", "", "出題元ごとにカードへ付けるバッジ（空欄なら付けない）"));
      srcs.forEach(function (s) {
        var lab = el("label", "", s + " → ");
        var inp = el("input"); inp.type = "text"; inp.value = (meta.badges && meta.badges[s]) || ""; inp.placeholder = "例 リスナーから";
        inp.addEventListener("input", function () {
          meta.badges = meta.badges || {};
          if (inp.value.trim()) meta.badges[s] = inp.value.trim(); else delete meta.badges[s];
          dirty();
        });
        lab.appendChild(inp); box.appendChild(lab);
      });
    }
    function render() {
      ["g", "s"].forEach(function (k) {
        var dl = $(k === "g" ? "glist" : "slist"); dl.textContent = "";
        uniq(k).forEach(function (v) { var o = el("option"); o.value = v; dl.appendChild(o); });
      });
      var rows = $("edrows"); rows.textContent = "";
      draft.forEach(function (x, i) {
        var d = el("div", "edrow" + (x.w === "締" ? " closer" : ""));
        var top = el("div", "edtop");
        top.appendChild(el("span", "edno", pad(i + 1)));
        top.appendChild(el("code", "edid", x.id));
        function field(cls, key, ph, list) {
          var inp = el("input", cls); inp.type = "text"; inp.placeholder = ph; inp.value = x[key] || "";
          if (list) inp.setAttribute("list", list);
          inp.addEventListener("input", function () { x[key] = inp.value; dirty(); if (key === "s") { count(); } });
          inp.addEventListener("change", function () { if (key === "s") renderBadges(); });
          return inp;
        }
        top.appendChild(field("eds", "s", "出題元", "slist"));
        top.appendChild(field("edg", "g", "ジャンル", "glist"));
        top.appendChild(field("edc", "c", "カテゴリ"));
        var w = el("select", "edw");
        S.WEIGHTS.forEach(function (v) { var o = el("option", "", v); o.value = v; w.appendChild(o); });
        w.value = x.w || "中";
        w.addEventListener("change", function () { x.w = w.value; d.classList.toggle("closer", x.w === "締"); dirty(); count(); });
        top.appendChild(w);
        var lab = el("label", "edp"), pc = el("input"); pc.type = "checkbox"; pc.checked = !!x.p;
        pc.addEventListener("change", function () { x.p = pc.checked; dirty(); count(); });
        lab.appendChild(pc); lab.appendChild(document.createTextNode(" ★予想"));
        top.appendChild(lab);
        var del = el("button", "edx", "削除"); del.type = "button";
        del.addEventListener("click", function () { draft.splice(i, 1); render(); dirty(); });
        top.appendChild(del);
        var q = el("textarea", "edq"); q.rows = 2; q.placeholder = "質問文"; q.value = x.q || "";
        q.addEventListener("input", function () { x.q = q.value; dirty(); count(); });
        var dd = el("input", "edd"); dd.type = "text"; dd.placeholder = "深掘り（任意）"; dd.value = x.d || "";
        dd.addEventListener("input", function () { x.d = dd.value; dirty(); });
        d.appendChild(top); d.appendChild(q); d.appendChild(dd);
        rows.appendChild(d);
      });
      renderBadges(); count();
    }
    function cleaned() {
      var badges = {};
      Object.keys(meta.badges || {}).forEach(function (k) { if (uniq("s").indexOf(k) >= 0) badges[k] = meta.badges[k]; });
      return {
        schema: S.SCHEMA_VERSION, id: meta.id, title: meta.title, idPrefix: meta.idPrefix, badges: badges,
        questions: draft.map(function (x) {
          var o = { id: x.id, s: String(x.s || "").trim(), g: String(x.g || "").trim(), c: String(x.c || "").trim(), w: x.w, p: !!x.p, q: String(x.q || "").trim() };
          var d = String(x.d || "").trim();
          if (d) o.d = d;
          return o;
        })
      };
    }
    function fileBox(name, text, note) {
      var box = el("div", "edfile");
      box.appendChild(el("p", "", note));
      var ta = el("textarea", "edjson"); ta.readOnly = true; ta.spellcheck = false; ta.value = text;
      box.appendChild(ta);
      var row = el("div", "chips");
      var cp = el("button", "chip", "コピー");
      cp.addEventListener("click", function () {
        var done = function () { mark(name + " をコピーしました"); };
        if (navigator.clipboard && navigator.clipboard.writeText) navigator.clipboard.writeText(text).then(done, fallback);
        else fallback();
        function fallback() { ta.focus(); ta.select(); try { document.execCommand("copy"); done(); } catch (e) { mark("コピーできませんでした。欄を全選択してコピーしてください"); } }
      });
      var dl = el("button", "chip", "ファイルを保存（" + name + "）");
      dl.addEventListener("click", function () {
        try {
          var a = el("a"); a.href = URL.createObjectURL(new Blob([text], { type: "application/json" })); a.download = name;
          document.body.appendChild(a); a.click(); a.remove();
          mark(name + " を保存しました");
        } catch (e) { mark("保存できませんでした。コピーを使ってください"); }
      });
      row.appendChild(cp); row.appendChild(dl); box.appendChild(row);
      return box;
    }
    function make() {
      var deck = cleaned();
      var errs = S.validateDeck(deck, deck.id);
      var files = $("edfiles"); files.textContent = ""; $("edsteps").hidden = true;
      if (errs.length) { err(errs); mark("書き出せません。上の箇所を直してください"); return; }
      err([]);
      var text = JSON.stringify(deck, null, 2) + "\n";
      var file = catalogEntry ? catalogEntry.file : deck.id + ".json";
      files.appendChild(fileBox(file, text, "decks/" + file + " をこの内容で置き換える（新しいデッキなら追加する）"));
      var steps = [
        "GitHub のリポジトリで decks/" + file + " を開く（新しいデッキなら decks で「Add file」→「Create new file」）",
        "鉛筆アイコンで編集し、中身をすべて上の内容に置き換える",
        "「Commit changes」で反映する。自動検査が通れば1〜2分で公開される",
        "操作卓の「最新のデッキを読み込む」を押す"
      ];
      if (isNew) {
        var idx = JSON.parse(JSON.stringify(CATALOG));
        idx.decks.push({ id: deck.id, file: file, title: deck.title, default: false });
        var ie = S.validateIndex(idx);
        if (ie.length) { err(ie); return; }
        files.appendChild(fileBox("index.json", JSON.stringify(idx, null, 2) + "\n", "新しいデッキなので decks/index.json もこの内容で置き換える"));
        steps.splice(3, 0, "同じ要領で decks/index.json も置き換える");
      }
      var ol = $("edsteps"); ol.textContent = "";
      steps.forEach(function (s) { ol.appendChild(el("li", "", s)); });
      ol.hidden = false;
      mark("書き出しました（" + deck.questions.length + "問）");
    }
    function open(id) {
      catalogEntry = CATALOG.decks.filter(function (d) { return d.id === id; })[0];
      isNew = false; err([]); $("edfiles").textContent = ""; $("edsteps").hidden = true;
      mark("読み込み中…");
      fetchJSON("decks/" + catalogEntry.file).then(function (x) {
        var e = S.validateDeck(x, id);
        if (e.length) { err(e); mark("このデッキには不正な箇所があります。直して書き出せます"); }
        else mark("「" + x.title + "」を編集中");
        meta = { id: x.id, title: x.title, idPrefix: x.idPrefix, badges: JSON.parse(JSON.stringify(x.badges || {})) };
        draft = (Array.isArray(x.questions) ? x.questions : []).map(function (q) { return JSON.parse(JSON.stringify(q)); });
        render();
      }, function (e2) { err(e2.messages || [String(e2)]); mark(""); });
    }

    $("edback").addEventListener("click", function () {
      location.href = location.pathname + (from === "control" ? "?mode=control" : "");
    });
    $("edadd").addEventListener("click", function () {
      if (!meta) return;
      var last = draft[draft.length - 1] || {};
      draft.push({ id: nextId(), s: last.s || "標準", g: last.g || "", c: "", w: "中", p: false, q: "" });
      render(); dirty();
      var rows = $("edrows"); if (rows.lastChild) rows.lastChild.querySelector(".edq").focus();
    });
    $("edmake").addEventListener("click", function () { if (meta) make(); });
    $("ednew").addEventListener("click", function () { $("ednewform").hidden = !$("ednewform").hidden; });
    $("ncreate").addEventListener("click", function () {
      var id = $("nid").value.trim(), title = $("ntitle").value.trim(), prefix = $("nprefix").value.trim();
      var probe = { schema: S.SCHEMA_VERSION, id: id, title: title, idPrefix: prefix, badges: {}, questions: [{ id: prefix + "-001", s: "標準", g: "その他", c: "質問", w: "中", p: false, q: "仮" }] };
      var e = S.validateDeck(probe, id);
      if (CATALOG.decks.some(function (d) { return d.id === id; })) e.push("ID「" + id + "」はすでに使われています");
      if (e.length) { err(e); return; }
      err([]);
      meta = { id: id, title: title, idPrefix: prefix, badges: {} };
      draft = [{ id: prefix + "-001", s: "マシュマロ", g: "", c: "", w: "中", p: false, q: "" }];
      isNew = true; catalogEntry = null; $("ednewform").hidden = true;
      var o = el("option", "", title + "（新規）"); o.value = "__new"; $("edsel").appendChild(o); $("edsel").value = "__new";
      render(); mark("新しいデッキ「" + title + "」を作成中");
    });
    $("edsel").addEventListener("change", function () { if (this.value !== "__new") open(this.value); });

    loadCatalog().then(function () {
      CATALOG.decks.forEach(function (d) { var o = el("option", "", d.title); o.value = d.id; $("edsel").appendChild(o); });
      var want = params.get("deck");
      open(want && CATALOG.decks.some(function (d) { return d.id === want; }) ? want : CATALOG.decks[0].id);
    }, function (e) { err(e.messages || [String(e)]); });
  }

  /* ============================================================
     起動
     ============================================================ */
  document.body.className = MODE;
  setTheme("retro");
  if (MODE === "edit") { buildEditor(document.body); return; }
  if (MODE === "source") { runSource(); return; }
  if (MODE === "control") {
    buildControl(document.body, function (s) {
      var j = JSON.stringify(s);
      lsSet(KEY, j);
      if (bc) { try { bc.postMessage(JSON.parse(j)); } catch (e) { /* 送れなくても storage イベントで届く */ } }
    }, true, null);
    return;
  }
  var disp = buildDisplay(document.body);
  buildControl(document.body, function (s) { disp.apply(JSON.parse(JSON.stringify(s))); }, false, disp);
})();
