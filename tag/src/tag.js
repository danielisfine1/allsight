/*! AllSight tag 1.0.0 (beta) · AI-referred visits, cookieless · docs/design/tag-event-v1.md */
// The tracking tag a site adds with one line (D5, W5-H):
//
//   <script defer src="https://<AllSight>/v1/tag.js" data-tag="as_tag_…"></script>
//
// It sends each page view (path only, the referrer's origin, the landing
// URL's utm_source) and the key events the site marks to the collector, which
// keeps only the visits an AI assistant referred (everyone else becomes a
// count). It stores nothing on the device and reads no cookie. Options, as
// attributes on the script tag:
//
//   data-consent="required"   send nothing until the site's consent manager
//                             grants it: allsight("consent", true), Google
//                             Consent Mode (analytics_storage), or IAB TCF v2
//                             (purposes 1 and 8)
//   data-endpoint="…"         where to send (default: next to the script)
//
// The page can call allsight("event", "signup"), mark elements with
// data-allsight-event="signup" (counted when clicked), and offer visitors
// allsight("optout") / allsight("optin"). Global Privacy Control means no
// sending. Never throws, never blocks the page: one small request per event,
// after the page has its own work done.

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
    // Events waiting for consent: in memory only, gone when the page is.
    var waiting = [];
    var lastPath = null;

    var optedOut = function () {
      try {
        if (w.localStorage.getItem("allsight_ignore") === "true") return true;
      } catch {
        // storage blocked: nothing to read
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
        // never hurt the page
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
      // The first view carries where the visitor came from; a single-page app's own navigation, the site itself.
      var e = lastPath === null ? make("pageview", { ref: d.referrer ? originOf(d.referrer) : "", utm: utmSource() }) : make("pageview", { ref: location.origin });
      lastPath = path;
      dispatch(e);
    };

    var track = function (name) {
      if (typeof name === "string" && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,39}$/.test(name)) dispatch(make("event", { name: name }));
    };

    // Consent signals ----------------------------------------------------------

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
      // Consent managers load after the tag, and Google's consent updates are pushes: look again each second until granted.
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

    // The page's commands ----------------------------------------------------------

    var command = function (name, value) {
      try {
        if (name === "event") track(value);
        else if (name === "consent") setConsent(value === true || value === "granted");
        else if (name === "pageview") pageview();
        else if (name === "optout" || name === "optin") w.localStorage.setItem("allsight_ignore", name === "optout" ? "true" : "false");
      } catch {
        // never hurt the page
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
          // never hurt the page
        }
      },
      true,
    );

    // Single-page apps: a pushState or back / forward is a page view when the path changes.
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

    // "Verify" on AllSight's setup page opens the site with ?allsight_verify=<code>: one test event, whatever the consent.
    var verify = /[?&]allsight_verify=([0-9A-Za-z]{6,32})(?:&|#|$)/.exec(location.search);
    if (verify) send([make("test", { code: verify[1] })]);

    // A prerendered page counts when someone actually opens it.
    if (d.prerendering) d.addEventListener("prerenderingchange", pageview, { once: true });
    else pageview();
  } catch {
    // never hurt the page
  }
})();
