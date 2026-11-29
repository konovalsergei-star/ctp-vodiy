/* Логика без интерфейса: разбор журнала «стр», долгов, адресов и создание ТТН Новой Почты.
   Перенесено из программы np_ttn.pyw (F:\!nova poshta), правила те же. */
(function (root) {
  "use strict";

  // ───────── Цвет строки журнала ─────────
  // Зелёный — выводится, синий — уже вывели, жёлтый — в очереди (П), красный — проблемный заказчик.
  function colorClass(bg) {
    if (!bg) return "none";
    var r = bg.red || 0, g = bg.green || 0, b = bg.blue || 0;
    if (r > 0.93 && g > 0.93 && b > 0.93) return "none";               // белый
    if (b > r + 0.15 && b >= g) return "blue";                           // 4a86e8 и подобные
    if (g > r + 0.08 && g > b + 0.08) return "green";                    // 93c47d, b6d7a8
    if (r > 0.85 && g > 0.75 && b < 0.75) return "yellow";              // ffff00, ffe599
    if (r > 0.7 && g < 0.6 && b < 0.6) return "red";
    return "other";
  }

  function cell(row, i) {
    var v = row && row.values && row.values[i];
    return v ? (v.formattedValue || "") : "";
  }
  function cellBg(row, i) {
    var v = row && row.values && row.values[i];
    return v && v.effectiveFormat ? v.effectiveFormat.backgroundColor : null;
  }

  /** Строки журнала из ответа spreadsheets.get (A..P). startRow — номер первой строки (1-based). */
  function parseJournal(rowData, startRow) {
    var out = [];
    (rowData || []).forEach(function (r, k) {
      var name = cell(r, 3).trim();
      if (!name) return;
      // полоса нового дня: строка-заголовок «НАЗВАНИЕ РАБОТЫ» с датой дня в столбце B
      if (/^название работы$/i.test(name)) { out.push({ row: startRow + k, sep: true, date: cell(r, 1).trim() }); return; }
      // цвет берём по названию работы (D), если там белый — по статусу (A)
      var cls = colorClass(cellBg(r, 3));
      if (cls === "none") cls = colorClass(cellBg(r, 0));
      out.push({
        row: startRow + k,
        status: cell(r, 0).trim(),
        date: cell(r, 1).trim(),
        name: name,
        qty: num(cell(r, 4)),
        format: cell(r, 7).trim() || (cell(r, 5) + "х" + cell(r, 6)),
        client: cell(r, 9).trim(),
        delivery: cell(r, 10).trim(),
        note: cell(r, 11).trim(),
        prepress: cell(r, 12).trim(),
        operator: cell(r, 14).trim(),
        fact: num(cell(r, 15)),
        // цветопроба (CV-…) и плёнка (P-…, plenka) — не пластины, считаются отдельно
        proof: /^(CV|P)-\d|cvetoprob|plenk/i.test(name),
        cls: cls
      });
    });
    return out;
  }

  function parseDate(s) {
    var m = /^(\d{1,2})\.(\d{1,2})\.(\d{4})/.exec(String(s || ""));
    return m ? new Date(+m[3], +m[2] - 1, +m[1]) : null;
  }

  /** Группировка по заказчику: {client, rows, plates, formats{формат: шт}}. */
  function groupByClient(rows) {
    var map = {}, order = [];
    rows.forEach(function (r) {
      var k = r.client || "—";
      if (!map[k]) { map[k] = { client: k, rows: [], plates: 0, formats: {} }; order.push(k); }
      var n = r.fact || r.qty || 0;
      map[k].rows.push(r);
      map[k].plates += n;
      map[k].formats[r.format] = (map[k].formats[r.format] || 0) + n;
    });
    return order.map(function (k) { return map[k]; })
      .sort(function (a, b) { return b.plates - a.plates; });
  }

  /** Блоки дней по полосам. Возвращает {now, wait, cur:{date, done}, prev:{date, done}}. */
  function outputSummary(rows, today) {
    var blocks = [{ date: "", rows: [] }];
    rows.forEach(function (r) {
      if (r.sep) blocks.push({ date: r.date, rows: [] });
      else blocks[blocks.length - 1].rows.push(r);
    });
    blocks.forEach(function (b) {
      b.proofs = b.rows.filter(function (r) { return r.proof && r.cls !== "yellow" && r.cls !== "green"; });
      b.rows = b.rows.filter(function (r) { return !r.proof; });
    });
    var cur = blocks[blocks.length - 1], prev = blocks.length > 1 ? blocks[blocks.length - 2] : null;
    var jobs = rows.filter(function (r) { return !r.sep && !r.proof; });
    var blue = function (b) { return b ? b.rows.filter(function (r) { return r.cls === "blue"; }) : []; };
    return {
      now: jobs.filter(function (r) { return r.cls === "green"; }),
      wait: cur.rows.filter(function (r) { return r.cls === "yellow"; }),
      cur: { date: cur.date, done: blue(cur), proofs: cur.proofs },
      prev: prev ? { date: prev.date, done: blue(prev), proofs: prev.proofs } : null,
      // совместимость: «готово» для доставки — сегодняшний блок, а если в нём пусто — прошлый день
      queue: cur.rows.filter(function (r) { return r.cls === "yellow"; }),
      done: blue(cur).length ? blue(cur) : blue(prev),
      day: parseDate(blue(cur).length ? cur.date : (prev ? prev.date : cur.date))
    };
  }

  function outputSummaryByDate(rows, today) {
    // день «выведено» — последний день, где есть синие строки (но не позже сегодня)
    var lim = today ? new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime() : Infinity;
    var dates = rows.filter(function (r) { return r.cls === "blue"; })
      .map(function (r) { return parseDate(r.date); })
      .filter(function (d) { return d && d.getTime() <= lim; });
    var day = dates.length ? new Date(Math.max.apply(null, dates)) : today;
    var sameDay = function (r) {
      var d = parseDate(r.date);
      return d && day && d.getTime() === new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
    };
    var now = rows.filter(function (r) { return r.cls === "green"; });
    var queue = rows.filter(function (r) { return r.cls === "yellow"; });
    var done = rows.filter(function (r) { return r.cls === "blue" && sameDay(r); });
    return { day: day, now: now, queue: queue, done: done };
  }

  // ───────── Долги ─────────
  /** Лист «долги» в таблице «телефон — долги»: строка 1 — когда обновлено, строка 3 — заголовок, дальше данные. */
  function parseDebts(values) {
    values = values || [];
    var info = values[0] || [];
    var head = (values[2] || []).map(function (h) { return String(h).trim().toLowerCase(); });
    var ix = function (name) { return head.indexOf(name); };
    var out = [];
    for (var i = 3; i < values.length; i++) {
      var v = values[i];
      if (!v || !v[0] || /^итого/i.test(String(v[0]).trim())) continue;
      out.push({
        client: String(v[0]).trim(),
        uah: num(v[ix("долг грн")]),
        usd: num(v[ix("долг $")]),
        total: num(v[ix("долг всего грн")]),
        lastPay: v[ix("последняя оплата")] || "",
        lastOut: v[ix("последний вывод")] || "",
        days: v[ix("дней без оплаты")] || "",
        status: v[ix("статус")] || ""
      });
    }
    out.sort(function (a, b) { return b.total - a.total; });
    return { updated: info[1] || "", source: info[3] || "", rows: out };
  }

  // ───────── Числа, телефоны, адреса (как в np_ttn.pyw) ─────────
  function num(v) {
    if (v === null || v === undefined) return 0;
    if (typeof v === "number") return v;
    var s = String(v).replace(/\s|\u00a0/g, "").replace(",", ".").replace(/[^\d.\-]/g, "");
    var f = parseFloat(s);
    return isNaN(f) ? 0 : f;
  }

  function RowError(msg) { this.message = msg; this.name = "RowError"; }
  RowError.prototype = Object.create(Error.prototype);

  function normPhone(v) {
    var d = String(v || "").replace(/\D/g, "");
    if (d.length === 10 && d[0] === "0") d = "38" + d;
    if (d.length === 9) d = "380" + d;
    if (!/^380\d{9}$/.test(d)) throw new RowError("неверный телефон «" + v + "»");
    return d;
  }

  function parseStreet(text) {
    var t = String(text).trim().replace(/^(вул\.|вулиця|ул\.|улица|пров\.|просп\.|проспект|бульв\.|пл\.)\s*/i, "");
    var m = /^(.+?)[,\s]+(\d+[а-яієґ\/\-]*)(?:[,\s]+(?:кв\.?\s*)?(\d+))?\s*$/i.exec(t);
    if (!m) throw new RowError("не понял адрес «" + text + "» — пишите «вул. Назва, 1» или «вул. Назва, 1, кв. 5»");
    return [m[1].trim(), m[2], m[3] || ""];
  }

  function parseOrg(text) {
    var t = String(text || "").trim();
    if (!t || t === "—" || t === "-") return null;
    var name = t.split(";")[0].trim();
    var m = /(?:ЄДРПОУ|ЕДРПОУ|ІПН|код)\D{0,5}(\d{6,10})/i.exec(t);
    return { name: name, edrpou: m ? m[1] : "", noncash: /безгот|безнал/i.test(t) };
  }

  function safeFilename(s) {
    return String(s).replace(/[\\\/:*?"<>|]/g, "_").trim() || "наклейка";
  }

  var RU_CITY = {
    "харьков": "Харків", "киев": "Київ", "днепр": "Дніпро", "одесса": "Одеса", "львов": "Львів",
    "запорожье": "Запоріжжя", "полтава": "Полтава", "сумы": "Суми", "чугуев": "Чугуїв",
    "балаклея": "Балаклія", "лубны": "Лубни", "песочин": "Пісочин", "терновка": "Тернівка",
    "павлоград": "Павлоград", "свалява": "Свалява", "кременчуг": "Кременчук", "житомир": "Житомир",
    "николаев": "Миколаїв", "черкассы": "Черкаси", "винница": "Вінниця", "ровно": "Рівне",
    "изюм": "Ізюм", "лозовая": "Лозова", "мерефа": "Мерефа", "люботин": "Люботин"
  };
  var UA_CITY = {};
  Object.keys(RU_CITY).forEach(function (k) { UA_CITY[RU_CITY[k].toLowerCase()] = RU_CITY[k]; });

  var STOP = ("нп нова новая пошта почта почты пошти нової новой отделение отделения отд відділення віділення відд " +
    "поштомат почтомат отримувач получатель тел телефон область обл м г с смт город місто село вул ул улица " +
    "вулиця номер біля возле атб до на самовывоз доставка одержувач код єдрпоу едрпоу кг видавництво тов фоп пп")
    .split(" ");
  var STOP_SET = {};
  STOP.forEach(function (w) { STOP_SET[w] = 1; });

  var CYR = "А-ЯЄІЇҐа-яєіїґ'’ʼ";
  function isUpperFirst(w) { return w[0] !== w[0].toLowerCase(); }

  /** «Адрес как есть» → {name, phone, city, kind, place}. Без справочника НП (на телефоне всё равно проверяете глазами). */
  function parseAddress(text) {
    var t = " " + String(text || "").replace(/\n/g, " ") + " ";
    var res = { name: "", phone: "", city: "", kind: "", place: "" };
    var re = /\+?\d[\d\s()\-]{8,}\d/g, m;
    while ((m = re.exec(t))) {
      var d = m[0].replace(/\D/g, "");
      if (d.length === 12 && d.indexOf("380") === 0) d = d.slice(2);
      if (d.length === 10 && d[0] === "0") { res.phone = d; t = t.replace(m[0], " "); break; }
    }
    if (!res.phone) {
      m = /(^|[^\d])(0\d{2}[\s()\-]*\d{3}[\s\-]*\d{2}[\s\-]*\d{2})(?!\d)/.exec(t);
      if (m) { res.phone = m[2].replace(/\D/g, ""); t = t.replace(m[2], " "); }
    }
    t = t.replace(/\([^)]*\)/g, " ");
    var low = t.toLowerCase();
    m = /(?:поштомат|почтомат)[а-яієїґ]*\D{0,15}?(\d{3,6})/.exec(low);
    if (m) { res.kind = "поштомат"; res.place = m[1]; }
    else {
      m = /(?:нп|отд[а-яієїґ]*|відд[а-яієїґ]*|віділ[а-яієїґ]*|нова пошта|новая почта|новой почты|нової пошти|№)\s*[.:№#nº°]*\s*(\d{1,5})(?!\d)/.exec(low) ||
          /(?:^|[^\d])(\d{1,5})\s*(?:отд|відд)/.exec(low);
      if (m) { res.kind = "отделение"; res.place = m[1]; }
      else {
        m = /(?:вул\.?|ул\.?|вулиця|улица|просп\.?|пров\.?)\s*([^,\d]+?)[,\s]+(\d+[а-яієґ]?)/i.exec(t);
        if (m) { res.kind = "адрес"; res.place = "вул. " + m[1].trim() + ", " + m[2]; }
        else {
          m = /(?:^|[^\d])(\d{1,4})(?!\d)/.exec(low);
          if (m) { res.kind = "отделение"; res.place = m[1]; }
        }
      }
    }
    var words = t.match(new RegExp("[" + CYR + "]+", "g")) || [];
    var area = new RegExp("([" + CYR.slice(0, -3) + "]+)\\s*(?:обл|область)").exec(t);
    var used = {};
    var known = words.filter(function (w) { return RU_CITY[w.toLowerCase()] || UA_CITY[w.toLowerCase()]; });
    var after = [];
    var reM = /(?:(?:^|\s)[гмс]\.|город|місто|село|смт\.?)\s*([А-ЯЄІЇҐ][а-яєіїґ'’ʼ]+)/g;
    while ((m = reM.exec(t))) after.push(m[1]);
    var cand = known.length ? known : after;
    for (var i = 0; i < cand.length; i++) {
      var w = cand[i], wl = w.toLowerCase();
      if (STOP_SET[wl] || w.length < 3) continue;
      var nm = RU_CITY[wl] || UA_CITY[wl] || w;
      res.city = nm + (area ? " (" + area[1] + " обл.)" : "");
      used[wl] = 1;
      break;
    }
    if (area) used[area[1].toLowerCase()] = 1;
    if (!res.city) {
      var first = String(text || "").trim().split(",")[0].trim();
      var plain = first.replace(/\(.*?\)/g, "").trim();
      if (plain && !/\d/.test(plain) && plain.split(/\s+/).length <= 3 &&
          !/відд|отдел|поштомат|почтомат|вул\.|ул\./i.test(plain)) {
        res.city = first.replace(/^(м\.|с\.|г\.|смт\.?)\s*/i, "").trim();
        (first.match(new RegExp("[" + CYR + "]+", "g")) || []).forEach(function (x) { used[x.toLowerCase()] = 1; });
      }
    }
    var okWord = function (x) {
      var l = x.toLowerCase();
      return !STOP_SET[l] && !used[l] && !RU_CITY[l] && !UA_CITY[l];
    };
    var fio = words.filter(function (x) {
      return isUpperFirst(x) && !(x.length > 3 && x === x.toUpperCase()) && okWord(x) && x.length > 1;
    });
    if (res.kind === "адрес") {
      var st = res.place.toLowerCase();
      fio = fio.filter(function (x) { return st.indexOf(x.toLowerCase()) < 0; });
    }
    if (fio.length < 2) fio = words.filter(function (x) { return okWord(x) && x.length > 2; });
    res.name = fio.slice(0, 3).join(" ");
    return res;
  }

  // Коробка визиток для поштомата, см
  var CARDS_BOX = { len: 21, wid: 10, hei: 10 };
  function isPlates(row) { return String(row.what || "").toLowerCase().indexOf("пластин") >= 0; }

  function missingFields(s) {
    var miss = ["name", "phone", "city", "kind", "place", "weight"].filter(function (k) {
      return !String(s[k] == null ? "" : s[k]).trim();
    });
    var needDims = String(s.kind).trim() === "поштомат" || isPlates(s);
    if (needDims && !["len", "wid", "hei"].every(function (k) { return num(s[k]); })) miss.push("размеры");
    return miss;
  }

  // ───────── Новая Почта ─────────
  var NP_URL = "https://api.novaposhta.ua/v2.0/json/";

  /** httpJson(url, bodyObj) → Promise<obj>. Внедряется снаружи (на телефоне — через Native.http). */
  function NovaPoshta(apiKey, httpJson) {
    if (!apiKey) throw new RowError("не введён API-ключ Новой Почты (Настройки)");
    this.key = apiKey;
    this.httpJson = httpJson;
    this._cities = {};
    this._wh = {};
    this._last = 0;
  }
  var sleep = function (ms) { return new Promise(function (r) { setTimeout(r, ms); }); };
  var asText = function (x) {
    if (!x) return [];
    if (Array.isArray(x)) return x.map(String);
    if (typeof x === "object") return Object.keys(x).map(function (k) { return String(x[k]); });
    return [String(x)];
  };

  NovaPoshta.prototype.call = async function (model, method, props) {
    for (var attempt = 0; attempt < 6; attempt++) {
      var wait = 600 - (Date.now() - this._last);
      if (wait > 0) await sleep(wait);
      this._last = Date.now();
      var j = await this.httpJson(NP_URL, {
        apiKey: this.key, modelName: model, calledMethod: method, methodProperties: props || {}
      });
      var msg = asText(j.errors).concat(j.success ? [] : asText(j.warnings)).join("; ");
      if (/many request/i.test(msg) && attempt < 5) { await sleep(3000 * (attempt + 1)); continue; }
      if (!j.success) throw new RowError("Нова Пошта (" + method + "): " + (msg || "ошибка"));
      return j.data || [];
    }
  };

  NovaPoshta.prototype.findCity = async function (raw) {
    var text = String(raw || "").trim();
    if (!text) throw new RowError("не указан город");
    var m = /\(([^)]*?)\s*обл/i.exec(text);
    var area = m ? m[1].trim() : "";
    var name = text.replace(/\(.*?\)/g, "").trim().replace(/^(м\.|с\.|смт\.?|сел\.|село|місто)\s*/i, "").trim();
    name = RU_CITY[name.toLowerCase()] || name;
    var key = name.toLowerCase() + "|" + area.toLowerCase();
    if (this._cities[key]) return this._cities[key];
    var lst = await this.call("Address", "getCities", { FindByString: name, Limit: "50" });
    var exact = lst.filter(function (c) {
      return c.Description.replace(/\(.*?\)/g, "").trim().toLowerCase() === name.toLowerCase();
    });
    if (area) exact = exact.filter(function (c) { return sameArea(c.AreaDescription, area); });
    if (!exact.length) throw new RowError("Новая Почта не нашла населённый пункт «" + name + "»" + (area ? " (" + area + " обл.)" : ""));
    if (exact.length > 1) throw new RowError("найдено несколько «" + name + "» — допишите область, напр. «" + name + " (" + exact[0].AreaDescription + " обл.)»");
    this._cities[key] = exact[0];
    return exact[0];
  };

  // «Днепропетровская» = «Дніпропетровська», «Харьковская» = «Харківська»: сравниваем начало без разницы в гласных
  function areaKey(x) {
    return String(x || "").toLowerCase().replace(/[ьъ'’ʼ]/g, "").replace(/[еєіиыї]/g, "и").replace(/[её]/g, "и").slice(0, 4);
  }
  function sameArea(a, b) { return areaKey(a) === areaKey(b); }

  NovaPoshta.prototype.findWarehouse = async function (cityRef, number) {
    var key = cityRef + "|" + number;
    if (this._wh[key]) return this._wh[key];
    var lst = await this.call("Address", "getWarehouses", { CityRef: cityRef, WarehouseId: String(number), Limit: "5" });
    if (!lst.length) throw new RowError("в этом городе нет отделения/поштомата №" + number);
    this._wh[key] = lst[0];
    return lst[0];
  };

  NovaPoshta.prototype.findStreet = async function (cityRef, name) {
    var lst = await this.call("Address", "getStreet", { CityRef: cityRef, FindByString: name, Page: "1", Limit: "20" });
    if (!lst.length) throw new RowError("Новая Почта не нашла улицу «" + name + "» в этом населённом пункте");
    return lst[0];
  };

  NovaPoshta.prototype.sender = async function (cfg) {
    if (this._sender) return this._sender;
    var cp = await this.call("Counterparty", "getCounterparties", { CounterpartyProperty: "Sender", Page: "1" });
    if (!cp.length) throw new RowError("в кабинете не найден отправитель");
    cp = cp[0];
    var contact = await this.call("Counterparty", "getCounterpartyContactPersons", { Ref: cp.Ref, Page: "1" });
    if (!contact.length) throw new RowError("у отправителя нет контактного лица");
    contact = contact[0];
    var city = await this.findCity(cfg.sender_city || "Харків");
    var wh = await this.findWarehouse(city.Ref, cfg.sender_warehouse || "1");
    this._sender = {
      ref: cp.Ref, title: cp.Description, contact_ref: contact.Ref, contact_name: contact.Description,
      phone: contact.Phones, city_ref: city.Ref, warehouse_ref: wh.Ref, warehouse_title: wh.Description
    };
    return this._sender;
  };

  NovaPoshta.prototype.findOrg = async function (org) {
    var words = (org.name.match(/[A-Za-zА-ЯЄІЇҐа-яєіїґ'’\-]{3,}/g) || []).filter(function (w) {
      return ["ТОВ", "ПП", "ФОП", "ТОВАРИСТВО", "ОБМЕЖЕНОЮ", "ВІДПОВІДАЛЬНІСТЮ", "ПРАТ", "ВИДАВНИЦТВО"].indexOf(w.toUpperCase()) < 0;
    });
    var term = words.length ? words.reduce(function (a, b) { return b.length > a.length ? b : a; }) : org.name;
    var lst = await this.call("Counterparty", "getCounterparties", { CounterpartyProperty: "Recipient", FindByString: term, Page: "1" });
    var orgs = lst.filter(function (c) { return String(c.CounterpartyType || "").toLowerCase() !== "privateperson"; });
    var strip = function (s) { return String(s || "").replace(/^0+/, ""); };
    if (org.edrpou) {
      var same = orgs.filter(function (c) { return strip(c.EDRPOU) === strip(org.edrpou); });
      if (same.length) return same[0];
    }
    var named = orgs.filter(function (c) { return String(c.Description || "").toLowerCase().indexOf(term.toLowerCase()) >= 0; });
    if (named.length) return named[0];
    if (org.edrpou) {
      return (await this.call("Counterparty", "save", {
        CounterpartyType: "Organization", CounterpartyProperty: "Recipient", EDRPOU: org.edrpou
      }))[0];
    }
    throw new RowError("организация «" + org.name + "» не найдена в кабинете и нет ЄДРПОУ — допишите в «адреса», колонка H");
  };

  NovaPoshta.prototype.orgContact = async function (orgRef, last, first, middle, phone) {
    var lst = await this.call("Counterparty", "getCounterpartyContactPersons", { Ref: orgRef, Page: "1" });
    for (var i = 0; i < lst.length; i++) {
      if (String(lst[i].Phones || "").replace(/\D/g, "").slice(-9) === phone.slice(-9)) return lst[i].Ref;
    }
    return (await this.call("ContactPerson", "save", {
      CounterpartyRef: orgRef, FirstName: first, LastName: last, MiddleName: middle, Phone: phone
    }))[0].Ref;
  };

  NovaPoshta.prototype.labelUrl = function (ttn) {
    return "https://my.novaposhta.ua/orders/printMarking100x100/orders[]/" + ttn + "/type/pdf/apiKey/" + this.key;
  };

  function ddmmyyyy(d) {
    var p = function (n) { return (n < 10 ? "0" : "") + n; };
    return p(d.getDate()) + "." + p(d.getMonth() + 1) + "." + d.getFullYear();
  }

  /** Как build_document в np_ttn.pyw. Возвращает {props, label, summary}. */
  async function buildDocument(np, row, sender, cfg, now) {
    var fio = String(row.name || "").trim().split(/\s+/).filter(Boolean);
    if (fio.length < 2) throw new RowError("нужны фамилия и имя получателя");
    var phone = normPhone(row.phone);
    var kind = String(row.kind || "").trim().toLowerCase();
    var place = String(row.place || "").trim();
    var weight = num(row.weight);
    var cost = num(row.cost) || 200;
    var seats = Math.max(1, Math.round(num(row.seats) || 1));
    if (!weight) throw new RowError("не указан вес");
    if (num(row.cod) > 0) throw new RowError("наложенный платёж приложение не делает — оформите эту посылку вручную");
    if (["отделение", "поштомат", "адрес"].indexOf(kind) < 0) throw new RowError("в «куда» должно быть: отделение, поштомат или адрес");
    row = Object.assign({}, row);
    if (kind === "поштомат" && !isPlates(row)) {
      Object.keys(CARDS_BOX).forEach(function (k) { if (!num(row[k])) row[k] = CARDS_BOX[k]; });
    }
    var dims = [num(row.len), num(row.wid), num(row.hei)];
    var hasDims = dims.every(Boolean);
    if (kind === "поштомат" && !hasDims) throw new RowError("для поштомата нужны длина, ширина и высота");

    var city = await np.findCity(row.city);
    var nm = /\d+/.exec(place);
    if (kind !== "адрес" && !nm) throw new RowError("не указан номер " + (kind === "поштомат" ? "поштомата" : "отделения"));
    var wh = kind !== "адрес" ? await np.findWarehouse(city.Ref, nm[0]) : null;

    var org = parseOrg(row.org);
    var rec, contactRef;
    if (org) {   // получатель — организация (так всегда для иногородних фирм), контакт — человек из адреса
      rec = await np.findOrg(org);
      contactRef = await np.orgContact(rec.Ref, fio[0], fio[1], fio.slice(2).join(" "), phone);
    } else {
      rec = (await np.call("Counterparty", "save", {
        CounterpartyType: "PrivatePerson", CounterpartyProperty: "Recipient",
        LastName: fio[0], FirstName: fio[1], MiddleName: fio.slice(2).join(" "), Phone: phone, Email: ""
      }))[0];
      contactRef = rec.ContactPerson.data[0].Ref;
    }

    var recAddr, service, where;
    if (kind === "адрес") {
      var st = parseStreet(place);
      var street = await np.findStreet(city.Ref, st[0]);
      recAddr = (await np.call("Address", "save", {
        CounterpartyRef: rec.Ref, StreetRef: street.Ref, BuildingNumber: st[1], Flat: st[2], Note: ""
      }))[0].Ref;
      service = "WarehouseDoors";
      where = city.Description + ", " + street.Description + " " + st[1];
    } else {
      recAddr = wh.Ref;
      service = "WarehouseWarehouse";
      where = wh.Description;
    }

    var props = {
      PayerType: /^отправ/i.test(String(row.payer || "").trim()) ? "Sender" : "Recipient",
      PaymentMethod: org && org.noncash ? "NonCash" : (cfg.payment_method || "Cash"),
      DateTime: ddmmyyyy(now || new Date()),
      CargoType: "Parcel",
      Weight: String(weight),
      ServiceType: service,
      SeatsAmount: String(seats),
      Description: isPlates(row) ? (cfg.plates_description || cfg.description || "Поліграфічна продукція")
                                 : (cfg.description || "Поліграфічна продукція"),
      Cost: String(Math.round(cost)),
      CitySender: sender.city_ref, Sender: sender.ref,
      SenderAddress: sender.warehouse_ref, ContactSender: sender.contact_ref,
      SendersPhone: sender.phone,
      CityRecipient: city.Ref, Recipient: rec.Ref,
      RecipientAddress: recAddr, ContactRecipient: contactRef,
      RecipientsPhone: phone
    };
    if (hasDims) {
      var vol = dims[0] * dims[1] * dims[2] / 1e6;
      props.VolumeGeneral = String(Math.round(vol * 10000) / 10000);
      if (kind === "поштомат") {
        props.OptionsSeat = [{
          volumetricVolume: String(vol), volumetricLength: String(dims[0]), volumetricWidth: String(dims[1]),
          volumetricHeight: String(dims[2]), weight: String(weight)
        }];
      }
    }
    var who = org ? org.name + " (" + fio.join(" ") + ")" : fio.join(" ");
    return {
      props: props,
      label: fio.slice(0, 2).join(" "),
      summary: who + " → " + where + ", " + weight + " кг" + (org && org.noncash ? ", безнал" : "")
    };
  }

  var api = {
    colorClass: colorClass, parseJournal: parseJournal, groupByClient: groupByClient,
    outputSummary: outputSummary, parseDate: parseDate, parseDebts: parseDebts,
    num: num, normPhone: normPhone, parseStreet: parseStreet, parseOrg: parseOrg,
    parseAddress: parseAddress, safeFilename: safeFilename, isPlates: isPlates, missingFields: missingFields,
    NovaPoshta: NovaPoshta, buildDocument: buildDocument, RowError: RowError, ddmmyyyy: ddmmyyyy,
    CARDS_BOX: CARDS_BOX, sameArea: sameArea
  };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  else root.Logic = api;
})(this);
