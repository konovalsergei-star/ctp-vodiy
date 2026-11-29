/* Веб-версия «CTP-водій» (iPhone, любой браузер): заменяет Android-«мост» Native.
   Ключ водителя хранится только в этом браузере (localStorage), на сервер не уходит. */
(function () {
  "use strict";
  function cb(id, o) { setTimeout(function () { window.__nativeCb(id, o); }, 0); }
  function b64ToBytes(b64) {
    var bin = atob(b64), out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }
  function bytesToB64(buf) {
    var bytes = new Uint8Array(buf), s = "";
    for (var i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    return btoa(s);
  }
  var PFX = "ctp_vodiy_";

  window.Native = {
    mode: function () { return "driver"; },
    version: function () { return "веб"; },
    getPref: function (k) { try { return localStorage.getItem(PFX + k) || ""; } catch (e) { return ""; } },
    setPref: function (k, v) { try { localStorage.setItem(PFX + k, v); } catch (e) { /* приватный режим */ } },

    http: function (id, reqJson) {
      var r = JSON.parse(reqJson);
      var opt = { method: r.method || "GET", headers: r.headers || {} };
      if (r.bodyBase64) opt.body = b64ToBytes(r.bodyBase64);
      else if (r.body != null) opt.body = r.body;
      fetch(r.url, opt).then(function (res) {
        var o = { status: res.status, url: res.url };
        if (r.binary && res.ok) {
          return res.arrayBuffer().then(function (b) { o.bodyBase64 = bytesToB64(b); cb(id, o); });
        }
        return res.text().then(function (t) { o.body = t; cb(id, o); });
      }).catch(function (e) {
        cb(id, { error: "ConnectException: " + (e && e.message || e) });
      });
    },

    signRS256Async: function (data, pem) {
      var clean = String(pem).replace(/-----[A-Z ]+-----/g, "").replace(/\s/g, "");
      return crypto.subtle.importKey("pkcs8", b64ToBytes(clean), { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["sign"])
        .then(function (key) { return crypto.subtle.sign("RSASSA-PKCS1-v1_5", key, new TextEncoder().encode(data)); })
        .then(function (sig) { return bytesToB64(sig).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""); })
        .catch(function (e) { return "ERR:" + (e && e.message || e); });
    },

    pickFile: function (id) {
      var inp = document.createElement("input");
      inp.type = "file";
      inp.accept = ".json,application/json,text/plain";
      inp.style.display = "none";
      inp.onchange = function () {
        var f = inp.files && inp.files[0];
        if (!f) return cb(id, { cancel: true });
        var fr = new FileReader();
        fr.onload = function () { cb(id, { text: String(fr.result) }); };
        fr.onerror = function () { cb(id, { error: "не удалось прочитать файл" }); };
        fr.readAsText(f);
        inp.remove();
      };
      document.body.appendChild(inp);
      inp.click();
    },

    openUrl: function (u) { window.open(u, "_blank"); },
    openUri: function () {},
    shareUri: function () {},
    savePdf: function (id) { cb(id, { error: "в веб-версии наклейки не сохраняются" }); }
  };

  // вернулись в Safari — обновить данные (как onResume в Android)
  document.addEventListener("visibilitychange", function () {
    if (!document.hidden && window.onResumeApp) window.onResumeApp();
  });
})();
