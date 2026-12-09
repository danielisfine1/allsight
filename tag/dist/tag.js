/*! AllSight tag 1.0.0 (beta) · AI-referred visits, cookieless · docs/design/tag-event-v1.md */
(function () {
"use strict";
var VERSION = "1.0.0";
var w = window;
var d = document;
var n = navigator;
try {
var script = d.currentScript;
if (!script || w.__allsightTag) return;
var tag = script.getAttribute("data-tag") || "";
if (!/^as_tag_[0-9A-Za-z]{16}$/.test(tag)) return;
if (location.protocol !== "https:" && location.protocol !== "http:") return;
w.__allsightTag = VERSION;
var endpoint = script.getAttribute("data-endpoint") || script.src.replace(/\/v1\/tag\.js(?:[?#].*)?$/, "/v1/tag");
var mode = script.getAttribute("data-consent") === "required" ? "consent" : "cookieless";
var consent = mode === "consent" ? "pending" : "none";
var waiting = [];
var lastPath = null;
var optedOut = function () {
try {
if (w.localStorage.getItem("allsight_ignore") === "true") return true;
} catch {
}
return n.globalPrivacyControl === true;
};
var uuid = function () {
var c = w.crypto;
if (c && c.randomUUID) return c.randomUUID();
var b = new Uint8Array(16);
c.getRandomValues(b);
b[6] = (b[6] & 15) | 64;
b[8] = (b[8] & 63) | 128;
var h = "";
for (var i = 0; i < 16; i++) h += (b[i] + 256).toString(16).slice(1) + (i === 3 || i === 5 || i === 7 || i === 9 ? "-" : "");
return h;
};
var originOf = function (url) {
try {
var u = new URL(url);
return u.protocol === "https:" || u.protocol === "http:" ? u.origin : "";
} catch {
return "";
}
};
var send = function (events) {
var body = JSON.stringify({ v: 1, tag: tag, tv: VERSION, sent: Date.now(), mode: mode, consent: consent, wd: n.webdriver === true, events: events });
try {
if (w.fetch) {
w.fetch(endpoint, { method: "POST", body: body, keepalive: true, mode: "no-cors", credentials: "omit", headers: { "content-type": "text/plain" } }).catch(function () {});
return;
}
if (n.sendBeacon) n.sendBeacon(endpoint, body);
} catch {
}
};
var make = function (type, extra) {
var e = { id: uuid(), type: type, at: Date.now(), host: location.hostname.toLowerCase(), path: (location.pathname || "/").slice(0, 1024) };
for (var k in extra) if (extra[k]) e[k] = extra[k];
return e;
};
var dispatch = function (e) {
if (optedOut()) return;
if (consent === "none" || consent === "granted") send([e]);
else if (waiting.length < 25) waiting.push(e);
};
var setConsent = function (granted) {
if (mode !== "consent") return;
consent = granted ? "granted" : "denied";
if (granted && waiting.length) {
var batch = waiting;
waiting = [];
if (!optedOut()) send(batch);
}
};
var utmSource = function () {
var m = /[?&]utm_source=([^&#]*)/.exec(location.search);
if (!m) return "";
try {
return decodeURIComponent(m[1].replace(/\+/g, " ")).slice(0, 100);
} catch {
return "";
}
};
var pageview = function () {
var path = location.pathname || "/";
if (path === lastPath) return;
var e = lastPath === null ? make("pageview", { ref: d.referrer ? originOf(d.referrer) : "", utm: utmSource() }) : make("pageview", { ref: location.origin });
lastPath = path;
dispatch(e);
};
var track = function (name) {
if (typeof name === "string" && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/.test(name)) dispatch(make("event", { name: name }));
};
var seen = 0;
var readDataLayer = function () {
var dl = w.dataLayer;
if (!dl || typeof dl.length !== "number") return;
for (; seen < dl.length; seen++) {
var item = dl[seen];
if (item && item[0] === "consent" && item[2] && typeof item[2].analytics_storage === "string") setConsent(item[2].analytics_storage === "granted");
}
};
var tcf = false;
var listenTcf = function () {
if (tcf || typeof w.__tcfapi !== "function") return;
tcf = true;
w.__tcfapi("addEventListener", 2, function (data, ok) {
if (!ok || !data || (data.eventStatus !== "tcloaded" && data.eventStatus !== "useractioncomplete")) return;
if (data.gdprApplies === false) return setConsent(true);
var has = function (p) {
return !!((data.purpose && data.purpose.consents && data.purpose.consents[p]) || (data.publisher && data.publisher.consents && data.publisher.consents[p]));
};
setConsent(has(1) && has(8));
});
};
if (mode === "consent") {
readDataLayer();
listenTcf();
var timer = setInterval(function () {
try {
readDataLayer();
listenTcf();
if (consent === "granted") clearInterval(timer);
} catch {
clearInterval(timer);
}
}, 1000);
}
var command = function (name, value) {
try {
if (name === "event") track(value);
else if (name === "consent") setConsent(value === true || value === "granted");
else if (name === "pageview") pageview();
else if (name === "optout" || name === "optin") w.localStorage.setItem("allsight_ignore", name === "optout" ? "true" : "false");
} catch {
}
};
var pending = (w.allsight && w.allsight.q) || [];
w.allsight = function () {
command(arguments[0], arguments[1]);
};
for (var i = 0; i < pending.length; i++) command(pending[i][0], pending[i][1]);
d.addEventListener(
"click",
function (ev) {
try {
for (var el = ev.target; el && el !== d; el = el.parentNode) {
var name = el.getAttribute && el.getAttribute("data-allsight-event");
if (name) return track(name);
}
} catch {
}
},
true,
);
var push = history.pushState;
if (push) {
history.pushState = function () {
var result = push.apply(this, arguments);
setTimeout(pageview, 0);
return result;
};
}
w.addEventListener("popstate", function () {
setTimeout(pageview, 0);
});
var verify = /[?&]allsight_verify=([0-9A-Za-z]{6,32})(?:&|#|$)/.exec(location.search);
if (verify) send([make("test", { code: verify[1] })]);
if (d.prerendering) d.addEventListener("prerenderingchange", pageview, { once: true });
else pageview();
} catch {
}
})();
