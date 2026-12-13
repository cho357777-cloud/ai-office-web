/* AI 비서실 대시보드
 * - 세션 토큰은 sessionStorage 에만 보관한다.
 * - 401이 오면 즉시 로그아웃 화면으로 돌아간다.
 * - 비밀값은 두지 않는다(config.js 는 클라이언트 ID·릴레이 주소만).
 */
(function () {
  "use strict";

  var CFG = window.AI_OFFICE_CONFIG || {};
  var SESSION_KEY = "aio.session";
  var MODE_KEY = "aio.chat.mode";
  var TURNS_KEY = "aio.chat.turns";
  var POLL_OFFICE_MS = 25000;
  var POLL_CHAT_MS = 28000;
  var MEET_HEADER = /^\[자동 회의\s+(\d+)\s*\/\s*(\d+)\]\s*주제:\s*/;
  var AUTHORS = {
    me: "나",
    pickle: "피클",
    muse: "메타 뮤즈"
  };
  var TIME_FMT = new Intl.DateTimeFormat("ko-KR", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false
  });

  var state = {
    tab: "office",
    polling: null,
    chat: {
      mode: readStored(MODE_KEY, "single") === "meeting" ? "meeting" : "single",
      turns: [4, 6, 8].indexOf(Number(readStored(TURNS_KEY, "4"))) >= 0
        ? Number(readStored(TURNS_KEY, "4"))
        : 4,
      items: [],
      tidy: false,
      sending: false
    },
    office: {
      items: [],
      sending: false
    },
    lastError: { text: "", at: 0 }
  };

  // ---------------- 유틸 ----------------
  function $(selector, root) {
    return (root || document).querySelector(selector);
  }

  function readStored(key, fallback) {
    try {
      var value = sessionStorage.getItem(key);
      return value === null ? fallback : value;
    } catch (e) {
      return fallback;
    }
  }

  function writeStored(key, value) {
    try {
      sessionStorage.setItem(key, String(value));
    } catch (e) {
      /* 저장 실패는 무시 */
    }
  }

  function currentSession() {
    try {
      var raw = sessionStorage.getItem(SESSION_KEY);
      if (!raw) return null;
      var parsed = JSON.parse(raw);
      if (!parsed || !parsed.token) return null;
      if (parsed.expires_at && new Date(parsed.expires_at).getTime() < Date.now()) return null;
      return parsed;
    } catch (e) {
      return null;
    }
  }

  function saveSession(session) {
    try {
      if (session) sessionStorage.setItem(SESSION_KEY, JSON.stringify(session));
      else sessionStorage.removeItem(SESSION_KEY);
    } catch (e) {
      /* 무시 */
    }
  }

  function configReady() {
    return Boolean(
      CFG.GOOGLE_CLIENT_ID &&
        CFG.RELAY_URL &&
        CFG.GOOGLE_CLIENT_ID.indexOf("YOUR_") !== 0 &&
        CFG.RELAY_URL.indexOf("YOUR-") === -1
    );
  }

  function relayUrl(path) {
    return String(CFG.RELAY_URL || "").replace(/\/+$/, "") + path;
  }

  function fmtTime(iso) {
    if (!iso) return "";
    var date = new Date(iso);
    if (isNaN(date.getTime())) return "";
    return TIME_FMT.format(date);
  }

  function meetingInfo(item) {
    var match = MEET_HEADER.exec(String(item.message || "").trim());
    if (!match) return null;
    return { turn: Number(match[1]), max: Number(match[2]) };
  }

  function stripMeetingHeader(text) {
    return String(text || "").replace(MEET_HEADER, "").trim();
  }

  function targetLabel(source) {
    return source === "pickle" ? "피클AI" : source === "agent-room" ? "메타 뮤즈" : "채팅방";
  }

  function authorOf(item) {
    return item.source === "pickle" ? "pickle" : "muse";
  }

  function toast(message, ms) {
    var node = $("#toast");
    if (!node) return;
    node.textContent = message;
    node.hidden = false;
    window.clearTimeout(toast._timer);
    toast._timer = window.setTimeout(function () {
      node.hidden = true;
    }, ms || 2600);
  }

  function softError(message) {
    var now = Date.now();
    if (state.lastError.text === message && now - state.lastError.at < 30000) return;
    state.lastError = { text: message, at: now };
    toast(message);
  }

  // ---------------- API ----------------
  function ApiError(status, message) {
    this.status = status;
    this.message = message;
  }
  ApiError.prototype = Object.create(Error.prototype);

  function detailText(detail) {
    if (!detail) return "";
    if (typeof detail === "string") return detail;
    if (Array.isArray(detail)) {
      return detail
        .map(function (entry) {
          return entry && entry.msg ? entry.msg : JSON.stringify(entry);
        })
        .join(", ");
    }
    return JSON.stringify(detail);
  }

  function api(path, options) {
    options = options || {};
    var useAuth = options.auth !== false;
    var headers = { "Content-Type": "application/json" };
    var session = currentSession();
    if (useAuth && session) headers.Authorization = "Bearer " + session.token;

    return fetch(relayUrl(path), {
      method: options.method || "GET",
      headers: headers,
      body: options.body ? JSON.stringify(options.body) : undefined,
      cache: "no-store",
      credentials: "omit"
    }).then(
      function (response) {
        return response
          .json()
          .catch(function () {
            return null;
          })
          .then(function (data) {
            if (response.status === 401 && useAuth) {
              logout("세션이 만료됐어요. 다시 로그인해 주세요.");
              throw new ApiError(401, "unauthorized");
            }
            if (response.status === 429) {
              throw new ApiError(429, "요청이 잠깐 몰렸어요. 잠시 뒤 다시 시도해 주세요.");
            }
            if (!response.ok) {
              throw new ApiError(response.status, detailText(data && data.detail) || "요청에 실패했어요 (" + response.status + ")");
            }
            return data;
          });
      },
      function () {
        throw new ApiError(0, "릴레이 서버에 연결하지 못했어요. 잠시 뒤 다시 시도해 주세요.");
      }
    );
  }

  // ---------------- 화면 전환 ----------------
  function showLogin(message) {
    $("#app-screen").hidden = true;
    $("#login-screen").hidden = false;
    // 넘겨받은 메시지가 있을 때만 교체한다(설정 안내를 지우지 않도록).
    if (message !== undefined && message !== null) {
      var msg = $("#login-msg");
      msg.textContent = message;
      msg.className = message ? "login-msg" : "login-msg info";
    }
  }

  function showApp() {
    var session = currentSession();
    if (!session) {
      showLogin("");
      return;
    }
    $("#login-screen").hidden = true;
    $("#app-screen").hidden = false;
    $("#me-email").textContent = session.email || "";
    state.lastError = { text: "", at: 0 };
    loadActive(true);
    startPolling();
  }

  function logout(message) {
    saveSession(null);
    stopPolling();
    state.chat.items = [];
    state.office.items = [];
    $("#chat-feed").textContent = "";
    $("#office-list").textContent = "";
    if (window.google && google.accounts && google.accounts.id) {
      try {
        google.accounts.id.disableAutoSelect();
      } catch (e) {
        /* 무시 */
      }
    }
    showLogin(message || "");
  }

  // ---------------- Google 로그인 ----------------
  function loadGis() {
    return new Promise(function (resolve, reject) {
      if (window.google && google.accounts && google.accounts.id) {
        resolve();
        return;
      }
      var existing = document.querySelector("script[data-gis]");
      if (existing) {
        existing.addEventListener("load", function () {
          resolve();
        });
        existing.addEventListener("error", function () {
          reject(new Error("gis_load_failed"));
        });
        return;
      }
      var script = document.createElement("script");
      script.src = "https://accounts.google.com/gsi/client";
      script.async = true;
      script.defer = true;
      script.setAttribute("data-gis", "1");
      script.onload = function () {
        resolve();
      };
      script.onerror = function () {
        reject(new Error("gis_load_failed"));
      };
      document.head.appendChild(script);
    });
  }

  function handleCredential(response) {
    if (!response || !response.credential) {
      $("#login-msg").textContent = "Google 로그인 응답을 받지 못했어요.";
      return;
    }
    $("#login-msg").className = "login-msg info";
    $("#login-msg").textContent = "확인 중…";
    api("/api/auth/google", { method: "POST", auth: false, body: { credential: response.credential } })
      .then(function (data) {
        saveSession({
          token: data.session_token,
          email: data.email,
          name: data.name || "",
          expires_at: data.expires_at
        });
        $("#login-msg").textContent = "";
        showApp();
      })
      .catch(function (error) {
        var text =
          error.status === 403
            ? "이 계정은 허용 목록에 없어요. ALLOWED_EMAILS 를 확인해 주세요."
            : error.status === 500
            ? "서버에 GOOGLE_CLIENT_ID 가 설정되지 않았어요."
            : error.message || "로그인에 실패했어요.";
        $("#login-msg").className = "login-msg";
        $("#login-msg").textContent = text;
      });
  }

  function initLoginScreen() {
    if (!configReady()) {
      var msg = $("#login-msg");
      msg.className = "login-msg info";
      msg.textContent = "config.js 에 GOOGLE_CLIENT_ID 와 RELAY_URL 을 먼저 채워 주세요.";
      $("#google-button").hidden = true;
      return;
    }
    loadGis()
      .then(function () {
        google.accounts.id.initialize({
          client_id: CFG.GOOGLE_CLIENT_ID,
          callback: handleCredential,
          auto_select: false,
          cancel_on_tap_outside: true,
          ux_mode: "popup"
        });
        google.accounts.id.renderButton($("#google-button"), {
          type: "standard",
          theme: "outline",
          size: "large",
          shape: "pill",
          text: "signin_with",
          logo_alignment: "left",
          locale: "ko",
          width: 260
        });
      })
      .catch(function () {
        $("#login-fallback").hidden = false;
        $("#login-msg").className = "login-msg";
        $("#login-msg").textContent = "Google 로그인 위젯을 불러오지 못했어요. 네트워크를 확인한 뒤 새로고침해 주세요.";
      });

    $("#login-fallback").addEventListener("click", function () {
      if (window.google && google.accounts && google.accounts.id) google.accounts.id.prompt();
    });
  }

  // ---------------- 탭 ----------------
  function setTab(tab) {
    if (tab !== "office" && tab !== "chat") return;
    state.tab = tab;
    document.querySelectorAll(".tab").forEach(function (button) {
      var active = button.getAttribute("data-tab") === tab;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-selected", active ? "true" : "false");
    });
    $("#panel-office").hidden = tab !== "office";
    $("#panel-chat").hidden = tab !== "chat";
    loadActive(true);
    startPolling();
  }

  function loadActive(force) {
    if ($("#app-screen").hidden) return;
    if (state.tab === "office") loadOffice();
    else loadChat();
  }

  function startPolling() {
    stopPolling();
    if ($("#app-screen").hidden) return;
    var interval = state.tab === "office" ? POLL_OFFICE_MS : POLL_CHAT_MS;
    state.polling = window.setInterval(loadActive, interval);
  }

  function stopPolling() {
    if (state.polling) window.clearInterval(state.polling);
    state.polling = null;
  }

  // ---------------- 탭 1: 비서실 지시 ----------------
  function loadOffice() {
    return api("/api/agent-chat/feed?limit=100")
      .then(function (data) {
        state.office.items = (data && data.items) || [];
        renderOffice(state.office.items);
      })
      .catch(function (error) {
        if (error.status !== 401) softError(error.message);
      });
  }

  function renderOffice(items) {
    var list = $("#office-list");
    list.textContent = "";
    var singles = items
      .filter(function (item) {
        return Number(item.max_turns || 1) === 1;
      })
      .slice()
      .reverse();
    $("#office-empty").hidden = singles.length > 0;

    var unacked = [];
    singles.forEach(function (item) {
      var li = document.createElement("li");
      li.className = "card";

      var top = document.createElement("div");
      top.className = "card-top";

      var target = document.createElement("span");
      target.className = "chip " + (item.source === "pickle" ? "chip-pickle" : "chip-muse");
      target.textContent = targetLabel(item.source);
      top.appendChild(target);

      var status = document.createElement("span");
      status.className = "chip " + (item.status === "done" ? "chip-done" : "chip-pending");
      status.textContent = item.status === "done" ? "답변 도착" : "대기 중";
      top.appendChild(status);

      var time = document.createElement("span");
      time.className = "card-time";
      time.textContent = fmtTime(item.created_at);
      top.appendChild(time);

      li.appendChild(top);

      var text = document.createElement("p");
      text.className = "card-text";
      text.textContent = stripMeetingHeader(item.message);
      li.appendChild(text);

      if (item.status === "done" && item.reply) {
        var reply = document.createElement("div");
        reply.className = "card-reply";
        reply.textContent = item.reply;
        li.appendChild(reply);
        if (!item.acked) unacked.push(item.id);
      }

      list.appendChild(li);
    });

    if (unacked.length) ackIds(unacked);
  }

  function ackIds(ids) {
    api("/api/muse-chat/ack", { method: "POST", body: { ids: ids } })
      .then(function () {
        state.office.items = state.office.items.map(function (item) {
          if (ids.indexOf(item.id) >= 0) item.acked = true;
          return item;
        });
      })
      .catch(function (error) {
        if (error.status !== 401) softError("답변 확인 처리에 실패했어요.");
      });
  }

  function sendOffice(event) {
    event.preventDefault();
    if (state.office.sending) return;
    var textarea = $("#office-message");
    var message = textarea.value.trim();
    if (!message) {
      toast("지시 내용을 적어 주세요.");
      return;
    }
    var target = $("#office-target").value;
    state.office.sending = true;
    var button = $("#office-send");
    button.disabled = true;
    button.textContent = "보내는 중…";

    api("/api/muse-chat/send", {
      method: "POST",
      body: { message: message, meeting_turns: 1, source: target }
    })
      .then(function () {
        textarea.value = "";
        toast(target === "pickle" ? "피클AI에게 지시를 보냈어요." : "메타 뮤즈에게 지시를 보냈어요.");
        return loadOffice();
      })
      .catch(function (error) {
        if (error.status !== 401) toast(error.message || "보내지 못했어요.");
      })
      .finally(function () {
        state.office.sending = false;
        button.disabled = false;
        button.textContent = "지시 보내기";
      });
  }

  // ---------------- 탭 2: 에이전트 채팅방 ----------------
  function loadChat() {
    return api("/api/agent-chat/feed?limit=80")
      .then(function (data) {
        state.chat.items = (data && data.items) || [];
        renderFeed(state.chat.items);
      })
      .catch(function (error) {
        if (error.status !== 401) softError(error.message);
      });
  }

  function bubbleElement(kind, label, text, iso) {
    var row = document.createElement("div");
    row.className = "msg " + (kind === "me" ? "me" : kind);

    var who = document.createElement("div");
    who.className = "who-label";
    who.textContent = label;
    row.appendChild(who);

    var bubble = document.createElement("div");
    bubble.className = "bubble";
    bubble.textContent = text;
    row.appendChild(bubble);

    var time = document.createElement("div");
    time.className = "msg-time";
    time.textContent = fmtTime(iso);
    row.appendChild(time);
    return row;
  }

  function badgeElement(item, info) {
    var who = targetLabel(item.source);
    var badge = document.createElement("div");
    badge.className = "relay-badge";
    badge.textContent =
      "🤝 회의 " + info.turn + "/" + info.max + " · " + who + "에게 " +
      (item.status === "done" ? "답변 완료" : "전달 중");
    badge.title = stripMeetingHeader(item.message);
    return badge;
  }

  function renderFeed(items) {
    if (Array.isArray(items)) state.chat.items = items;
    var feed = $("#chat-feed");
    var nearBottom = feed.scrollHeight - feed.scrollTop - feed.clientHeight < 90;
    var wasEmpty = feed.childElementCount === 0;
    feed.textContent = "";

    if (!items.length) {
      var empty = document.createElement("p");
      empty.className = "feed-empty";
      empty.textContent = "아직 대화가 없어요. 아래에서 첫 메시지를 보내 보세요.";
      feed.appendChild(empty);
      return;
    }

    items.forEach(function (item) {
      var info = meetingInfo(item);
      var isRelay = Boolean(info && Number(item.max_turns || 1) > 1 && info.turn >= 2);

      if (isRelay) {
        if (!state.chat.tidy) feed.appendChild(badgeElement(item, info));
      } else {
        feed.appendChild(bubbleElement("me", AUTHORS.me, stripMeetingHeader(item.message), item.created_at));
      }

      if (item.status === "done" && item.reply) {
        var author = authorOf(item);
        feed.appendChild(bubbleElement(author, AUTHORS[author], item.reply, item.replied_at || item.created_at));
      }
    });

    if (nearBottom || wasEmpty) feed.scrollTop = feed.scrollHeight;
  }

  function applyTidy(tidy) {
    state.chat.tidy = tidy;
    $("#tidy").disabled = tidy;
    $("#untidy").disabled = !tidy;
    renderFeed(state.chat.items);
    toast(tidy ? "화면에서만 접었어요. 되돌리기로 복구돼요." : "접은 중계문을 다시 폈어요.");
  }

  function setMode(mode) {
    state.chat.mode = mode === "meeting" ? "meeting" : "single";
    writeStored(MODE_KEY, state.chat.mode);
    document.querySelectorAll(".seg-btn").forEach(function (button) {
      var active = button.getAttribute("data-mode") === state.chat.mode;
      button.classList.toggle("is-active", active);
      button.setAttribute("aria-pressed", active ? "true" : "false");
    });
    $("#turn-pills").hidden = state.chat.mode !== "meeting";
  }

  function setTurns(turns) {
    state.chat.turns = [4, 6, 8].indexOf(Number(turns)) >= 0 ? Number(turns) : 4;
    writeStored(TURNS_KEY, state.chat.turns);
    document.querySelectorAll(".pill").forEach(function (button) {
      button.classList.toggle("is-active", Number(button.getAttribute("data-turns")) === state.chat.turns);
    });
  }

  function autoGrow(textarea) {
    textarea.style.height = "auto";
    textarea.style.height = Math.min(textarea.scrollHeight, 132) + "px";
  }

  function sendChat(event) {
    event.preventDefault();
    if (state.chat.sending) return;
    var textarea = $("#chat-message");
    var message = textarea.value.trim();
    if (!message) {
      toast("메시지를 입력해 주세요.");
      return;
    }
    var turns = state.chat.mode === "meeting" ? state.chat.turns : 1;
    state.chat.sending = true;
    var button = $("#chat-send");
    button.disabled = true;
    button.textContent = "보내는 중";

    api("/api/muse-chat/send", {
      method: "POST",
      body: { message: message, meeting_turns: turns, source: "web" }
    })
      .then(function () {
        textarea.value = "";
        autoGrow(textarea);
        toast(turns > 1 ? "자동 회의 " + turns + "턴을 시작했어요." : "메시지를 보냈어요.");
        return loadChat();
      })
      .catch(function (error) {
        if (error.status !== 401) toast(error.message || "보내지 못했어요.");
      })
      .finally(function () {
        state.chat.sending = false;
        button.disabled = false;
        button.textContent = "보내기";
      });
  }

  // ---------------- 시작 ----------------
  function bindEvents() {
    document.querySelectorAll(".tab").forEach(function (button) {
      button.addEventListener("click", function () {
        setTab(button.getAttribute("data-tab"));
      });
    });

    $("#logout").addEventListener("click", function () {
      logout("");
    });

    $("#office-form").addEventListener("submit", sendOffice);
    $("#chat-form").addEventListener("submit", sendChat);

    document.querySelectorAll(".seg-btn").forEach(function (button) {
      button.addEventListener("click", function () {
        setMode(button.getAttribute("data-mode"));
      });
    });

    document.querySelectorAll(".pill").forEach(function (button) {
      button.addEventListener("click", function () {
        setTurns(button.getAttribute("data-turns"));
      });
    });

    $("#tidy").addEventListener("click", function () {
      applyTidy(true);
    });
    $("#untidy").addEventListener("click", function () {
      applyTidy(false);
    });

    var chatInput = $("#chat-message");
    chatInput.addEventListener("input", function () {
      autoGrow(chatInput);
    });
    chatInput.addEventListener("keydown", function (event) {
      if (event.key === "Enter" && !event.shiftKey && !event.isComposing && window.innerWidth >= 640) {
        event.preventDefault();
        $("#chat-form").requestSubmit();
      }
    });

    document.addEventListener("visibilitychange", function () {
      if (!document.hidden) loadActive(true);
    });
  }

  function boot() {
    bindEvents();
    setMode(state.chat.mode);
    setTurns(state.chat.turns);
    $("#tidy").disabled = false;
    $("#untidy").disabled = true;
    initLoginScreen();

    if (currentSession()) showApp();
    else showLogin();
  }

  // 테스트·디버그용(비밀값 없음): 렌더 함수만 노출
  window.AIO = {
    renderFeed: renderFeed,
    renderOffice: renderOffice,
    stripMeetingHeader: stripMeetingHeader,
    meetingInfo: meetingInfo,
    state: state
  };

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", boot);
  } else {
    boot();
  }
})();
