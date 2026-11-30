/* Интерфейс приложения CTP Телефон: вывод, доставка, долги, Нова Пошта, настройки. */
(function () {
  "use strict";
  var L = window.Logic;

  // ───────── Значения по умолчанию ─────────
  var DEFAULTS = {
    journals: "2026=1Vv0nhszmcjC8oTELeW9sNXcf81iQcaL6CM_Z4atQNr4\n2027=1V0vKPKZPOwECHuXI2pyb6Qzn_NSuX4LqAEiA2t48AVk",
    journal_sheet: "стр",
    delivery_id: "1ZSvBA_9CVwXVwsHMOYU3NJmDzQmuMGQVaw14T3M_BGE",
    parus_id: "",
    kassa_id: "1RIWiGgwP8JMnBBbh-w0UHtLSLphTyKEMdwkNgrqUYiY",
    notify_on: "1",
    debts_id: "",
    courier_sheet: " доставка для печати",
    plates_sheet: "нова пошта",
    ship_sheet: "отправки",
    drive_folder: "накладные Новая почта",
    sender_city: "Харків",
    sender_warehouse: "1",
    description: "Поліграфічна продукція",
    plates_description: "Поліграфічна продукція",
    payment_method: "Cash"
  };
  var STATUS_TODO = "к отправке", STATUS_DONE = "ТТН создана";
  var COL = {
    name: "получатель (ФИО)", phone: "телефон", city: "город", kind: "куда",
    place: "№ отделения / поштомата / адрес", seats: "мест", weight: "вес, кг", len: "длина, см",
    wid: "ширина, см", hei: "высота, см", cost: "оценочная стоимость, грн", cod: "наложенный платёж, грн",
    payer: "доставку платит", status: "статус", ttn: "номер ТТН", note: "примечание",
    date: "дата", client: "заказчик", addr: "адрес как есть", what: "что отправляем", orders: "строки заказов"
  };
  // лист «заказы» в «Парусе»
  var ORD = { date: "дата", type: "тип", name: "название", qty: "тираж", client: "заказчик",
              addr: "адрес доставки", sum: "сумма", send: "отправить" };
  var GREEN_ORDER = { red: 0.85, green: 0.94, blue: 0.83 };   // как красит программа на компьютере

  // ───────── Мост к Android ─────────
  var N = window.Native || null;
  var MODE = N && N.mode ? N.mode() : (localStorage.getItem("mode") || "full");
  var DRIVER = MODE === "driver";
  var cbs = {}, cbN = 0;
  window.__nativeCb = function (id, res) { var f = cbs[id]; delete cbs[id]; if (f) f(res); };
  function nat(method) {
    var args = Array.prototype.slice.call(arguments, 1);
    return new Promise(function (resolve) {
      var id = "c" + (++cbN);
      cbs[id] = resolve;
      N[method].apply(N, [id].concat(args));
    });
  }
  function pref(k) {
    var v = N ? N.getPref(k) : (localStorage.getItem(k) || "");
    return v !== "" && v != null ? v : (DEFAULTS[k] || "");
  }
  function setPref(k, v) { if (N) N.setPref(k, v); else localStorage.setItem(k, v); }

  async function http(req) {
    if (!N) throw new Error("Запущено не на телефоне");
    var r = await nat("http", JSON.stringify(req));
    if (r.error && /UnknownHost|ConnectException|SocketTimeout|SSL/i.test(r.error)) {
      await new Promise(function (res) { setTimeout(res, 2000); });   // телефон только что вернулся в сеть
      r = await nat("http", JSON.stringify(req));
    }
    if (r.error) throw new Error("Нет связи: " + r.error);
    return r;
  }
  async function httpJson(url, obj) {
    var r = await http({ method: "POST", url: url, headers: { "Content-Type": "application/json" }, body: JSON.stringify(obj) });
    try { return JSON.parse(r.body); } catch (e) { return { success: false, errors: ["HTTP " + r.status] }; }
  }
  function b64url(s) {
    return btoa(unescape(encodeURIComponent(s))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }
  function form(obj) {
    return Object.keys(obj).map(function (k) { return encodeURIComponent(k) + "=" + encodeURIComponent(obj[k]); }).join("&");
  }

  // ───────── Google: вход сервисным аккаунтом ─────────
  var tokens = {};
  async function saToken() {
    var t = tokens.sa;
    if (t && t.exp > Date.now() + 60000) return t.token;
    var raw = pref("sa_json");
    if (!raw) throw new Error("Не загружен ключ Google (Настройки → «Ключ Google»)");
    var sa = JSON.parse(raw);
    var now = Math.floor(Date.now() / 1000);
    var unsigned = b64url(JSON.stringify({ alg: "RS256", typ: "JWT" })) + "." + b64url(JSON.stringify({
      iss: sa.client_email, aud: "https://oauth2.googleapis.com/token", iat: now, exp: now + 3600,
      scope: "https://www.googleapis.com/auth/spreadsheets"
    }));
    // на Android подписывает Java, в веб-версии (iPhone) — WebCrypto браузера
    var sig = N.signRS256Async ? await N.signRS256Async(unsigned, sa.private_key) : N.signRS256(unsigned, sa.private_key);
    if (sig.indexOf("ERR:") === 0) throw new Error("Ключ Google не подходит: " + sig.slice(4));
    var r = await http({
      method: "POST", url: "https://oauth2.googleapis.com/token",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: unsigned + "." + sig })
    });
    var j = JSON.parse(r.body);
    if (!j.access_token) throw new Error("Google не пустил: " + (j.error_description || j.error || r.status));
    tokens.sa = { token: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
    return j.access_token;
  }

  async function gapi(method, url, body) {
    var tok = await saToken();
    var req = { method: method, url: url, headers: { Authorization: "Bearer " + tok } };
    if (body !== undefined) { req.headers["Content-Type"] = "application/json"; req.body = JSON.stringify(body); }
    var r = await http(req);
    var j = {};
    try { j = JSON.parse(r.body || "{}"); } catch (e) { /* пусто */ }
    if (r.status >= 400) {
      var m = (j.error && j.error.message) || ("HTTP " + r.status);
      if (r.status === 403 || r.status === 404) {
        var sa = JSON.parse(pref("sa_json") || "{}");
        m += " — откройте эту таблицу роботу " + (sa.client_email || "") + " (Настройки доступа в таблице)";
      }
      throw new Error(m);
    }
    return j;
  }
  var SHEETS = "https://sheets.googleapis.com/v4/spreadsheets/";
  function rng(sheet, a1) { return encodeURIComponent("'" + sheet.replace(/'/g, "''") + "'!" + a1); }
  async function values(id, sheet, a1) {
    var j = await gapi("GET", SHEETS + id + "/values/" + rng(sheet, a1));
    return j.values || [];
  }
  async function updateValues(id, sheet, a1, vals) {
    return gapi("PUT", SHEETS + id + "/values/" + rng(sheet, a1) + "?valueInputOption=USER_ENTERED", { values: vals });
  }
  async function batchValues(id, data) {
    return gapi("POST", SHEETS + id + "/values:batchUpdate", { valueInputOption: "USER_ENTERED", data: data });
  }

  function journalId(date) {
    var y = String((date || new Date()).getFullYear());
    var map = {}, years = [];
    pref("journals").split(/\n/).forEach(function (line) {
      var m = /^\s*(\d{4})\s*[=:]\s*(?:.*\/d\/)?([A-Za-z0-9_\-]{20,})/.exec(line);
      if (m) { map[m[1]] = m[2]; years.push(m[1]); }
    });
    if (map[y]) return { year: y, id: map[y] };
    years.sort();
    var prev = years.filter(function (x) { return x <= y; }).pop() || years[years.length - 1];
    return prev ? { year: prev, id: map[prev] } : null;
  }
  function colA1(n) { var s = ""; n++; while (n) { var r = (n - 1) % 26; s = String.fromCharCode(65 + r) + s; n = Math.floor((n - 1) / 26); } return s; }

  // ───────── Данные ─────────
  var state = { tab: "output", data: {}, loading: {}, error: {}, loadedAt: {} };

  async function loadJournal() {
    var j = journalId(new Date());
    if (!j) throw new Error("Не указан журнал (Настройки → «Журналы по годам»)");
    var sheet = pref("journal_sheet");
    // где кончается журнал: по столбцу C (короткие номера), начиная с прошлого известного конца
    var key = "last_row_" + j.id;
    var known = parseInt(pref(key) || "0", 10);
    var from = known > 700 ? known - 600 : 1;
    var col = await values(j.id, sheet, "D" + from + ":D");
    var last = from + col.length - 1;
    while (last > from && !(col[last - from] && String(col[last - from][0] || "").trim())) last--;
    if (col.length === 0 && from > 1) { setPref(key, "0"); return loadJournal(); }
    setPref(key, String(last));
    // начало — предпоследняя полоса дня («НАЗВАНИЕ РАБОТЫ»), чтобы целиком взять вчерашний и сегодняшний блоки
    var seps = [];
    col.forEach(function (c, k) { if (/^название работы$/i.test(String(c[0] || "").trim())) seps.push(from + k); });
    var start = seps.length >= 2 ? seps[seps.length - 2] : Math.max(2, last - 400);
    var g = await gapi("GET", SHEETS + j.id + "?ranges=" + rng(sheet, "A" + start + ":P" + (last + 5)) +
      "&fields=" + encodeURIComponent("sheets.data(startRow,rowData.values(formattedValue,effectiveFormat.backgroundColor))"));
    var d = g.sheets && g.sheets[0] && g.sheets[0].data && g.sheets[0].data[0] || {};
    var rows = L.parseJournal(d.rowData || [], (d.startRow || start - 1) + 1);
    return { year: j.year, rows: rows, summary: L.outputSummary(rows, new Date()) };
  }

  async function loadDelivery() {
    var id = pref("delivery_id");
    if (DRIVER) return loadDriver(id);
    var res = await Promise.all([
      values(id, pref("courier_sheet"), "A1:E120"),
      values(id, pref("plates_sheet"), "A1:J80"),
      values(id, pref("ship_sheet"), "A1:X600"),
      values(id, "адреса", "A1:J600")
    ]);
    var courier = parseCourier(res[0]);
    var plates = [];
    res[1].forEach(function (r, i) {
      if (i === 0 || !r[1] || !String(r[1]).trim()) return;
      plates.push({ row: i + 1, client: String(r[1]).trim(), time: r[2] || "", addr: r[3] || "", send: String(r[4]).toUpperCase() === "TRUE",
        weight: r[5] || "", wid: r[6] || "", len: r[7] || "", hei: r[8] || "", cost: r[9] || "" });
    });
    var head = (res[2][0] || []).map(function (h) { return String(h).trim().toLowerCase(); });
    var ix = {};
    Object.keys(COL).forEach(function (k) { ix[k] = head.indexOf(COL[k].toLowerCase()); });
    var ships = res[2].slice(1).map(function (v, i) {
      var o = { row: i + 2 };
      Object.keys(ix).forEach(function (k) { o[k] = ix[k] >= 0 ? (v[ix[k]] || "") : ""; });
      return o;
    });
    var orgs = {}, addrs = {}, mapAddrs = {}, phones = phonesFrom(res[3]);
    res[3].slice(1).forEach(function (a) {
      if (!a[0]) return;
      var k = String(a[0]).trim().toLowerCase();
      if (a[7] && String(a[7]).trim()) orgs[k] = String(a[7]).trim();
      if (a[2] && String(a[2]).trim()) addrs[k] = { addr: String(a[2]).trim(), time: a[3] || "" };
      if (a[8] && String(a[8]).trim()) mapAddrs[k] = String(a[8]).trim();
    });
    var weights = {};
    try {
      (await values(id, "вес", "A1:B100")).slice(1).forEach(function (r) {
        if (r[0] && L.num(r[1])) weights[String(r[0]).trim().toLowerCase()] = L.num(r[1]);
      });
    } catch (e) { /* без весов — впишете вручную */ }
    var parus = [], parusErr = null;
    try { parus = await loadParus(weights, ships, ix); } catch (e) { parusErr = e.message; }
    return { courier: courier, plates: plates, ships: ships, head: head, ix: ix, width: head.length,
             orgs: orgs, addrs: addrs, mapAddrs: mapAddrs, phones: phones, parus: parus, parusErr: parusErr, film: courier.film };
  }

  // Лист « доставка для печати»: сверху курьерский список, ниже строка «пленка/цветопроба» —
  // под ней сотрудники пишут, кому везти плёнку/цветопробу (сначала заехать к Бурунину).
  function parseCourier(rows) {
    var out = [], film = [], inFilm = false;
    rows.forEach(function (r, i) {
      var a = String(r[0] || "").trim(), b = String(r[1] || "").trim();
      if (/пл[её]нк|цветопроб/i.test(a + " " + b)) {
        inFilm = true;
        // заказчик может стоять в той же строке, что и надпись «пленка/цветопроба»
        if (b && !/пл[её]нк|цветопроб/i.test(b)) film.push({ row: i + 1, client: b, note: [r[2], r[3]].filter(Boolean).join(" · ") });
        return;
      }
      // строка с датой (30/11/2026) — дальше под ней идёт только плёнка/цветопроба
      if (/^\d{1,2}[\/.]\d{1,2}[\/.]\d{2,4}$/.test(a) && !b) { inFilm = true; return; }
      if (inFilm) {
        var name = b || (/^\d+$|^\d{1,2}[\/.]\d/.test(a) ? "" : a);
        if (name) film.push({ row: i + 1, client: name, note: [r[2], r[3]].filter(Boolean).join(" · ") });
        return;
      }
      if (!b || /^\d{1,2}[\/.]\d/.test(a)) return;
      out.push({ row: i + 1, n: a, client: b, time: r[2] || "", addr: r[3] || "", done: deliveredToday(r[4]) });
    });
    var filmSet = {};
    film.forEach(function (f) { filmSet[f.client.toLowerCase()] = 1; });
    out.forEach(function (c) { c.film = !!filmSet[c.client.toLowerCase()]; });
    out.film = film;
    return out;
  }
  // «доставлено 29.11.2026 10:45» считается, только если дата сегодняшняя
  function deliveredToday(v) {
    var m = /(\d{2}\.\d{2}\.\d{4})\s*(\d{1,2}:\d{2})?/.exec(String(v || ""));
    return m && m[1] === L.ddmmyyyy(new Date()) ? (m[2] || "✓") : "";
  }
  // «адреса», столбец J: телефоны через запятую
  function phonesFrom(rows) {
    var map = {};
    rows.slice(1).forEach(function (a) {
      if (!a[0] || !a[9]) return;
      var list = String(a[9]).split(/[,;\n]+/).map(function (x) { return x.trim(); }).filter(function (x) { return x.replace(/\D/g, "").length >= 9; }).map(function (x) { return /^\d{9}$/.test(x) ? "0" + x : x; });
      if (list.length) map[String(a[0]).trim().toLowerCase()] = list;
    });
    return map;
  }
  function callButtons(client) {
    var d = state.data.delivery, list = d && d.phones && d.phones[String(client).toLowerCase()];
    if (!list || !list.length) return "";
    return '<div class="btns">' + list.map(function (ph) {
      return '<button class="btn sec" data-act="call" data-tel="' + esc(ph) + '">📞 ' + esc(ph) + "</button>";
    }).join("") + "</div>";
  }
  function mapAddrsFrom(rows) {
    var map = {};
    rows.slice(1).forEach(function (a) {
      if (a[0] && a[8] && String(a[8]).trim()) map[String(a[0]).trim().toLowerCase()] = String(a[8]).trim();
    });
    return map;
  }
  async function loadDriver(id) {
    var res = await Promise.all([values(id, pref("courier_sheet"), "A1:E120"), values(id, "адреса", "A1:J600")]);
    var cr = parseCourier(res[0]);
    return { courier: cr, film: cr.film, mapAddrs: mapAddrsFrom(res[1]), phones: phonesFrom(res[1]), plates: [], ships: [], parus: [], addrs: {}, orgs: {} };
  }

  /** Заказы «Парус» с галочкой «отправить» → посылки (как «1. Подготовить» в программе ТТН). */
  async function loadParus(weights, ships, ix) {
    var pid = pref("parus_id");
    if (!pid) return [];
    var head = ((await values(pid, "заказы", "A1:Z1"))[0] || []).map(function (h) { return String(h).trim().toLowerCase(); });
    var c = {};
    Object.keys(ORD).forEach(function (k) {
      c[k] = head.indexOf(ORD[k]);
      if (c[k] < 0) throw new Error("в «Парус» → «заказы» нет колонки «" + ORD[k] + "»");
    });
    var sendCol = colA1(c.send);
    var flags = await values(pid, "заказы", sendCol + "2:" + sendCol + "5000");
    var rows = [];
    flags.forEach(function (f, i) { if (String(f[0] || "").toUpperCase() === "TRUE") rows.push(i + 2); });
    if (!rows.length) return [];
    var last = colA1(head.length - 1);
    var url = SHEETS + pid + "/values:batchGet?" + rows.map(function (r) { return "ranges=" + rng("заказы", "A" + r + ":" + last + r); }).join("&");
    var got = (await gapi("GET", url)).valueRanges || [];
    var known = {};
    ships.forEach(function (s) {
      var ph = String(s.phone).replace(/\D/g, "").slice(-10);
      if (ph && s.name && s.city) known[ph] = s;
    });
    var groups = {}, order = [];
    got.forEach(function (vr, k) {
      var v = (vr.values || [[]])[0];
      var get = function (key) { return String(v[c[key]] == null ? "" : v[c[key]]).trim(); };
      var addr = get("addr");
      if (!addr || (/самовывоз/i.test(addr) && !/доставка/i.test(addr))) return;
      var key = get("client").toLowerCase() + "|" + addr.toLowerCase().replace(/\s+/g, " ");
      if (!groups[key]) {
        groups[key] = { client: get("client"), addr: addr, items: [], weight: 0, weightOk: true, sum: 0, rows: [] };
        order.push(key);
      }
      var g = groups[key];
      g.rows.push(rows[k]);
      g.items.push(get("name"));
      var w = weights[get("type").toLowerCase()];
      if (w) g.weight += w * (L.num(get("qty")) || 1); else g.weightOk = false;
      g.sum += L.num(get("sum"));
    });
    return order.map(function (key, n) {
      var g = groups[key];
      var p = L.parseAddress(g.addr);
      var k = known[p.phone];
      if (k) { p.name = k.name; p.city = k.city; p.kind = k.kind || p.kind; p.place = String(k.place).replace(/^'/, "") || p.place; }
      return {
        id: "p" + n, client: g.client, addr: g.addr, what: g.items.filter(Boolean).join(" + "), orderRows: g.rows,
        name: p.name, phone: p.phone, city: p.city, kind: p.kind, place: p.place,
        weight: g.weightOk && g.weight ? String(Math.round(g.weight * 100) / 100).replace(".", ",") : "",
        cost: g.sum > 0 ? String(Math.round(g.sum)) : "200", known: !!k
      };
    });
  }

  async function loadDebts() {
    var res = await Promise.all([
      values(pref("debts_id"), "долги", "A1:H600"),
      values(pref("debts_id"), "склад", "A1:G300").catch(function () { return []; })
    ]);
    var d = L.parseDebts(res[0]);
    d.sklad = { updated: (res[1][0] || [])[1] || "", rows: res[1].slice(3).filter(function (r) { return r[0]; }).map(function (r) {
      return { name: r[0], cat: r[1] || "", unit: r[2] || "", left: L.num(r[3]), fact: r[4] || "", factDate: r[5] || "", min: L.num(r[6]) };
    }) };
    d.byClient = {};
    d.rows.forEach(function (r) { d.byClient[r.client.toLowerCase()] = r; });
    return d;
  }

  // «Касса 2027»: те же листы, что читает программа на компьютере
  var KASSA_SHEETS = ["Касса ", "карта", "ситипицентр", "банк ФОП ВН", "банк ФОП СІ", "монобанк"];
  async function loadKassa() {
    var id = pref("kassa_id");
    var url = SHEETS + id + "/values:batchGet?" + KASSA_SHEETS.map(function (n) { return "ranges=" + rng(n, "A1:J4000"); }).join("&");
    var got = (await gapi("GET", url)).valueRanges || [];
    var pays = [];
    got.forEach(function (vr, k) {
      var wallet = KASSA_SHEETS[k].trim(), last = "";
      (vr.values || []).slice(1).forEach(function (r) {
        var d = String(r[0] || "").trim();
        if (/^\d{1,2}\.\d{1,2}\.\d{4}/.test(d)) last = d; else d = last;
        var grn = L.num(r[3]), kurs = L.num(r[4]), usd = L.num(r[5]), rash = L.num(r[6]), ue = L.num(r[9]);
        if (rash || !(grn || usd)) return;   // расходы и пустые строки — не оплаты
        pays.push({ date: d, wallet: wallet, payer: r[1] || "", client: String(r[2] || "").trim(), grn: grn, usd: usd,
                    kurs: kurs, ue: ue, note: r[8] || "" });
      });
    });
    return { pays: pays };
  }

  var LOADERS = { output: loadJournal, delivery: loadDelivery, debts: loadDebts, kassa: loadKassa };
  var NEEDS = DRIVER ? { delivery: ["delivery", "output"] } :
    { output: ["output", "debts"], delivery: ["delivery", "output", "debts"], debts: ["debts", "kassa", "delivery"], np: ["delivery"] };

  async function load(what, force) {
    if (state.loading[what]) return state.loading[what];
    if (!force && state.data[what] && Date.now() - state.loadedAt[what] < 60000) return;
    var p = (async function () {
      try {
        state.data[what] = await LOADERS[what]();
        state.loadedAt[what] = Date.now();
        state.error[what] = null;
      } catch (e) {
        state.error[what] = e.message || String(e);
      } finally {
        delete state.loading[what];
        render();
      }
    })();
    state.loading[what] = p;
    render();
    return p;
  }
  function refreshTab(force) { (NEEDS[state.tab] || []).forEach(function (w) { load(w, force); }); }

  // ───────── Отрисовка ─────────
  var $main = document.getElementById("main");
  function esc(s) { return String(s == null ? "" : s).replace(/[&<>"]/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]; }); }
  function money(v) { return Math.round(v).toLocaleString("ru-RU").replace(/,/g, " "); }
  function fmtDay(d) { return d ? L.ddmmyyyy(d) : ""; }
  function errBox(what) { return state.error[what] ? '<div class="msg err">' + esc(state.error[what]) + "</div>" : ""; }
  function loadingBox(what) { return state.loading[what] && !state.data[what] ? '<div class="empty"><span class="spin"></span> Загружаю…</div>' : ""; }
  function setTitle(t, sub) { document.getElementById("title").textContent = t; document.getElementById("subtitle").textContent = sub || ""; }

  /** Красная плашка «не платит» с суммой долга (только в приложении Сергия). */
  function debtBadge(client) {
    if (DRIVER) return "";
    var d = state.data.debts, r = d && d.byClient && d.byClient[String(client).toLowerCase()];
    if (!r || !/не платит/i.test(r.status) || r.total <= 0.5) return "";
    return '<span class="pill p-red">не платит ' + money(r.total) + " ₴</span> ";
  }
  function clientGroups(list, cls) {
    return L.groupByClient(list).map(function (g) {
      var f = Object.keys(g.formats).map(function (k) { return k + " — " + g.formats[k]; }).join(", ");
      return '<details class="card bar ' + cls + '"><summary><div class="row"><span class="big">' + esc(g.client) +
        '</span><span class="num">' + g.plates + ' пл.</span></div>' + (debtBadge(g.client) ? "<div>" + debtBadge(g.client) + "</div>" : "") +
        '<div class="muted">' + esc(f) + "</div></summary>" +
        '<div class="jobs">' + g.rows.map(function (r) {
          return '<div class="job">' + esc(r.name) + (r.operator ? " · " + esc(r.operator) : "") + (r.note ? " · " + esc(r.note) : "") + "</div>";
        }).join("") + "</div></details>";
    }).join("");
  }
  function isLink(a) { return /^https?:\/\//i.test(String(a).trim()); }
  /** Точка для маршрута: адрес как есть, а ссылку Карт превращаем в координаты (запоминаем). */
  async function routePoint(a) {
    if (!isLink(a)) return cityAddr(a);
    var key = "geo_" + a.trim();
    var c = pref(key);
    if (c) return c;
    try {
      var r = await http({ method: "GET", url: a.trim(), headers: { "User-Agent": "Mozilla/5.0" } });
      var src = (r.url || "") + " " + (r.body || "").slice(0, 200000);
      var m = /!3d(-?\d+\.\d+)!4d(-?\d+\.\d+)/.exec(src) || /@(-?\d+\.\d+),(-?\d+\.\d+)/.exec(src) ||
              /[?&](?:q|ll|query)=(-?\d+\.\d+)(?:,|%2C)(-?\d+\.\d+)/.exec(src);
      if (m) { c = m[1] + "," + m[2]; setPref(key, c); return c; }
    } catch (e) { /* без связи — пропустим */ }
    return null;
  }
  function cityAddr(a) { return /харк|харьк|kharkiv/i.test(a) ? a : a + ", Харків"; }
  function sumPlates(list) { return list.reduce(function (s, r) { return s + (r.fact || r.qty || 0); }, 0); }

  function renderOutput() {
    var d = state.data.output;
    setTitle("Вывод", d ? "журнал " + d.year + (state.loading.output ? " · обновляю…" : "") : "");
    var h = errBox("output") + loadingBox("output");
    if (!d) return h;
    var s = d.summary;
    var curDone = s.cur.done, prev = s.prev;
    var dd = function (x) { return String(x || "").slice(0, 5); };
    h += '<div class="stats">' +
      '<div class="stat"><div class="v" style="color:var(--green)">' + sumPlates(s.now) + '</div><div class="k">выводится</div></div>' +
      '<div class="stat"><div class="v" style="color:var(--blue)">' + sumPlates(curDone) + '</div><div class="k">выведено ' + esc(dd(s.cur.date)) + proofNote(s.cur.proofs) + "</div></div>" +
      (prev ? '<div class="stat"><div class="v" style="color:var(--muted)">' + sumPlates(prev.done) + '</div><div class="k">выведено ' + esc(dd(prev.date)) + proofNote(prev.proofs) + "</div></div>" : "") +
      "</div>";
    h += '<div class="sect"><span>Сейчас выводится</span><span>' + s.now.length + " работ</span></div>";
    h += s.now.length ? clientGroups(s.now, "green") : '<div class="empty">Зелёных строк нет</div>';
    h += '<div class="sect"><span>Выведено ' + esc(s.cur.date) + "</span><span>" + curDone.length + " работ · " + sumPlates(curDone) + " пл.</span></div>";
    h += proofList(s.cur.proofs);
    h += curDone.length ? clientGroups(curDone, "blue") : '<div class="empty">В этом дне пока ничего</div>';
    if (prev) {
      h += '<div class="sect"><span>Выведено ' + esc(prev.date) + "</span><span>" + prev.done.length + " работ · " + sumPlates(prev.done) + " пл.</span></div>";
      h += proofList(prev.proofs);
      h += prev.done.length ? clientGroups(prev.done, "blue") : '<div class="empty">—</div>';
    }
    h += '<div class="sect"><span>Ждут подтверждения заказчика</span><span>' + s.wait.length + " работ · " + sumPlates(s.wait) + " пл.</span></div>";
    h += s.wait.length ? clientGroups(s.wait, "yellow") : '<div class="empty">Нет</div>';
    return h;
  }

  function proofNote(list) {
    var n = sumPlates(list || []);
    return n ? '<br><span style="color:var(--yellow)">+ цветопр./плёнка ' + n + "</span>" : "";
  }
  function proofList(list) {
    if (!list || !list.length) return "";
    return '<div class="card bar yellow"><div class="row"><span class="big">🎞 Цветопроба / плёнка</span><span class="num">' + sumPlates(list) + " шт.</span></div>" +
      '<div class="jobs">' + list.map(function (r) { return '<div class="job">' + esc(r.name) + "</div>"; }).join("") + "</div></div>";
  }

  function outputFor(client) {
    var o = state.data.output;
    if (!o) return null;
    var k = client.toLowerCase();
    var f = function (list) { return sumPlates(list.filter(function (r) { return r.client.toLowerCase() === k; })); };
    return { now: f(o.summary.now), queue: f(o.summary.queue), done: f(o.summary.done) };
  }
  function outPills(client) {
    var o = outputFor(client);
    if (!o) return "";
    var p = [];
    if (o.done) p.push('<span class="pill p-blue">готово ' + o.done + "</span>");
    if (o.now) p.push('<span class="pill p-green">выводится ' + o.now + "</span>");
    if (o.queue) p.push('<span class="pill p-yellow">ждёт подтв. ' + o.queue + "</span>");
    return p.join(" ");
  }

  function renderDelivery() {
    var d = state.data.delivery;
    setTitle("Доставка", state.loading.delivery ? "обновляю…" : "");
    var h = errBox("delivery") + errBox("output") + loadingBox("delivery");
    if (!d) return h;
    var withMap = d.courier.filter(function (c) { return !c.done && d.mapAddrs[c.client.toLowerCase()]; });
    var left = d.courier.filter(function (c) { return !c.done; }).length;
    h += '<div class="sect"><span>Курьер по Харькову</span><span>осталось ' + left + " из " + d.courier.length + "</span></div>";
    var film = d.film || [];
    var bur = d.mapAddrs["бурунин"] || d.mapAddrs["burunin"];
    if (film.length) {
      h += '<div class="card bar yellow"><div class="big">🎞 Сначала к Бурунину</div>' +
        '<div class="muted">плёнка / цветопроба для: <b>' + film.map(function (f) { return esc(f.client) + (f.note ? " (" + esc(f.note) + ")" : ""); }).join(", ") + "</b></div>" +
        (bur ? '<div class="btns"><button class="btn sec" data-act="map" data-addr="' + esc(bur) + '">🗺 К Бурунину</button></div>'
             : '<div class="muted small">нет адреса Бурунина — добавьте в «адреса» строку «бурунин», столбец I</div>') + "</div>";
    }
    if (withMap.length) h += '<button class="btn wide" data-act="route">🗺 Маршрут по всем (' + Math.min(withMap.length + (film.length && bur ? 1 : 0), 10) + ")" + (film.length && bur ? " — сначала Бурунин" : "") + "</button>";
    h += d.courier.length ? d.courier.map(function (c) {
      var m = d.mapAddrs[c.client.toLowerCase()];
      if (c.done) {
        return '<div class="card bar green" style="opacity:.75"><div class="row"><span class="big">' + esc(c.client) +
          '</span><span class="pill p-green">доставлено ' + esc(c.done) + "</span></div>" +
          '<div class="btns"><button class="btn sec" data-act="undeliver" data-row="' + c.row + '">Отменить отметку</button></div></div>';
      }
      return '<div class="card' + (debtBadge(c.client) ? " bar red" : "") + '"><div class="row"><span class="big">' + esc(c.client) + "</span><span>" + (c.film ? '<span class="pill p-yellow">🎞 плёнка</span> ' : "") + outPills(c.client) + "</span></div>" +
        (debtBadge(c.client) ? "<div>" + debtBadge(c.client) + '<span class="small" style="color:var(--red)">везти после оплаты?</span></div>' : "") +
        (c.addr ? "<div>🔑 " + esc(c.addr) + "</div>" : "") +
        (c.time ? '<div class="muted">🕑 ' + esc(c.time) + "</div>" : "") +
        (m ? '<div class="btns"><button class="btn sec" data-act="map" data-addr="' + esc(m) + '">🗺 ' + (isLink(m) ? "Открыть в Картах" : esc(m)) + "</button></div>"
           : '<div class="muted small">нет адреса для карты — впишите в «доставка» → «адреса», столбец I</div>') +
        callButtons(c.client) +
        '<div class="btns"><button class="btn ok" data-act="deliver" data-row="' + c.row + '" data-client="' + esc(c.client) + '">✓ Доставлено</button></div></div>';
    }).join("") : '<div class="empty">Список доставки пуст</div>';
    if (DRIVER) return h;
    var np = d.plates;
    h += '<div class="sect"><span>Новой Почтой (пластины)</span><span>' + np.length + "</span></div>";
    h += np.length ? np.map(function (c) {
      return '<div class="card"><div class="row"><span class="big">' + esc(c.client) + "</span><span>" + outPills(c.client) + "</span></div>" +
        '<div class="muted">' + esc(c.addr || (d.addrs[c.client.toLowerCase()] || {}).addr || "адрес не указан") + "</div></div>";
    }).join("") : '<div class="empty">Нет</div>';
    return h;
  }

  var debtFilter = { q: "", mode: "debt" }, moneyTab = "debts";
  function moneyTabs() {
    return '<div class="tabs2">' + [["debts", "Долги"], ["pays", "Оплаты"], ["sklad", "Склад"]].map(function (m) {
      return '<button data-moneytab="' + m[0] + '" class="' + (moneyTab === m[0] ? "on" : "") + '">' + m[1] + "</button>";
    }).join("") + "</div>";
  }
  function renderMoney() {
    if (moneyTab === "pays") return moneyTabs() + renderPays();
    if (moneyTab === "sklad") return moneyTabs() + renderSklad();
    return moneyTabs() + renderDebts();
  }
  function renderPays() {
    setTitle("Оплаты", "из «Касса 2027»" + (state.loading.kassa ? " · обновляю…" : ""));
    var h = errBox("kassa") + loadingBox("kassa");
    var k = state.data.kassa;
    if (!k) return h;
    var days = [], seen = {};
    k.pays.slice().reverse().forEach(function (p) { if (p.date && !seen[p.date]) { seen[p.date] = 1; days.push(p.date); } });
    days.sort(function (a, b) { return (L.parseDate(b) || 0) - (L.parseDate(a) || 0); });
    days.slice(0, 3).forEach(function (day, n) {
      var list = k.pays.filter(function (p) { return p.date === day; });
      var grn = list.reduce(function (s, p) { return s + (p.kurs ? 0 : p.grn); }, 0);
      var usd = list.reduce(function (s, p) { return s + p.usd + (p.kurs ? (p.ue || (p.grn / p.kurs)) : 0); }, 0);
      var byW = {};
      list.forEach(function (p) { byW[p.wallet] = (byW[p.wallet] || 0) + p.grn + (p.usd ? 0 : 0); });
      h += '<div class="sect"><span>' + (day === L.ddmmyyyy(new Date()) ? "Сегодня " : "") + esc(day) + "</span><span>" +
        money(grn) + " ₴" + (usd > 0.005 ? " + $" + (Math.round(usd * 100) / 100) : "") + "</span></div>";
      h += '<div class="muted small" style="margin:0 4px 8px">' + Object.keys(byW).map(function (w) { return esc(w) + ": " + money(byW[w]) + " ₴"; }).join(" · ") + "</div>";
      h += list.map(function (p) {
        var amt = p.grn ? money(p.grn) + " ₴" : "";
        if (p.usd) amt += (amt ? " + " : "") + "$" + p.usd;
        if (p.kurs) amt += " (курс " + p.kurs + " → $" + (Math.round((p.ue || p.grn / p.kurs) * 100) / 100) + ")";
        return '<div class="card"><div class="row"><span class="big">' + esc(p.client || p.payer || "—") + '</span><span class="num">' + esc(amt) + "</span></div>" +
          '<div class="muted small">' + esc([p.wallet, p.payer && p.client ? p.payer : "", p.note].filter(Boolean).join(" · ")) + "</div></div>";
      }).join("");
    });
    if (!days.length) h += '<div class="empty">Оплат нет</div>';
    return h;
  }
  function renderSklad() {
    var d = state.data.debts;
    setTitle("Склад", d && d.sklad && d.sklad.updated ? "обновлено " + d.sklad.updated : "");
    var h = errBox("debts") + loadingBox("debts");
    if (!d) return h;
    var rows = d.sklad.rows;
    if (!rows.length) return h + '<div class="empty">Нет данных — выгрузка склада появится после сохранения «сводного» на компьютере</div>';
    var low = rows.filter(function (r) { return r.left < 0 || (r.min && r.left < r.min); });
    if (low.length) h += '<div class="msg err">ЗАКАЗАТЬ / проверить: ' + low.map(function (r) { return esc(r.name) + " (" + money(r.left) + ")"; }).join(", ") + "</div>";
    var cats = [];
    rows.forEach(function (r) { if (cats.indexOf(r.cat) < 0) cats.push(r.cat); });
    cats.forEach(function (c) {
      h += '<div class="sect"><span>' + esc(c || "прочее") + "</span><span></span></div>";
      h += rows.filter(function (r) { return r.cat === c; }).map(function (r) {
        var bad = r.left < 0 || (r.min && r.left < r.min);
        return '<div class="card bar ' + (bad ? "red" : "green") + '"><div class="row"><span class="big">' + esc(r.name) + '</span><span class="num"' +
          (bad ? ' style="color:var(--red)"' : "") + ">" + money(r.left) + " " + esc(r.unit) + "</span></div>" +
          ((r.min || r.fact) ? '<div class="muted small">' + [r.min ? "мин. " + money(r.min) : "", r.fact ? "факт " + r.fact + (r.factDate ? " на " + r.factDate : "") : ""].filter(Boolean).map(esc).join(" · ") + "</div>" : "") +
          (r.left < 0 ? '<div class="small" style="color:var(--red)">минус — проверьте остаток на начало года или пересчёт</div>' : "") + "</div>";
      }).join("");
    });
    return h;
  }
  function renderDebts() {
    var d = state.data.debts;
    setTitle("Долги клиентов", d && d.updated ? "обновлено " + d.updated : (state.loading.debts ? "загружаю…" : ""));
    var h = errBox("debts") + loadingBox("debts");
    if (!d) return h;
    var rows = d.rows.filter(function (r) {
      if (debtFilter.q && r.client.toLowerCase().indexOf(debtFilter.q.toLowerCase()) < 0) return false;
      if (debtFilter.mode === "debt") return r.total > 0.5;
      if (debtFilter.mode === "bad") return /не платит/i.test(r.status) && r.total > 0.5;
      return Math.abs(r.total) > 0.5;
    });
    var total = d.rows.filter(function (r) { return r.total > 0.5; }).reduce(function (s, r) { return s + r.total; }, 0);
    var bad = d.rows.filter(function (r) { return /не платит/i.test(r.status) && r.total > 0.5; }).reduce(function (s, r) { return s + r.total; }, 0);
    h += '<div class="card"><div class="muted">Всего должны (в грн по курсу)</div><div class="debt-total">' + money(total) + " ₴</div>" +
      '<div class="muted">из них «не платит»: <b style="color:var(--red)">' + money(bad) + " ₴</b></div></div>";
    h += '<div class="tabs2">' + [["debt", "Должны"], ["bad", "Не платят"], ["all", "Все"]].map(function (m) {
      return '<button data-debtmode="' + m[0] + '" class="' + (debtFilter.mode === m[0] ? "on" : "") + '">' + m[1] + "</button>";
    }).join("") + "</div>";
    h += '<input class="search" id="debtq" placeholder="Поиск заказчика" value="' + esc(debtFilter.q) + '">';
    h += rows.map(function (r) {
      var badr = /не платит/i.test(r.status);
      var cls = r.total < 0 ? "blue" : badr ? "red" : "green";
      var parts = [];
      if (Math.abs(r.uah) > 0.5) parts.push(money(r.uah) + " ₴");
      if (Math.abs(r.usd) > 0.005) parts.push("$" + (Math.round(r.usd * 100) / 100).toLocaleString("ru-RU"));
      return '<div class="card bar ' + cls + '"><div class="row"><span class="big">' + esc(r.client) + '</span><span class="num">' +
        money(r.total) + " ₴</span></div>" +
        '<div class="row muted"><span>' + esc(parts.join(" + ")) + (r.days ? " · " + esc(r.days) + " дн. без оплаты" : "") + "</span>" +
        (r.status ? '<span class="pill ' + (badr ? "p-red" : r.total < 0 ? "p-blue" : "p-green") + '">' + esc(r.status) + "</span>" : "") + "</div>" +
        '<div class="muted small">оплата: ' + esc(r.lastPay || "—") + " · вывод: " + esc(r.lastOut || "—") + "</div>" + callButtons(r.client) + "</div>";
    }).join("") || '<div class="empty">Нет</div>';
    if (d.source) h += '<div class="muted small" style="text-align:center">' + esc(d.source) + "</div>";
    return h;
  }

  // ───────── Нова Пошта ─────────
  var npMsg = null;
  function npCfg() {
    var c = {};
    ["sender_city", "sender_warehouse", "description", "plates_description", "payment_method"].forEach(function (k) { c[k] = pref(k); });
    return c;
  }
  var npClient = null;
  function getNP() {
    var key = pref("np_key");
    if (!npClient || npClient.key !== key) npClient = new L.NovaPoshta(key, httpJson);
    return npClient;
  }

  function renderNP() {
    var d = state.data.delivery;
    setTitle("Нова Пошта", state.loading.delivery ? "обновляю…" : "");
    var h = (npMsg ? '<div class="msg ' + npMsg.cls + '">' + npMsg.html + "</div>" : "") + errBox("delivery") + loadingBox("delivery");
    if (!pref("np_key")) h += '<div class="msg info">Чтобы создавать ТТН, загрузите np_config.json или введите API-ключ в Настройках.</div>';
    if (!d) return h;
    h += '<button class="btn wide" data-act="newship">＋ Новая посылка</button>';
    var todo = d.ships.filter(function (s) { return s.status.trim() === STATUS_TODO && !s.ttn.trim(); });
    h += '<div class="sect"><span>К отправке (лист «отправки»)</span><span>' + todo.length + "</span></div>";
    h += todo.length ? todo.map(function (s) {
      var miss = L.missingFields(s);
      return '<div class="card bar ' + (miss.length ? "red" : "yellow") + '"><div class="row"><span class="big">' + esc(s.name || s.client) +
        '</span><span class="muted">' + esc(s.date) + "</span></div>" +
        '<div class="muted">' + esc([s.city, s.kind, s.place].filter(Boolean).join(", ")) + " · " + esc(s.weight) + " кг · " + esc(s.client) + "</div>" +
        (miss.length ? '<div class="small" style="color:var(--red)">не хватает: ' + esc(miss.join(", ")) + "</div>" : "") +
        '<div class="btns"><button class="btn sec" data-act="editship" data-row="' + s.row + '">Изменить</button>' +
        '<button class="btn" data-act="createship" data-row="' + s.row + '"' + (miss.length ? " disabled" : "") + ">Создать ТТН</button></div></div>";
    }).join("") : '<div class="empty">Нет строк «к отправке»</div>';

    var par = d.parus || [];
    h += '<div class="sect"><span>Заказы «Парус» (галочка «отправить»)</span><span>' + par.length + "</span></div>";
    if (d.parusErr) h += '<div class="msg err">«Парус»: ' + esc(d.parusErr) + "</div>";
    h += par.length ? par.map(function (p) {
      var miss = L.missingFields(Object.assign({ kind: p.kind || "" }, p));
      return '<div class="card bar ' + (miss.length ? "yellow" : "green") + '"><div class="row"><span class="big">' + esc(p.client) +
        '</span><span class="muted">' + p.orderRows.length + " зак.</span></div>" +
        '<div class="muted">' + esc(p.addr) + "</div>" +
        '<div class="muted small">' + esc(p.what) + "</div>" +
        '<div class="muted small">' + [p.weight ? "вес " + p.weight + " кг" : "вес вписать вручную", "оценка " + p.cost].map(esc).join(" · ") +
        (miss.length ? ' · <span style="color:var(--red)">проверить: ' + esc(miss.join(", ")) + "</span>" : "") + "</div>" +
        '<div class="btns"><button class="btn" data-act="parusship" data-id="' + p.id + '">Оформить ТТН</button></div></div>';
    }).join("") : '<div class="empty">Нет заказов с галочкой «отправить»</div>';

    h += '<div class="sect"><span>Пластины (лист «нова пошта»)</span><span>' + d.plates.length + "</span></div>";
    h += d.plates.length ? d.plates.map(function (p) {
      return '<div class="card bar ' + (p.send ? "green" : "") + '"><div class="row"><span class="big">' + esc(p.client) + "</span><span>" +
        (p.send ? '<span class="pill p-green">отправить</span>' : "") + " " + outPills(p.client) + "</span></div>" +
        '<div class="muted">' + esc(p.addr || (d.addrs[p.client.toLowerCase()] || {}).addr || "адрес не указан") + "</div>" +
        '<div class="muted small">' + [p.weight && "вес " + p.weight, (p.len || p.wid) && (p.len + "×" + p.wid + "×" + p.hei + " см"), p.cost && "оценка " + p.cost].filter(Boolean).map(esc).join(" · ") + "</div>" +
        '<div class="btns"><button class="btn" data-act="plateship" data-row="' + p.row + '">Оформить ТТН</button></div></div>';
    }).join("") : '<div class="empty">Нет</div>';

    var done = d.ships.filter(function (s) { return s.ttn.trim(); }).slice(-15).reverse();
    loadTracking(done);
    h += '<div class="sect"><span>Последние ТТН</span><span></span></div>';
    h += done.map(function (s) {
      var t = track[s.ttn.replace(/^'/, "")];
      return '<div class="card' + (t && t.warn ? " bar red" : "") + '"><div class="row"><span class="big">' + esc(s.name) + '</span><span class="muted">' + esc(s.date) + "</span></div>" +
        (t ? '<div><span class="pill ' + t.cls + '">' + esc(t.text) + "</span>" + (t.warn ? ' <span class="small" style="color:var(--red)">' + esc(t.warn) + "</span>" : "") + "</div>" : "") +
        '<div class="row"><span class="num">' + esc(s.ttn.replace(/^'/, "")) + '</span><span class="muted">' + esc(s.city) + "</span></div>" +
        (s.note ? '<div class="muted small">' + esc(s.note) + "</div>" : "") +
        '<div class="btns"><button class="btn sec" data-act="label" data-ttn="' + esc(s.ttn.replace(/^'/, "")) + '" data-name="' + esc(s.name) + '">Наклейка PDF</button></div></div>';
    }).join("") || '<div class="empty">Пока нет</div>';
    return h;
  }

  // ───────── Статус посылок Новой Почты ─────────
  var track = {}, trackAt = 0, trackBusy = false;
  function trackInfo(x) {
    var code = parseInt(x.StatusCode, 10), text = x.Status || "", cls = "p-blue", warn = "";
    if ([9, 10, 11].indexOf(code) >= 0) { cls = "p-green"; text = "получена"; }
    else if ([7, 8].indexOf(code) >= 0) {
      cls = "p-yellow"; text = "в отделении";
      var arr = String(x.ActualDeliveryDate || x.RecipientDateTime || "").slice(0, 10);
      var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(arr);
      if (m) {
        var days = Math.floor((Date.now() - new Date(+m[1], +m[2] - 1, +m[3])) / 86400000);
        text += " " + days + " дн.";
        if (days >= 3) warn = "лежит " + days + " дн. — позвоните получателю";
      }
      if (x.DatePayedKeeping) warn = (warn ? warn + "; " : "") + "платное хранение с " + String(x.DatePayedKeeping).slice(0, 10);
    }
    else if ([102, 103, 108, 105].indexOf(code) >= 0) { cls = "p-red"; text = "отказ / возврат"; warn = x.Status || ""; }
    else if ([2, 3].indexOf(code) >= 0) { cls = "p-red"; }
    else if (code === 1) { text = "создана, не отправлена"; }
    else { text = "в пути"; }
    return { text: text, cls: cls, warn: warn, code: code };
  }
  async function loadTracking(list) {
    if (trackBusy || !pref("np_key") || Date.now() - trackAt < 120000) return;
    trackBusy = true;
    try {
      var docs = list.map(function (s) {
        var o = { DocumentNumber: s.ttn.replace(/^'/, "") };
        if (s.phone) o.Phone = String(s.phone).replace(/\D/g, "");
        return o;
      });
      if (!docs.length) return;
      var res = await getNP().call("TrackingDocument", "getStatusDocuments", { Documents: docs });
      res.forEach(function (x) { track[x.Number] = trackInfo(x); });
      trackAt = Date.now();
      if (state.tab === "np") render();
    } catch (e) { /* статус не обязателен */ } finally { trackBusy = false; }
  }

  // форма посылки
  var formState = null;
  function knownByPhone(phone) {
    var d = state.data.delivery;
    if (!d || !phone) return null;
    var p = String(phone).replace(/\D/g, "").slice(-10);
    for (var i = d.ships.length - 1; i >= 0; i--) {
      var s = d.ships[i];
      if (s.name && s.city && String(s.phone).replace(/\D/g, "").slice(-10) === p) return s;
    }
    return null;
  }
  function openForm(src) {
    var d = state.data.delivery;
    var f = { seats: "1", payer: "получатель", cod: "", what: "", client: "", addr: "",
              name: "", phone: "", city: "", kind: "отделение", place: "", weight: "", len: "", wid: "", hei: "", cost: "" };
    if (src.shipRow) {
      var s = d.ships.filter(function (x) { return x.row === src.shipRow; })[0];
      Object.keys(f).forEach(function (k) { if (s[k] !== undefined && s[k] !== "") f[k] = String(s[k]).replace(/^'/, ""); });
      f.shipRow = s.row;
    } else if (src.plateRow) {
      var p = d.plates.filter(function (x) { return x.row === src.plateRow; })[0];
      var addr = p.addr || (d.addrs[p.client.toLowerCase()] || {}).addr || "";
      var a = L.parseAddress(addr);
      var k = knownByPhone(a.phone);
      if (k) { a.name = k.name; a.city = k.city; a.kind = k.kind || a.kind; a.place = String(k.place).replace(/^'/, "") || a.place; }
      Object.assign(f, a, { client: p.client, addr: addr, what: "пластины", weight: p.weight, len: p.len, wid: p.wid, hei: p.hei,
        cost: p.cost || "200", plateRow: p.row });
    }
    if (src.parusId) {
      var q = d.parus.filter(function (x) { return x.id === src.parusId; })[0];
      Object.assign(f, { client: q.client, addr: q.addr, what: q.what, name: q.name, phone: q.phone, city: q.city,
        kind: q.kind || "отделение", place: q.place, weight: q.weight, cost: q.cost, orderRows: q.orderRows });
      // поштомат для визиток — коробка 21×10×10, как в программе на компьютере
      if (f.kind === "поштомат" && !L.isPlates(f)) { f.len = f.len || "21"; f.wid = f.wid || "10"; f.hei = f.hei || "10"; }
    }
    formState = f;
    renderForm();
  }
  var KINDS = ["отделение", "поштомат", "адрес"];
  function fld(k, label, type) {
    return '<div><label class="f">' + label + '</label><input data-f="' + k + '" ' + (type ? 'inputmode="' + type + '" ' : "") +
      'value="' + esc(formState[k]) + '"></div>';
  }
  function renderForm(msg) {
    var f = formState, o = document.getElementById("overlay");
    if (!f) { o.innerHTML = ""; return; }
    var d = state.data.delivery || { orgs: {} };
    var org = d.orgs[String(f.client).trim().toLowerCase()];
    o.innerHTML = '<div class="sheet"><header><button class="iconbtn" data-act="closeform">✕</button><div style="flex:1"><h1>' +
      (f.shipRow ? "Посылка (строка " + f.shipRow + ")" : f.orderRows ? "Заказы «Парус»: строки " + f.orderRows.join(", ") : "Новая посылка") + "</h1></div></header><main>" +
      (msg ? '<div class="msg ' + msg.cls + '">' + msg.html + "</div>" : "") +
      '<div class="card">' +
      fld("client", "Заказчик") +
      (org ? '<div class="msg info small" style="margin-top:8px">Получатель — организация: ' + esc(org) + "</div>" : "") +
      '<label class="f">Адрес как есть (вставьте — разберу сам)</label><textarea data-f="addr">' + esc(f.addr) + "</textarea>" +
      '<div class="btns"><button class="btn sec" data-act="parseaddr">Разобрать адрес</button></div>' +
      fld("name", "Получатель (ФИО)") + fld("phone", "Телефон", "tel") + fld("city", "Город (если несколько — с областью)") +
      '<label class="f">Куда</label><select data-f="kind">' + KINDS.map(function (k) {
        return "<option" + (f.kind === k ? " selected" : "") + ">" + k + "</option>"; }).join("") + "</select>" +
      fld("place", "№ отделения / поштомата / адрес") +
      '<div class="grid2">' + fld("weight", "Вес, кг", "decimal") + fld("cost", "Оценка, грн", "numeric") + "</div>" +
      '<div class="grid3">' + fld("len", "Длина, см", "numeric") + fld("wid", "Ширина, см", "numeric") + fld("hei", "Высота, см", "numeric") + "</div>" +
      '<div class="grid2">' + fld("seats", "Мест", "numeric") +
      '<div><label class="f">Доставку платит</label><select data-f="payer">' + ["получатель", "отправитель"].map(function (k) {
        return "<option" + (f.payer === k ? " selected" : "") + ">" + k + "</option>"; }).join("") + "</select></div></div>" +
      fld("what", "Что отправляем") +
      "</div>" +
      '<button class="btn ok wide" data-act="submitform">Создать ТТН</button>' +
      '<div class="muted small" style="margin:10px 4px">ТТН создаётся сразу в кабинете Новой Почты. Наклейка сохранится в «Загрузки/накладные Новая почта»' +
      (pref("drive_refresh") ? " и на Google Диск." : ".") + "</div></main></div>";
  }
  function readForm() {
    document.querySelectorAll("#overlay [data-f]").forEach(function (el) { formState[el.getAttribute("data-f")] = el.value; });
  }

  async function createTTN(row) {
    var d = state.data.delivery;
    var np = getNP();
    var cfg = npCfg();
    row = Object.assign({}, row);
    row.org = d.orgs[String(row.client || "").trim().toLowerCase()] || "";
    var miss = L.missingFields(row);
    if (miss.length) throw new L.RowError("не хватает: " + miss.join(", "));
    var sender = await np.sender(cfg);
    var doc = await L.buildDocument(np, row, sender, cfg, new Date());
    var res = (await np.call("InternetDocument", "save", doc.props))[0];
    var ttn = String(res.IntDocNumber);
    var cost = res.CostOnSite != null ? res.CostOnSite : "?";
    var fname = L.safeFilename(doc.label + " " + ttn) + ".pdf";
    var note = "доставка " + cost + " грн; наклейка: " + fname + " (телефон)";
    // запись в таблицу
    var writeErr = null;
    try { await writeShipment(row, ttn, note); } catch (e) { writeErr = e.message; }
    var lab = await saveLabel(ttn, fname);
    return { ttn: ttn, cost: cost, summary: doc.summary, label: lab, writeErr: writeErr };
  }

  async function writeShipment(row, ttn, note) {
    var d = state.data.delivery, id = pref("delivery_id"), sh = pref("ship_sheet");
    var ix = d.ix, width = d.width;
    var last = colA1(width - 1);
    if (row.shipRow) {
      var data = [];
      [["ttn", "'" + ttn], ["status", STATUS_DONE], ["note", note]].forEach(function (p) {
        if (ix[p[0]] >= 0) data.push({ range: "'" + sh + "'!" + colA1(ix[p[0]]) + row.shipRow, values: [[p[1]]] });
      });
      // если в форме что-то исправили — запишем и это
      ["name", "phone", "city", "kind", "place", "weight", "len", "wid", "hei", "cost", "seats", "payer"].forEach(function (k) {
        if (ix[k] >= 0) {
          var v = String(row[k] == null ? "" : row[k]);
          if (k === "phone" || k === "place") v = v ? "'" + v : "";
          data.push({ range: "'" + sh + "'!" + colA1(ix[k]) + row.shipRow, values: [[v]] });
        }
      });
      await batchValues(id, data);
    } else {
      var cur = await values(id, sh, "A1:A2000");
      var n = cur.length + 1;
      var r = new Array(width).fill("");
      var put = function (k, v) { if (ix[k] >= 0) r[ix[k]] = v; };
      put("date", L.ddmmyyyy(new Date())); put("client", row.client); put("addr", row.addr); put("what", row.what);
      put("name", row.name); put("phone", row.phone ? "'" + row.phone : ""); put("city", row.city); put("kind", row.kind);
      put("place", row.place ? "'" + row.place : ""); put("seats", row.seats || 1); put("weight", row.weight);
      put("len", row.len); put("wid", row.wid); put("hei", row.hei); put("cost", row.cost); put("payer", row.payer || "получатель");
      put("status", STATUS_DONE); put("ttn", "'" + ttn); put("note", note);
      if (row.orderRows) put("orders", "'" + row.orderRows.join(", "));
      await updateValues(id, sh, "A" + n + ":" + last + n, [r]);
      if (row.plateRow) await updateValues(id, pref("plates_sheet"), "E" + row.plateRow, [[false]]);
      if (row.orderRows) await markParusDone(row.orderRows, row.client);
    }
  }

  /** Снять галочки «отправить» и покрасить строки заказов в зелёный (только если заказчик тот же). */
  async function markParusDone(orderRows, client) {
    var pid = pref("parus_id");
    var meta = await gapi("GET", SHEETS + pid + "?fields=" + encodeURIComponent("sheets.properties(sheetId,title)"));
    var sheetId = (meta.sheets || []).map(function (x) { return x.properties; })
      .filter(function (p) { return p.title === "заказы"; })[0].sheetId;
    var head = ((await values(pid, "заказы", "A1:Z1"))[0] || []).map(function (h) { return String(h).trim().toLowerCase(); });
    var ic = head.indexOf(ORD.client), is = head.indexOf(ORD.send);
    var url = SHEETS + pid + "/values:batchGet?" + orderRows.map(function (r) { return "ranges=" + rng("заказы", "A" + r + ":" + colA1(head.length - 1) + r); }).join("&");
    var got = (await gapi("GET", url)).valueRanges || [];
    var ok = orderRows.filter(function (r, k) {
      var v = (got[k].values || [[]])[0];
      return !client || String(v[ic] || "").trim().toLowerCase() === String(client).trim().toLowerCase();
    });
    if (!ok.length) return;
    await batchValues(pid, ok.map(function (r) { return { range: "'заказы'!" + colA1(is) + r, values: [[false]] }; }));
    await gapi("POST", SHEETS + pid + ":batchUpdate", { requests: ok.map(function (r) {
      return { repeatCell: {
        range: { sheetId: sheetId, startRowIndex: r - 1, endRowIndex: r, startColumnIndex: 0, endColumnIndex: head.length },
        cell: { userEnteredFormat: { backgroundColor: GREEN_ORDER } }, fields: "userEnteredFormat.backgroundColor" } };
    }) });
  }

  // ───────── Наклейка: телефон + Google Диск ─────────
  async function saveLabel(ttn, fname) {
    var np = getNP();
    var r = await http({ method: "GET", url: np.labelUrl(ttn), binary: true });
    if (r.status !== 200 || !r.bodyBase64 || r.bodyBase64.indexOf("JVBER") !== 0) return { error: "Новая Почта не отдала наклейку (попробуйте позже кнопкой «Наклейка PDF»)" };
    var saved = await nat("savePdf", fname, r.bodyBase64);
    var out = { uri: saved.uri, error: saved.error };
    if (pref("drive_refresh")) {
      try { out.drive = await driveUpload(fname, r.bodyBase64); } catch (e) { out.driveErr = e.message; }
    }
    return out;
  }

  async function driveToken() {
    var t = tokens.drive;
    if (t && t.exp > Date.now() + 60000) return t.token;
    var r = await http({ method: "POST", url: "https://oauth2.googleapis.com/token",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form({ client_id: pref("drive_client_id"), client_secret: pref("drive_client_secret"),
                   refresh_token: pref("drive_refresh"), grant_type: "refresh_token" }) });
    var j = JSON.parse(r.body);
    if (!j.access_token) throw new Error("Google Диск: войдите заново (Настройки) — " + (j.error_description || j.error));
    tokens.drive = { token: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 };
    return j.access_token;
  }
  async function driveApi(method, url, body, extraHeaders, rawB64) {
    var tok = await driveToken();
    var req = { method: method, url: url, headers: Object.assign({ Authorization: "Bearer " + tok }, extraHeaders || {}) };
    if (rawB64) req.bodyBase64 = rawB64;
    else if (body !== undefined) { req.headers["Content-Type"] = "application/json"; req.body = JSON.stringify(body); }
    var r = await http(req);
    var j = {};
    try { j = JSON.parse(r.body || "{}"); } catch (e) { /* */ }
    if (r.status >= 400) throw new Error("Google Диск: " + ((j.error && j.error.message) || r.status));
    return j;
  }
  async function driveFolder() {
    var id = pref("drive_folder_id");
    if (id) {
      try {
        var f = await driveApi("GET", "https://www.googleapis.com/drive/v3/files/" + id + "?fields=id,trashed");
        if (!f.trashed) return id;
      } catch (e) { /* создадим заново */ }
    }
    var c = await driveApi("POST", "https://www.googleapis.com/drive/v3/files?fields=id",
      { name: pref("drive_folder"), mimeType: "application/vnd.google-apps.folder" });
    setPref("drive_folder_id", c.id);
    return c.id;
  }
  async function driveUpload(fname, b64) {
    var folder = await driveFolder();
    var boundary = "ctp" + Date.now();
    var meta = JSON.stringify({ name: fname, parents: [folder], mimeType: "application/pdf" });
    var bin = "--" + boundary + "\r\nContent-Type: application/json; charset=UTF-8\r\n\r\n" + unescape(encodeURIComponent(meta)) +
      "\r\n--" + boundary + "\r\nContent-Type: application/pdf\r\n\r\n" + atob(b64) + "\r\n--" + boundary + "--";
    var j = await driveApi("POST", "https://www.googleapis.com/upload/drive/v3/files?uploadType=multipart&fields=id,webViewLink",
      undefined, { "Content-Type": "multipart/related; boundary=" + boundary }, btoa(bin));
    return j.webViewLink || j.id;
  }

  function resultHtml(r) {
    var h = "ТТН <b>" + esc(r.ttn) + "</b> создана. " + esc(r.summary) + ". Доставка " + esc(r.cost) + " грн.";
    if (r.writeErr) h += '<br><span style="color:var(--red)">В таблицу не записалось: ' + esc(r.writeErr) + " — впишите номер вручную.</span>";
    var lab = r.label || {};
    if (lab.error) h += '<br><span style="color:var(--red)">' + esc(lab.error) + "</span>";
    if (lab.uri) h += '<div class="btns"><button class="btn sec" data-act="openpdf" data-uri="' + esc(lab.uri) + '">Открыть наклейку</button>' +
      '<button class="btn sec" data-act="sharepdf" data-uri="' + esc(lab.uri) + '">Отправить</button></div>';
    if (lab.drive) h += '<div class="small">Сохранено на Google Диск, папка «' + esc(pref("drive_folder")) + "».</div>";
    if (lab.driveErr) h += '<div class="small" style="color:var(--red)">' + esc(lab.driveErr) + "</div>";
    return h;
  }

  // Файл настроек: ctp_phone.json (всё сразу), service_account.json или np_config.json
  function importSettings(j, raw) {
    var got = [];
    var sa = j.service_account || (j.private_key && j.client_email ? j : null);
    if (sa) {
      if (!sa.private_key || !sa.client_email) throw new Error("Это не ключ сервисного аккаунта Google");
      setPref("sa_json", sa === j ? raw : JSON.stringify(sa)); tokens = {};
      got.push("ключ Google (" + sa.client_email + ")");
    }
    var np = j.np || (j.api_key ? j : null);
    if (np && np.api_key) {
      setPref("np_key", np.api_key);
      ["sender_city", "sender_warehouse", "description", "plates_description", "payment_method"].forEach(function (k) { if (np[k]) setPref(k, String(np[k])); });
      npClient = null;
      got.push("Нова Пошта");
    }
    if (j.drive_client_id && j.drive_client_secret) {
      if (pref("drive_client_id") !== j.drive_client_id) setPref("drive_refresh", "");
      setPref("drive_client_id", j.drive_client_id);
      setPref("drive_client_secret", j.drive_client_secret);
      got.push("Google Диск (осталось нажать «Войти в Google Диск»)");
    }
    return got;
  }

  // ───────── Настройки ─────────
  var setMsg = null, deviceFlow = null, driveMsg = null, pollWake = null;
  function renderSettings() {
    setTitle("Настройки", N ? "версия " + N.version() : "");
    if (DRIVER) {
      var sa0 = {};
      try { sa0 = JSON.parse(pref("sa_json") || "{}"); } catch (e) { /* */ }
      return (setMsg ? '<div class="msg ' + setMsg.cls + '">' + setMsg.html + "</div>" : "") +
        '<button class="btn wide" data-act="pick">Загрузить файл водителя (ctp_driver.json)</button>' +
        '<div class="card" style="margin-top:10px"><div class="big">Ключ</div><div class="muted">' +
        (sa0.client_email ? "✓ загружен" : "не загружен — файл даст Сергій") + "</div></div>" +
        '<button class="btn wide" data-act="test">Проверить доступ</button>';
    }
    var sa = {};
    try { sa = JSON.parse(pref("sa_json") || "{}"); } catch (e) { /* */ }
    var h = setMsg ? '<div class="msg ' + setMsg.cls + '">' + setMsg.html + "</div>" : "";
    h += '<button class="btn wide" data-act="pick">Загрузить файл настроек (ctp_phone.json)</button>' +
      '<div class="muted small" style="margin:6px 4px 10px">Файл лежит на F:\\ctp-phone ключ. Подходят и service_account.json, np_config.json по отдельности.</div>';
    h += '<div class="card"><div class="big">Ключ Google</div>' +
      '<div class="muted">' + (sa.client_email ? "✓ " + esc(sa.client_email) : "не загружен") + "</div></div>";
    var key = pref("np_key");
    h += '<div class="card"><div class="big">Нова Пошта</div>' +
      '<div class="muted">' + (key ? "✓ ключ …" + esc(key.slice(-6)) + ", отправка: " + esc(pref("sender_city")) + ", відд. №" + esc(pref("sender_warehouse")) : "ключ не введён") + "</div>" +
      '<label class="f">или API-ключ вручную</label><input data-pref="np_key" value="' + esc(key) + '"></div>';
    h += '<div class="card"><div class="big">Таблицы</div>' +
      '<label class="f">Журналы по годам (год=ссылка или ID). С нового года берётся строка этого года.</label>' +
      '<textarea data-pref="journals" rows="3">' + esc(pref("journals")) + "</textarea>" +
      '<label class="f">Лист журнала</label><input data-pref="journal_sheet" value="' + esc(pref("journal_sheet")) + '">' +
      '<label class="f">Книга «доставка» (ID)</label><input data-pref="delivery_id" value="' + esc(pref("delivery_id")) + '">' +
      '<label class="f">Книга «Парус» (ID)</label><input data-pref="parus_id" value="' + esc(pref("parus_id")) + '">' +
      '<label class="f">Таблица долгов «телефон — долги» (ID)</label><input data-pref="debts_id" value="' + esc(pref("debts_id")) + '"></div>';
    var drive = pref("drive_refresh");
    h += '<div class="card"><div class="big">Google Диск для наклеек</div>' +
      '<div class="muted">' + (drive ? "✓ подключён, папка «" + esc(pref("drive_folder")) + "»" : "не подключён — наклейки сохраняются только в телефон") + "</div>" +
      '<label class="f">OAuth Client ID (тип «TV and Limited Input»)</label><input data-pref="drive_client_id" value="' + esc(pref("drive_client_id")) + '">' +
      '<label class="f">Client secret</label><input data-pref="drive_client_secret" value="' + esc(pref("drive_client_secret")) + '">' +
      '<label class="f">Папка на Диске</label><input data-pref="drive_folder" value="' + esc(pref("drive_folder")) + '">' +
      (driveMsg ? '<div class="msg err" style="margin-top:10px">' + esc(driveMsg) + "</div>" : "") +
      (deviceFlow ? '<div class="msg info" style="margin-top:10px">Откройте <b>' + esc(deviceFlow.verification_url) + "</b>, войдите в свой Google-аккаунт и введите код:" +
        '<div class="code">' + esc(deviceFlow.user_code) + '</div><span class="spin"></span> жду подтверждения…</div>' : "") +
      '<div class="btns"><button class="btn sec" data-act="drivelogin">' + (drive ? "Войти заново" : "Войти в Google Диск") + "</button>" +
      (drive ? '<button class="btn sec" data-act="drivelogout">Отключить</button>' : "") + "</div></div>";
    if (N && N.setNotify) {
      var on = pref("notify_on") !== "0";
      h += '<div class="card"><div class="big">Уведомления</div>' +
        '<div class="muted">' + (on ? "✓ включены — проверка раз в 15 минут, даже когда приложение закрыто" : "выключены") + "</div>" +
        '<div class="muted small">водитель отметил «доставлено» · посылка НП в отделении или возврат · новая работа от «НЕ ПЛАТИТ»</div>' +
        '<div class="btns"><button class="btn sec" data-act="notifytoggle">' + (on ? "Выключить" : "Включить") + "</button>" +
        (on ? '<button class="btn sec" data-act="notifynow">Проверить сейчас</button>' : "") + "</div></div>";
    }
    h += '<button class="btn wide" data-act="test">Проверить доступ</button>';
    return h;
  }

  async function driveLogin() {
    var cid = pref("drive_client_id");
    if (!cid || !pref("drive_client_secret")) { setMsg = { cls: "err", html: "Сначала впишите Client ID и Client secret." }; return render(); }
    var r = await http({ method: "POST", url: "https://oauth2.googleapis.com/device/code",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: form({ client_id: cid, scope: "https://www.googleapis.com/auth/drive.file" }) });
    var j = JSON.parse(r.body);
    if (!j.device_code) { driveMsg = "Google: " + (j.error_description || j.error || r.status); return render(); }
    driveMsg = null;
    deviceFlow = j;
    render();
    if (N) N.openUrl(j.verification_url);
    var interval = (j.interval || 5) * 1000, until = Date.now() + (j.expires_in || 900) * 1000;
    while (deviceFlow === j && Date.now() < until) {
      await new Promise(function (res) { pollWake = res; setTimeout(res, interval); });
      pollWake = null;
      if (deviceFlow !== j) break;
      var tj;
      try {
        var t = await http({ method: "POST", url: "https://oauth2.googleapis.com/token",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: form({ client_id: cid, client_secret: pref("drive_client_secret"), device_code: j.device_code,
                       grant_type: "urn:ietf:params:oauth:grant-type:device_code" }) });
        tj = JSON.parse(t.body || "{}");
      } catch (e) {
        continue;   // нет связи (приложение было свёрнуто) — пробуем ещё раз
      }
      if (tj.refresh_token) {
        setPref("drive_refresh", tj.refresh_token);
        setPref("drive_folder_id", "");
        tokens.drive = { token: tj.access_token, exp: Date.now() + (tj.expires_in || 3600) * 1000 };
        deviceFlow = null;
        setMsg = { cls: "ok", html: "Google Диск подключён." };
        driveMsg = null;
        return render();
      }
      if (tj.error === "slow_down") interval += 5000;
      else if (tj.error && tj.error !== "authorization_pending") {
        deviceFlow = null;
        driveMsg = "Google: " + (tj.error_description || tj.error);
        return render();
      }
    }
    if (deviceFlow === j) { deviceFlow = null; driveMsg = "Время на вход вышло — нажмите «Войти» ещё раз."; }
    render();
  }

  async function testAccess() {
    var lines = [];
    var check = async function (label, fn) {
      try { var r = await fn(); lines.push("✓ " + label + (r ? " — " + r : "")); }
      catch (e) { lines.push('<span style="color:var(--red)">✗ ' + label + ": " + esc(e.message) + "</span>"); }
    };
    setMsg = { cls: "info", html: '<span class="spin"></span> Проверяю…' };
    render();
    if (DRIVER) {
      await check("доставка", async function () { await values(pref("delivery_id"), pref("courier_sheet"), "A1:B1"); });
      await check("журнал (что готово)", async function () { var j = journalId(new Date()); await values(j.id, pref("journal_sheet"), "A1:B1"); return j.year; });
      setMsg = { cls: "info", html: lines.join("<br>") };
      return render();
    }
    await check("журнал", async function () { var j = journalId(new Date()); await values(j.id, pref("journal_sheet"), "A1:B1"); return j.year; });
    await check("доставка", async function () { await values(pref("delivery_id"), pref("ship_sheet"), "A1:B1"); });
    await check("Парус", async function () { await values(pref("parus_id"), "заказы", "A1:B1"); });
    await check("долги", async function () { var v = await values(pref("debts_id"), "долги", "A1:D1"); return v[0] ? "обновлено " + (v[0][1] || "?") : "пока пусто — запустите выгрузку на компьютере"; });
    await check("Нова Пошта", async function () { var s = await getNP().sender(npCfg()); return s.title + ", " + s.warehouse_title; });
    if (pref("drive_refresh")) await check("Google Диск", async function () { await driveFolder(); return "папка «" + pref("drive_folder") + "»"; });
    setMsg = { cls: "info", html: lines.join("<br>") };
    render();
  }

  // ───────── Общая отрисовка и события ─────────
  var RENDER = { output: renderOutput, delivery: renderDelivery, debts: renderMoney, np: renderNP, settings: renderSettings };
  function render() {
    var y = window.scrollY;
    $main.innerHTML = RENDER[state.tab]();
    window.scrollTo(0, y);
    document.querySelectorAll("nav button").forEach(function (b) { b.classList.toggle("on", b.getAttribute("data-tab") === state.tab); });
    document.getElementById("refresh").style.visibility = state.tab === "settings" ? "hidden" : "visible";
  }
  function go(tab) {
    if (state.tab !== tab) window.scrollTo(0, 0);
    state.tab = tab;
    setPref("tab", tab);
    render();
    refreshTab(false);
  }

  document.getElementById("nav").addEventListener("click", function (e) {
    var b = e.target.closest("button[data-tab]");
    if (b) go(b.getAttribute("data-tab"));
  });
  document.getElementById("refresh").addEventListener("click", function () { refreshTab(true); });

  document.addEventListener("input", function (e) {
    if (e.target.id === "debtq") {
      debtFilter.q = e.target.value;
      var pos = e.target.selectionStart;
      render();
      var el = document.getElementById("debtq");
      el.focus(); el.setSelectionRange(pos, pos);
    }
  });
  document.addEventListener("change", function (e) {
    var k = e.target.getAttribute && e.target.getAttribute("data-pref");
    if (k) {
      setPref(k, e.target.value.trim());
      if (k === "np_key") npClient = null;
      if (k === "drive_client_id" || k === "drive_client_secret") setPref("drive_refresh", "");
      state.loadedAt = {};
    }
  });

  document.addEventListener("click", async function (e) {
    var b = e.target.closest("[data-act],[data-debtmode],[data-moneytab]");
    if (!b) return;
    if (b.hasAttribute("data-debtmode")) { debtFilter.mode = b.getAttribute("data-debtmode"); return render(); }
    if (b.hasAttribute("data-moneytab")) { moneyTab = b.getAttribute("data-moneytab"); window.scrollTo(0, 0); return render(); }
    var act = b.getAttribute("data-act");
    try {
      if (act === "newship") openForm({});
      else if (act === "editship") openForm({ shipRow: +b.getAttribute("data-row") });
      else if (act === "plateship") openForm({ plateRow: +b.getAttribute("data-row") });
      else if (act === "parusship") openForm({ parusId: b.getAttribute("data-id") });
      else if (act === "closeform") { formState = null; renderForm(); }
      else if (act === "parseaddr") {
        readForm();
        var a = L.parseAddress(formState.addr);
        var k = knownByPhone(a.phone);
        if (k) { a.name = k.name; a.city = k.city; a.kind = k.kind || a.kind; a.place = String(k.place).replace(/^'/, "") || a.place; }
        Object.keys(a).forEach(function (x) { if (a[x]) formState[x] = a[x]; });
        renderForm({ cls: "info", html: k ? "Этому получателю уже отправляли — данные взяты из прошлой посылки. Проверьте." : "Проверьте поля." });
      } else if (act === "submitform") {
        readForm();
        var f = Object.assign({}, formState);
        if (!confirm("Создать ТТН?\n" + f.name + ", " + f.city + ", " + f.kind + " " + f.place + ", " + f.weight + " кг")) return;
        b.disabled = true; b.innerHTML = '<span class="spin"></span> Создаю ТТН…';
        try {
          var res = await createTTN(f);
          formState = null; renderForm();
          npMsg = { cls: "ok", html: resultHtml(res) };
          go("np"); load("delivery", true);
        } catch (err) {
          renderForm({ cls: "err", html: esc(err.message) });
        }
      } else if (act === "createship") {
        var s = state.data.delivery.ships.filter(function (x) { return x.row === +b.getAttribute("data-row"); })[0];
        var row = Object.assign({}, s, { shipRow: s.row });
        if (!confirm("Создать ТТН?\n" + row.name + ", " + row.city + ", " + row.kind + " " + row.place + ", " + row.weight + " кг")) return;
        b.disabled = true; b.innerHTML = '<span class="spin"></span>';
        try {
          npMsg = { cls: "ok", html: resultHtml(await createTTN(row)) };
        } catch (err) { npMsg = { cls: "err", html: esc(row.name) + ": " + esc(err.message) }; }
        render(); load("delivery", true);
      } else if (act === "label") {
        b.disabled = true; b.innerHTML = '<span class="spin"></span>';
        var ttn = b.getAttribute("data-ttn");
        var lab = await saveLabel(ttn, L.safeFilename(b.getAttribute("data-name").split(/\s+/).slice(0, 2).join(" ") + " " + ttn) + ".pdf");
        npMsg = { cls: lab.error ? "err" : "ok", html: lab.error ? esc(lab.error) : resultHtml({ ttn: ttn, summary: "Наклейка сохранена", cost: "—", label: lab }).replace(/ Доставка — грн\./, "") };
        render();
      } else if (act === "map") {
        var a = b.getAttribute("data-addr");
        N.openUrl(isLink(a) ? a : "https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=" + encodeURIComponent(cityAddr(a)));
      }
      else if (act === "deliver" || act === "undeliver") {
        var rowN = +b.getAttribute("data-row");
        if (act === "deliver" && !confirm("Отметить «" + b.getAttribute("data-client") + "» доставленным?")) return;
        b.disabled = true; b.innerHTML = '<span class="spin"></span>';
        var now = new Date(), hm = (now.getHours() < 10 ? "0" : "") + now.getHours() + ":" + (now.getMinutes() < 10 ? "0" : "") + now.getMinutes();
        await updateValues(pref("delivery_id"), pref("courier_sheet"), "E" + rowN,
          [[act === "deliver" ? "доставлено " + L.ddmmyyyy(now) + " " + hm : ""]]);
        await load("delivery", true);
      }
      else if (act === "route") {
        var dd = state.data.delivery;
        b.disabled = true; b.innerHTML = '<span class="spin"></span> Строю маршрут…';
        var raw = dd.courier.filter(function (c) { return !c.done; }).map(function (c) { return dd.mapAddrs[c.client.toLowerCase()]; }).filter(Boolean);
        var burA = dd.mapAddrs["бурунин"] || dd.mapAddrs["burunin"];
        if ((dd.film || []).length && burA) raw.unshift(burA);   // плёнка/цветопроба — сначала к Бурунину
        raw = raw.slice(0, 10);
        var stops = [];
        for (var si = 0; si < raw.length; si++) stops.push(await routePoint(raw[si]));
        stops = stops.filter(Boolean);
        render();
        if (!stops.length) throw new Error("Не удалось прочитать ни одной точки");
        var dest = stops.pop();
        N.openUrl("https://www.google.com/maps/dir/?api=1&travelmode=driving&destination=" + encodeURIComponent(dest) +
          (stops.length ? "&waypoints=" + encodeURIComponent(stops.join("|")) : ""));
      }
      else if (act === "call") N.openUrl("tel:" + b.getAttribute("data-tel").replace(/[^\d+]/g, ""));
      else if (act === "openpdf") N.openUri(b.getAttribute("data-uri"));
      else if (act === "sharepdf") N.shareUri(b.getAttribute("data-uri"));
      else if (act === "pick") {
        var what = b.getAttribute("data-what");
        var r = await nat("pickFile");
        if (r.cancel) return;
        if (r.error) throw new Error(r.error);
        var j = JSON.parse(r.text);
        var got = importSettings(j, r.text);
        if (!got.length) throw new Error("В файле нет ни ключа Google, ни ключа Новой Почты");
        setMsg = { cls: "ok", html: "Загружено: " + esc(got.join(", ")) + "." };
        syncNotify();
        state.loadedAt = {};
        render();
      } else if (act === "drivelogin") await driveLogin();
      else if (act === "notifytoggle") { setPref("notify_on", pref("notify_on") === "0" ? "1" : "0"); syncNotify(); render(); }
      else if (act === "notifynow") {
        syncNotify();
        b.disabled = true; b.innerHTML = '<span class="spin"></span>';
        var nr = await nat("checkNow");
        setMsg = nr.error ? { cls: "err", html: "Проверка: " + esc(nr.error) } : { cls: "ok", html: nr.posted ? "Новых событий: " + nr.posted : "Новых событий нет (первая проверка только запоминает текущее состояние)." };
        render();
      }
      else if (act === "drivelogout") { setPref("drive_refresh", ""); setPref("drive_folder_id", ""); tokens.drive = null; render(); }
      else if (act === "test") await testAccess();
    } catch (err) {
      if (state.tab === "settings") setMsg = { cls: "err", html: esc(err.message) };
      else npMsg = { cls: "err", html: esc(err.message) };
      render();
    }
  });

  window.onBack = function () {
    if (formState) { formState = null; renderForm(); return true; }
    if (state.tab !== "output") { go("output"); return true; }
    return false;
  };
  window.onResumeApp = function () { if (pollWake) setTimeout(pollWake, 1500); setTimeout(function () { refreshTab(false); }, 1000); };

  /** Передать фоновой проверке, какие таблицы смотреть, и включить её. */
  function syncNotify() {
    if (DRIVER || !N || !N.setNotify) return;
    var j = journalId(new Date()) || {};
    setPref("notify_cfg", JSON.stringify({
      delivery_id: pref("delivery_id"), courier_sheet: pref("courier_sheet"), ship_sheet: pref("ship_sheet"),
      debts_id: pref("debts_id"), journal_id: j.id || "", journal_sheet: pref("journal_sheet")
    }));
    N.setNotify(pref("notify_on") !== "0" && !!pref("sa_json"));
  }

  // старт
  syncNotify();
  if (DRIVER) {
    document.querySelectorAll("nav button").forEach(function (b) {
      var t = b.getAttribute("data-tab");
      if (t !== "delivery" && t !== "settings") b.style.display = "none";
    });
    RENDER = { delivery: renderDelivery, settings: renderSettings };
    if (state.tab !== "settings") state.tab = "delivery";
  }
  var first = pref("tab");
  state.tab = RENDER[first] ? first : (DRIVER ? "delivery" : "output");
  if (!pref("sa_json")) state.tab = "settings";
  render();
  refreshTab(false);
})();
