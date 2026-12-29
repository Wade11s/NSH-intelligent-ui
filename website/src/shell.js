/* nsh-intelligent-ui showcase shell — vanilla JS, no dependencies, no dynamic code.
 * Keeps the NSH player <iframe> mounted across client-side page switches, matching
 * shadcn-nsh's PlayerPanel behavior (postMessage demo/theme/palette updates).
 */

(function () {
  "use strict";

  let state = {
    theme: document.documentElement.classList.contains("dark") ? "dark" : "light",
    palette: "lab-green",
    layout: "phone",
    demo: "",
    example: -1,
    chatView: false,
    chatOnly: false,
    view: "preview",
    playerReady: false,
    frameLoaded: false,
    sourceHtml: "",
    examples: [],
  };

  function readJsonScript(id) {
    let el = document.getElementById(id);
    if (!el) return null;
    try {
      return JSON.parse(el.textContent || "null");
    } catch (_err) {
      return null;
    }
  }

  function readStored(key, fallback) {
    try {
      let v = window.localStorage.getItem(key);
      return v === null ? fallback : v;
    } catch (_err) {
      return fallback;
    }
  }

  function writeStored(key, value) {
    try {
      window.localStorage.setItem(key, value);
    } catch (_err) {
      // Storage disabled — keep in-memory state only.
    }
  }

  function pageData() {
    let data = readJsonScript("iui-page-data") || {};
    return {
      slug: data.slug || "",
      demoId: data.demoId || data.slug || "overview",
      sourceHtml: data.sourceHtml || "",
      chatDefault: data.chatDefault === true,
      chatOnly: data.chatOnly === true,
      examples: Array.isArray(data.examples) ? data.examples : [],
    };
  }

  function playerUrl(demo, example) {
    let params = new URLSearchParams({
      demo: demo,
      idiom: state.layout === "desktop" ? "desktop" : "phone",
      theme: state.theme,
      palette: state.palette,
    });
    if (example >= 0) params.set("example", String(example));
    if (state.chatView) params.set("chat", "1");
    return "/player/?" + params.toString();
  }

  function playerFrame() {
    return document.getElementById("demo-iframe");
  }

  function postToPlayer(msg) {
    let frame = playerFrame();
    if (frame && frame.contentWindow && state.playerReady) {
      frame.contentWindow.postMessage(msg, window.location.origin);
    }
  }

  function syncOpenAlone() {
    let link = document.getElementById("open-alone-link");
    if (link) link.href = playerUrl(state.demo, state.example);
  }

  function reloadIframeSrc() {
    let frame = playerFrame();
    if (!frame) return;
    state.playerReady = false;
    state.frameLoaded = false;
    frame.classList.toggle("desktop", state.layout === "desktop");
    let nextSrc = playerUrl(state.demo, state.example);
    if (frame.getAttribute("src") !== nextSrc) frame.setAttribute("src", nextSrc);
    frame.dataset.theme = state.theme;
    syncOpenAlone();
  }

  function setSegActive(attr, value) {
    let nodes = document.querySelectorAll("[" + attr + "]");
    for (let i = 0; i < nodes.length; i++) {
      let btn = nodes[i];
      let active = btn.getAttribute(attr) === value;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-selected", active ? "true" : "false");
    }
  }

  function applyTheme(theme, toPlayer) {
    state.theme = theme === "dark" ? "dark" : "light";
    document.documentElement.classList.toggle("dark", state.theme === "dark");
    writeStored("iui-site-theme", state.theme);
    setSegActive("data-theme-choice", state.theme);
    syncOpenAlone();
    if (toPlayer !== false) postToPlayer({ theme: state.theme });
  }

  function applyPalette(palette, toPlayer) {
    if (typeof palette !== "string" || !palette) return;
    state.palette = palette;
    writeStored("iui-site-palette", state.palette);
    let selects = document.querySelectorAll("select[data-player-palette]");
    for (let i = 0; i < selects.length; i++) selects[i].value = state.palette;
    let swatches = document.querySelectorAll("[data-palette-swatch]");
    for (let j = 0; j < swatches.length; j++) {
      swatches[j].classList.toggle("active", swatches[j].getAttribute("data-palette-swatch") === state.palette);
    }
    syncOpenAlone();
    if (toPlayer !== false) postToPlayer({ palette: state.palette });
  }

  function updateChatToggleUi() {
    var seg = document.getElementById("chat-view-seg");
    var btn = seg ? seg.querySelector("[data-chat-toggle]") : null;
    if (seg) seg.hidden = state.chatOnly;
    if (btn) {
      btn.classList.toggle("active", state.chatView);
      btn.setAttribute("aria-pressed", state.chatView ? "true" : "false");
    }
    var contentSelects = document.querySelectorAll("select[data-content-select]");
    for (var i = 0; i < contentSelects.length; i++) {
      contentSelects[i].hidden = state.chatOnly;
    }
  }

  function setView(view) {
    state.view = view === "source" ? "source" : "preview";
    setSegActive("data-view-choice", state.view);
    let preview = document.getElementById("player-preview-panel");
    let source = document.getElementById("player-source-panel");
    if (preview) preview.hidden = state.view !== "preview";
    if (source) source.hidden = state.view !== "source";
  }

  function applyContentSelect(index, toPlayer) {
    let n = Number(index);
    state.example = Number.isFinite(n) ? Math.floor(n) : -1;
    let codeEl = document.getElementById("player-source-code");
    if (codeEl) {
      codeEl.innerHTML =
        state.example >= 0 && state.examples[state.example]
          ? state.examples[state.example].html
          : state.sourceHtml;
    }
    let selects = document.querySelectorAll("select[data-content-select]");
    for (let i = 0; i < selects.length; i++) selects[i].value = String(state.example);
    syncOpenAlone();
    if (toPlayer !== false) postToPlayer({ demo: state.demo, example: state.example, chat: state.chatView });
  }

  function rebuildContentOptions() {
    let selects = document.querySelectorAll("select[data-content-select]");
    for (let s = 0; s < selects.length; s++) {
      let sel = selects[s];
      sel.replaceChildren();
      let mainOpt = document.createElement("option");
      mainOpt.value = "-1";
      mainOpt.textContent = "Main demo";
      sel.appendChild(mainOpt);
      for (let i = 0; i < state.examples.length; i++) {
        let opt = document.createElement("option");
        opt.value = String(i);
        let title = state.examples[i].title || "Example " + (i + 1);
        if (title.length > 42) title = title.slice(0, 39) + "…";
        opt.textContent = "Example " + (i + 1) + ": " + title;
        sel.appendChild(opt);
      }
      sel.value = String(state.example);
    }
  }

  function updateActiveNav(slug) {
    let links = document.querySelectorAll(".sidebar-link[data-page-slug]");
    for (let i = 0; i < links.length; i++) {
      links[i].classList.toggle("active", links[i].getAttribute("data-page-slug") === slug);
    }
    let mobile = document.querySelector(".mobile-page-select");
    if (mobile) mobile.value = location.pathname;
    let navLinks = document.querySelectorAll("[data-top-nav]");
    for (let j = 0; j < navLinks.length; j++) {
      let section = navLinks[j].getAttribute("data-top-nav");
      let on = section === "components" && location.pathname.indexOf("/components/") === 0;
      if (section === "themes") on = location.pathname.indexOf("/themes") === 0;
      if (section === "chat") on = location.pathname.indexOf("/chat") === 0;
      if (section === "showcase") on = location.pathname === "/components/weather-compare/";
      if (section === "docs") on = location.pathname.indexOf("/docs") === 0;
      navLinks[j].classList.toggle("active", on);
    }
  }

  function cloneChildrenInto(target, source) {
    if (!target || !source) return;
    let clones = [];
    for (let i = 0; i < source.childNodes.length; i++) {
      clones.push(source.childNodes[i].cloneNode(true));
    }
    target.replaceChildren.apply(target, clones);
  }

  let navToken = 0;

  function navigateTo(href, push) {
    let token = ++navToken;
    let targetUrl = new URL(href, window.location.origin);
    return window
      .fetch(targetUrl.pathname, { credentials: "same-origin" })
      .then(function (res) {
        if (!res.ok) throw new Error("HTTP " + res.status);
        return res.text();
      })
      .then(function (html) {
        if (token !== navToken) return;
        let doc = new DOMParser().parseFromString(html, "text/html");
        let nextPlayer = doc.getElementById("player-panel");
        let curPlayer = document.getElementById("player-panel");
        if (!nextPlayer || !curPlayer) {
          if (token === navToken) window.location.assign(targetUrl.href);
          return;
        }
        cloneChildrenInto(document.getElementById("page-header"), doc.getElementById("page-header"));
        cloneChildrenInto(document.getElementById("page-body"), doc.getElementById("page-body"));
        let nextJson = doc.getElementById("iui-page-data");
        let curJson = document.getElementById("iui-page-data");
        if (nextJson && curJson) curJson.textContent = nextJson.textContent;
        document.title = doc.title;
        if (push !== false) window.history.pushState({}, "", targetUrl.pathname);

        let data = pageData();
        state.demo = data.demoId;
        state.example = -1;
        state.chatOnly = data.chatOnly === true;
        state.chatView = data.chatDefault === true || state.chatOnly;
        state.sourceHtml = data.sourceHtml;
        state.examples = data.examples;
        updateActiveNav(data.slug);
        rebuildContentOptions();
        updateChatToggleUi();
        let codeEl = document.getElementById("player-source-code");
        if (codeEl) codeEl.innerHTML = state.sourceHtml;
        let frame = playerFrame();
        if (frame) frame.title = "Live demo: " + state.demo;
        setView(state.view);
        applyPalette(state.palette, false);
        applyTheme(state.theme, false);
        if (state.playerReady) {
          postToPlayer({ demo: state.demo, example: -1, chat: state.chatView });
        } else {
          reloadIframeSrc();
        }
        window.scrollTo({ top: 0, left: 0, behavior: "auto" });
      })
      .catch(function () {
        if (token !== navToken) return;
        window.location.assign(targetUrl.href);
      });
  }

  const copyTimers = new WeakMap();

  function legacyCopy(text) {
    const ta = document.createElement("textarea");
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    let ok = false;
    try { ok = document.execCommand("copy"); } catch (_e) { ok = false; }
    document.body.removeChild(ta);
    return ok;
  }

  function copyText(text, button) {
    const done = function () {
      if (!button) return;
      if (!button.hasAttribute("data-orig-label")) {
        button.setAttribute("data-orig-label", button.textContent || "Copy");
      }
      button.textContent = "Copied!";
      const oldTimer = copyTimers.get(button);
      if (oldTimer) window.clearTimeout(oldTimer);
      const timer = window.setTimeout(function () {
        button.textContent = button.getAttribute("data-orig-label") || "Copy";
        copyTimers.delete(button);
      }, 1400);
      copyTimers.set(button, timer);
    };
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, function () {
        if (legacyCopy(text)) done();
      });
    } else if (legacyCopy(text)) {
      done();
    }
  }


  // Search dialog
  let searchIndex = null;
  let searchSelected = 0;
  let searchMatches = [];

  function openSearch() {
    let dialog = document.getElementById("search-dialog");
    if (!dialog) return;
    if (!searchIndex) searchIndex = readJsonScript("search-index") || [];
    if (!dialog.open) dialog.showModal();
    let input = document.getElementById("search-input");
    if (input) {
      input.value = "";
      input.focus();
    }
    renderSearch("");
  }

  function renderSearch(query) {
    let list = document.getElementById("search-results");
    if (!list || !searchIndex) return;
    let q = query.trim().toLowerCase();
    let scored = [];
    for (let i = 0; i < searchIndex.length; i++) {
      let item = searchIndex[i];
      let hayTitle = item.title.toLowerCase();
      let hayAll = (item.title + " " + item.group + " " + item.description + " " + (item.keywords || "")).toLowerCase();
      let score = -1;
      if (!q) score = 1;
      else if (hayTitle === q) score = 100;
      else if (hayTitle.indexOf(q) === 0) score = 80;
      else if (hayTitle.indexOf(q) >= 0) score = 60;
      else if (hayAll.indexOf(q) >= 0) score = 30;
      if (score >= 0) scored.push({ score: score, item: item });
    }
    scored.sort(function (a, b) { return b.score - a.score; });
    searchMatches = scored.slice(0, 16).map(function (s) { return s.item; });
    searchSelected = Math.min(searchSelected, Math.max(0, searchMatches.length - 1));
    list.replaceChildren();
    for (let j = 0; j < searchMatches.length; j++) {
      (function (entry, idx) {
        let li = document.createElement("li");
        li.className = "search-result-item" + (idx === searchSelected ? " selected" : "");
        let a = document.createElement("a");
        a.href = entry.href;
        a.setAttribute("data-search-href", entry.href);
        let title = document.createElement("span");
        title.className = "sr-title";
        title.textContent = entry.title + " · " + entry.group;
        let desc = document.createElement("span");
        desc.className = "sr-desc";
        desc.textContent = entry.description;
        a.appendChild(title);
        a.appendChild(desc);
        li.appendChild(a);
        list.appendChild(li);
      })(searchMatches[j], j);
    }
  }

  function runSearchSelected() {
    let entry = searchMatches[searchSelected];
    if (!entry) return;
    closeSearch();
    if (entry.href.indexOf("/docs") === 0) window.location.assign(entry.href);
    else navigateTo(entry.href, true);
  }

  function closeSearch() {
    let dialog = document.getElementById("search-dialog");
    if (dialog && dialog.open) dialog.close();
  }

  // Delegated listeners so swapped page sections never need rebinding.
  document.addEventListener("click", function (event) {
    let target = event.target;
    if (!(target instanceof Element)) return;

    let viewBtn = target.closest("[data-view-choice]");
    if (viewBtn) { setView(viewBtn.getAttribute("data-view-choice")); return; }

    if (target.closest("[data-action='toggle-appearance']")) {
      applyTheme(state.theme === "dark" ? "light" : "dark", true);
      return;
    }

    let themeBtn = target.closest("[data-theme-choice]");
    if (themeBtn) { applyTheme(themeBtn.getAttribute("data-theme-choice"), true); return; }

    let layoutBtn = target.closest("[data-layout]");
    if (layoutBtn) {
      let nextLayout = layoutBtn.getAttribute("data-layout") === "desktop" ? "desktop" : "phone";
      state.layout = nextLayout;
      writeStored("iui-site-layout", nextLayout);
      setSegActive("data-layout", state.layout);
      reloadIframeSrc();
      return;
    }

    let paletteSwatch = target.closest("[data-palette-swatch]");
    if (paletteSwatch) {
      applyPalette(paletteSwatch.getAttribute("data-palette-swatch"), true);
      return;
    }

    if (target.closest("[data-chat-toggle]")) {
      state.chatView = !state.chatView;
      updateChatToggleUi();
      syncOpenAlone();
      postToPlayer({ demo: state.demo, example: state.example, chat: state.chatView });
      return;
    }

    let sendChatPromptBtn = target.closest("[data-send-chat-prompt]");
    if (sendChatPromptBtn) {
      let promptText = sendChatPromptBtn.getAttribute("data-send-chat-prompt") || "";
      if (promptText) postToPlayer({ chatPrompt: promptText });
      let chatPanel = document.getElementById("player-panel");
      if (chatPanel) {
        let reduceMotion = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        chatPanel.scrollIntoView({ behavior: reduceMotion ? "auto" : "smooth", block: "start" });
      }
      return;
    }

    let runExample = target.closest("[data-run-example]");
    if (runExample) {
      let idx = Number(runExample.getAttribute("data-run-example"));
      applyContentSelect(idx, true);
      setView("preview");
      let panel = document.getElementById("player-panel");
      if (panel) {
        let reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        panel.scrollIntoView({ behavior: reduce ? "auto" : "smooth", block: "start" });
      }
      return;
    }

    let copyBtn = target.closest("[data-copy]");
    if (copyBtn) {
      let text = copyBtn.getAttribute("data-copy") || "";
      if (copyBtn.hasAttribute("data-copy-from")) {
        let src = document.querySelector(copyBtn.getAttribute("data-copy-from"));
        if (src) text = src.textContent || "";
      }
      copyText(text, copyBtn);
      return;
    }

    if (target.closest("[data-open-search]")) { openSearch(); return; }
    if (target.closest("[data-close-search]")) { closeSearch(); return; }

    let searchLink = target.closest("[data-search-href]");
    if (searchLink) {
      event.preventDefault();
      let shref = searchLink.getAttribute("data-search-href");
      closeSearch();
      if (shref.indexOf("/docs") === 0) window.location.assign(shref);
      else navigateTo(shref, true);
      return;
    }

    let spaLink = target.closest("a[data-spa]");
    if (spaLink && event.button === 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey && !event.altKey) {
      event.preventDefault();
      let href = spaLink.getAttribute("href");
      if (href) navigateTo(href, true);
    }
  });

  document.addEventListener("change", function (event) {
    let target = event.target;
    if (!(target instanceof Element)) return;
    if (target.matches("select[data-player-palette]")) {
      applyPalette(target.value, true);
    } else if (target.matches("select[data-content-select]")) {
      applyContentSelect(target.value, true);
    } else if (target.matches(".mobile-page-select")) {
      if (target.value.indexOf("/docs") === 0) window.location.assign(target.value);
      else navigateTo(target.value, true);
    }
  });

  document.addEventListener("input", function (event) {
    let target = event.target;
    if (target && target.id === "search-input") {
      searchSelected = 0;
      renderSearch(target.value);
    }
  });

  document.addEventListener("keydown", function (event) {
    if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === "k") {
      event.preventDefault();
      openSearch();
      return;
    }
    let active = document.activeElement;
    let inField = active && (active.tagName === "INPUT" || active.tagName === "TEXTAREA" || active.tagName === "SELECT");
    if (event.key === "/" && !inField) {
      event.preventDefault();
      openSearch();
      return;
    }
    let dialog = document.getElementById("search-dialog");
    if (dialog && dialog.open) {
      if (event.key === "ArrowDown") {
        event.preventDefault();
        searchSelected = Math.min(searchMatches.length - 1, searchSelected + 1);
        renderSearch(document.getElementById("search-input").value);
      } else if (event.key === "ArrowUp") {
        event.preventDefault();
        searchSelected = Math.max(0, searchSelected - 1);
        renderSearch(document.getElementById("search-input").value);
      } else if (event.key === "Enter" && document.activeElement && document.activeElement.id === "search-input") {
        event.preventDefault();
        runSearchSelected();
      }
    }
  });

  window.addEventListener("message", function (event) {
    let frame = playerFrame();
    if (!frame || event.source !== frame.contentWindow) return;
    if (event.data && event.data.player === "ready") {
      state.playerReady = true;
      state.frameLoaded = true;
      frame.dataset.theme = state.theme;
      postToPlayer({ theme: state.theme });
      postToPlayer({ palette: state.palette });
      postToPlayer({ demo: state.demo, example: state.example, chat: state.chatView });
    }
  });

  window.addEventListener("popstate", function () {
    let onComponent = location.pathname.indexOf("/components/") === 0 || location.pathname === "/" || location.pathname.indexOf("/themes") === 0 || location.pathname.indexOf("/chat") === 0;
    if (onComponent && document.getElementById("player-panel")) navigateTo(location.pathname, false);
  });

  function init() {
    let data = pageData();
    state.demo = data.demoId;
    state.chatOnly = data.chatOnly === true;
    state.chatView = data.chatDefault === true || state.chatOnly;
    state.sourceHtml = data.sourceHtml;
    state.examples = data.examples;
    state.palette = readStored("iui-site-palette", state.palette);
    state.layout = readStored("iui-site-layout", "phone") === "desktop" ? "desktop" : "phone";
    state.theme = readStored("iui-site-theme", state.theme) === "dark" ? "dark" : "light";

    applyTheme(state.theme, false);
    applyPalette(state.palette, false);
    setSegActive("data-layout", state.layout);
    setView("preview");
    rebuildContentOptions();
    updateChatToggleUi();
    updateActiveNav(data.slug);

    let frame = playerFrame();
    if (frame) {
      frame.addEventListener("load", function () {
        state.frameLoaded = true;
        // Player posts `player: ready` when module execution completes; nudge
        // current state again once frame DOM has loaded.
        window.setTimeout(function () {
          postToPlayer({ theme: state.theme });
          postToPlayer({ palette: state.palette });
          postToPlayer({ demo: state.demo, example: state.example, chat: state.chatView });
        }, 120);
      });
    }
    reloadIframeSrc();
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
