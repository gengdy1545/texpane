// Simulated Orca custom-editor frame API for the browser test.
//
// Implements the documented `window.orca` surface used by plugin/dist/editor:
//   - orca.document.session({decode, encode, merge}) with value/readOnly/change/onReplace/dispose
//   - orca.plugin.request(name, input, {signal, timeoutMs}) / orca.plugin.on(event, handler)
//   - orca.on('theme' | 'editor.flush' | 'editor.document', handler)
//   - orca.host.call('workspace.readContext' | 'editor.readTypography')
// Document edits, pending-edit flush on save, outside writes and three-way merge handling are
// performed host-side by orca_host.mjs; this file is the frame half of the bridge.
//
// The placeholder below is replaced with per-tab JSON by tests/browser/orca_flow.py.
(function installOrcaFrameBridge(config) {
  'use strict';

  var cfg = config || {};
  var serverUrl = typeof cfg.serverUrl === 'string' ? cfg.serverUrl : '';
  var tabId = typeof cfg.tabId === 'string' && cfg.tabId ? cfg.tabId : 'editor-frame';

  function wireError(code, message) {
    var err = new Error(message || code);
    err.code = code || 'bridge_error';
    return err;
  }

  function disposeOf(cleanup) {
    var disposed = false;
    return {
      dispose: function () {
        if (disposed) return;
        disposed = true;
        try {
          cleanup();
        } catch {
          /* ignore */
        }
      }
    };
  }

  async function postJson(pathname, body, options) {
    var opts = options || {};
    var controller = new AbortController();
    var timeoutMs = typeof opts.timeoutMs === 'number' && opts.timeoutMs > 0 ? opts.timeoutMs : 30000;
    var timer = setTimeout(function () {
      controller.abort();
    }, timeoutMs);
    var abortListener = null;
    if (opts.signal) {
      if (opts.signal.aborted) controller.abort();
      else {
        abortListener = function () {
          controller.abort();
        };
        opts.signal.addEventListener('abort', abortListener, { once: true });
      }
    }
    try {
      var res = await fetch(serverUrl + pathname, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body === undefined ? null : body),
        cache: 'no-store',
        signal: controller.signal
      });
      var text = await res.text();
      var json;
      try {
        json = JSON.parse(text);
      } catch {
        throw wireError('bridge_error', 'bridge returned non-JSON response');
      }
      if (!res.ok || (json && json.ok === false)) {
        var info = (json && json.error) || {};
        throw wireError(info.code || 'bridge_error', info.message || 'bridge request failed (' + res.status + ')');
      }
      return json;
    } catch (err) {
      if (err && err.name === 'AbortError') throw wireError('timeout', 'bridge request timed out');
      throw err;
    } finally {
      clearTimeout(timer);
      if (opts.signal && abortListener) opts.signal.removeEventListener('abort', abortListener);
    }
  }

  // ------------------------------------------------------------------ listeners

  var pluginListeners = new Map();
  var frameListeners = new Map();
  var didChangeHandlers = new Set();
  var activeSessions = new Set();
  var currentDocumentInfo = null;
  var pendingOutsideDocument = null;

  function addListener(map, event, handler) {
    if (typeof event !== 'string' || !event) throw wireError('invalid_params', 'event name is required');
    if (typeof handler !== 'function') throw wireError('invalid_params', 'handler must be a function');
    var set = map.get(event);
    if (!set) {
      set = new Set();
      map.set(event, set);
    }
    set.add(handler);
    return disposeOf(function () {
      var current = map.get(event);
      if (!current) return;
      current.delete(handler);
      if (current.size === 0) map.delete(event);
    });
  }

  function dispatchPluginEvent(event, payload) {
    if (window.__dropWorkspaceEvents && (event === 'texpane.remoteChanged' || event === 'texpane.stateChanged'))
      return;
    var set = pluginListeners.get(event);
    if (!set || set.size === 0) return;
    for (var handler of Array.from(set)) {
      try {
        var result = handler(payload);
        if (result && typeof result.then === 'function') {
          result.catch(function (err) {
            console.error('[orca-bridge] plugin event handler failed:', err && err.message ? err.message : err);
          });
        }
      } catch (err) {
        console.error('[orca-bridge] plugin event handler failed:', err && err.message ? err.message : err);
      }
    }
  }

  async function dispatchFrameEvent(event, payload, awaitResults) {
    var set = frameListeners.get(event);
    if (!set || set.size === 0) return;
    var pending = [];
    for (var handler of Array.from(set)) {
      var result;
      try {
        result = handler(payload);
      } catch (err) {
        console.error('[orca-bridge] frame event handler failed:', err && err.message ? err.message : err);
        if (awaitResults) throw err;
        continue;
      }
      if (result && typeof result.then === 'function') {
        if (awaitResults) pending.push(Promise.resolve(result));
        else
          result.catch(function (err) {
            console.error('[orca-bridge] frame event handler failed:', err && err.message ? err.message : err);
          });
      }
    }
    if (awaitResults && pending.length > 0) await Promise.all(pending);
  }

  // ------------------------------------------------------------------ theme

  var THEME = { colorScheme: 'light' };
  var THEME_CSS =
    ':root {' +
    '--orca-background:#ffffff;--orca-foreground:#1f2328;' +
    '--orca-card:#ffffff;--orca-card-foreground:#1f2328;' +
    '--orca-popover:#ffffff;--orca-popover-foreground:#1f2328;' +
    '--orca-primary:#2563eb;--orca-primary-foreground:#ffffff;' +
    '--orca-secondary:#f1f5f9;--orca-secondary-foreground:#1f2328;' +
    '--orca-muted:#f4f6f8;--orca-muted-foreground:#5b6573;' +
    '--orca-accent:#eef2f7;--orca-accent-foreground:#1f2328;' +
    '--orca-destructive:#dc2626;--orca-destructive-foreground:#ffffff;' +
    '--orca-border:#d8dee4;--orca-input:#c9d1d9;--orca-ring:#2563eb;--orca-radius:6px;' +
    '--orca-font-sans:system-ui,-apple-system,Segoe UI,Helvetica,Arial,sans-serif;' +
    '--orca-font-mono:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;' +
    '}';

  function applyTheme() {
    var root = document.documentElement;
    if (!root) return;
    root.classList.remove('dark');
    root.classList.add('light');
    if (!document.getElementById('__orca_theme_style')) {
      var style = document.createElement('style');
      style.id = '__orca_theme_style';
      style.textContent = THEME_CSS;
      var host = document.head || root;
      if (host) host.appendChild(style);
    }
  }

  if (document.documentElement) applyTheme();
  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', applyTheme, { once: true });
  }

  // ------------------------------------------------------------------ document session

  function defaultDecode(content) {
    if (content && typeof content === 'object' && content.kind === 'text' && typeof content.text === 'string') {
      return content.text;
    }
    if (content && typeof content === 'object' && typeof content.text === 'string') return content.text;
    return '';
  }

  function defaultEncode(value) {
    return { kind: 'text', text: typeof value === 'string' ? value : String(value) };
  }

  function defaultMerge(base, outside, mine) {
    if (mine === base) return outside;
    if (outside === base) return mine;
    return mine;
  }

  function notifyDocumentChange(doc) {
    for (var handler of Array.from(didChangeHandlers)) {
      try {
        handler(doc);
      } catch (err) {
        console.error('[orca-bridge] document change handler failed:', err && err.message ? err.message : err);
      }
    }
  }

  function createSession(options) {
    var opts = options && typeof options === 'object' ? options : {};
    var decode = typeof opts.decode === 'function' ? opts.decode : defaultDecode;
    var encode = typeof opts.encode === 'function' ? opts.encode : defaultEncode;
    var merge = typeof opts.merge === 'function' ? opts.merge : defaultMerge;

    function encodedKey(value) {
      try {
        return JSON.stringify(encode(value));
      } catch {
        return String(value);
      }
    }

    return (async function openSession() {
      var opened = await postJson('/__orca/document/open', { tabId: tabId, path: cfg.path || '' });
      var raw = opened && opened.document;
      if (!raw) throw wireError('not_found', 'document open returned no document');

      var readOnly = Boolean(raw.readOnly);
      var version = typeof raw.version === 'number' ? raw.version : 1;
      var path = typeof raw.path === 'string' ? raw.path : cfg.path || '';
      var lastHost = decode(raw.content);
      var value = lastHost;
      var dirty = false;
      var running = null;
      var disposed = false;
      var syncError = null;
      var replaceHandlers = new Set();

      function documentInfo() {
        var content;
        try {
          content = encode(value);
        } catch {
          content = defaultEncode(value);
        }
        return { id: tabId, path: path, content: content, readOnly: readOnly, version: version };
      }

      function publishDocument() {
        currentDocumentInfo = documentInfo();
        notifyDocumentChange(currentDocumentInfo);
      }

      function emitReplace(next) {
        for (var handler of Array.from(replaceHandlers)) {
          try {
            handler(next);
          } catch (err) {
            console.error('[orca-bridge] onReplace handler failed:', err && err.message ? err.message : err);
          }
        }
      }

      async function syncOnce() {
        var mine = value;
        var mineKey = encodedKey(mine);
        if (mineKey === encodedKey(lastHost)) return;
        var result = await postJson('/__orca/document/change', {
          tabId: tabId,
          base: encode(lastHost),
          value: encode(mine)
        });
        if (result.status === 'accepted') {
          var accepted = result.document;
          if (accepted) {
            lastHost = decode(accepted.content);
            if (typeof accepted.version === 'number') version = accepted.version;
            if (typeof accepted.path === 'string') path = accepted.path;
            readOnly = Boolean(accepted.readOnly);
          }
          publishDocument();
          if (encodedKey(value) !== mineKey) dirty = true;
          return;
        }
        if (result.status === 'conflict') {
          var baseT = decode(result.base);
          var outsideT = decode(result.outside);
          if (typeof result.version === 'number') version = result.version;
          var mineT = value;
          var merged;
          try {
            merged = merge(baseT, outsideT, mineT);
          } catch (err) {
            console.error('[orca-bridge] merge failed:', err && err.message ? err.message : err);
            throw err;
          }
          lastHost = outsideT;
          value = merged;
          emitReplace(merged);
          publishDocument();
          dirty = true;
          return;
        }
        throw wireError('invalid_response', 'unexpected document change response');
      }

      function kick() {
        if (disposed) return Promise.resolve();
        if (!running) {
          running = (async function () {
            try {
              while (!disposed && dirty) {
                dirty = false;
                await syncOnce();
              }
            } catch (err) {
              syncError = err;
              console.error('[orca-bridge] document sync failed:', err && err.message ? err.message : err);
            } finally {
              running = null;
              if (!disposed && dirty && !syncError) kick();
            }
          })();
        }
        return running;
      }

      async function flushPending() {
        for (var i = 0; i < 1000; i++) {
          if (syncError) {
            var err = syncError;
            syncError = null;
            throw err;
          }
          if (running) {
            await running;
            continue;
          }
          if (!dirty) break;
          await kick();
        }
        if (syncError) {
          var finalError = syncError;
          syncError = null;
          throw finalError;
        }
      }

      function applyOutside(document) {
        if (disposed || !document) return;
        var outsideT = decode(document.content);
        if (typeof document.version === 'number') version = document.version;
        if (typeof document.path === 'string') path = document.path;
        readOnly = Boolean(document.readOnly);
        if (encodedKey(value) === encodedKey(lastHost)) {
          lastHost = outsideT;
          value = outsideT;
          emitReplace(value);
          publishDocument();
          return;
        }
        var merged;
        try {
          merged = merge(lastHost, outsideT, value);
        } catch (err) {
          console.error('[orca-bridge] merge failed:', err && err.message ? err.message : err);
          return;
        }
        lastHost = outsideT;
        value = merged;
        emitReplace(value);
        publishDocument();
        dirty = true;
        void kick();
      }

      var session = {
        get value() {
          return value;
        },
        get readOnly() {
          return readOnly;
        },
        change: function (next) {
          if (disposed) return;
          value = next;
          dirty = true;
          void kick();
        },
        onReplace: function (handler) {
          if (typeof handler !== 'function')
            throw wireError('invalid_params', 'onReplace handler must be a function');
          replaceHandlers.add(handler);
          return disposeOf(function () {
            replaceHandlers.delete(handler);
          });
        },
        dispose: function () {
          if (disposed) return;
          disposed = true;
          replaceHandlers.clear();
          activeSessions.delete(session);
        },
        __applyOutside: applyOutside,
        flush: flushPending
      };

      activeSessions.add(session);
      publishDocument();
      if (
        pendingOutsideDocument &&
        typeof pendingOutsideDocument.version === 'number' &&
        pendingOutsideDocument.version > version
      ) {
        var pending = pendingOutsideDocument;
        pendingOutsideDocument = null;
        applyOutside(pending);
      }
      return session;
    })();
  }

  var documentApi = {
    session: function (options) {
      return createSession(options);
    },
    get: function () {
      return currentDocumentInfo;
    },
    onDidChange: function (handler) {
      if (typeof handler !== 'function')
        throw wireError('invalid_params', 'onDidChange handler must be a function');
      didChangeHandlers.add(handler);
      if (currentDocumentInfo) {
        try {
          handler(currentDocumentInfo);
        } catch (err) {
          console.error('[orca-bridge] document change handler failed:', err && err.message ? err.message : err);
        }
      }
      return disposeOf(function () {
        didChangeHandlers.delete(handler);
      });
    },
    applyEdit: function () {
      return Promise.reject(
        wireError(
          currentDocumentInfo && currentDocumentInfo.readOnly ? 'not_permitted' : 'invalid_params',
          'applyEdit is not implemented by the simulated editor host'
        )
      );
    }
  };

  // ------------------------------------------------------------------ host calls / misc

  var FRAME_HOST_METHODS = new Set(['workspace.readContext', 'editor.readTypography']);

  async function hostCall(method, params, options) {
    if (typeof method !== 'string' || !method) throw wireError('invalid_params', 'host method is required');
    if (method === 'editor.readTypography') {
      return {
        fontFamily: 'monospace',
        cssFontFamily: 'monospace',
        fontSize: 14,
        fontWeight: 'normal',
        lineHeight: 0,
        fontLigatures: false,
        wordWrap: 'on',
        minimap: false
      };
    }
    var callOpts = { timeoutMs: 30000 };
    if (options && options.signal) callOpts.signal = options.signal;
    var response = await postJson(
      '/__orca/host',
      { method: method, params: params === undefined ? {} : params },
      callOpts
    );
    return response.output;
  }

  // Desktop validates input before transport. JSON.stringify alone silently drops undefined fields.
  function isJsonValue(value) {
    if (value === null || typeof value === 'string' || typeof value === 'boolean') return true;
    if (typeof value === 'number') return Number.isFinite(value);
    return typeof value === 'object' && Object.values(value).every(isJsonValue);
  }

  var pluginApi = {
    request: async function (name, input, options) {
      if (typeof name !== 'string' || name.length < 1 || name.length > 128) {
        throw wireError('invalid_params', 'invalid request name');
      }
      if (input !== undefined && !isJsonValue(input)) throw wireError('invalid_params', 'input: Invalid input');
      var reqOpts = options && typeof options === 'object' ? options : {};
      var timeoutMs = reqOpts.timeoutMs === undefined ? 30000 : reqOpts.timeoutMs;
      if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 120000) {
        throw wireError('invalid_params', 'invalid timeoutMs');
      }
      var response = await postJson(
        '/__orca/rpc',
        {
          name: name,
          input: input === undefined ? null : input,
          timeoutMs: timeoutMs,
          panelId: 'editor-frame'
        },
        { timeoutMs: timeoutMs + 500, signal: reqOpts.signal }
      );
      return response.output;
    },
    on: function (event, handler) {
      return addListener(pluginListeners, event, handler);
    }
  };

  // ------------------------------------------------------------------ frame events / server stream

  function handleServerMessage(message) {
    if (!message || typeof message !== 'object') return;
    if (message.type === 'plugin-event') {
      dispatchPluginEvent(message.event, message.payload);
      return;
    }
    if (message.type === 'document') {
      if (message.tabId && message.tabId !== tabId) return;
      if (activeSessions.size === 0) {
        pendingOutsideDocument = message.document;
        return;
      }
      for (var session of Array.from(activeSessions)) {
        try {
          session.__applyOutside(message.document);
        } catch (err) {
          console.error('[orca-bridge] outside document update failed:', err && err.message ? err.message : err);
        }
      }
    }
  }

  var eventSource = null;
  function connectEventStream() {
    if (typeof EventSource === 'undefined') return;
    try {
      eventSource = new EventSource(serverUrl + '/__orca/events?tabId=' + encodeURIComponent(tabId));
      eventSource.onmessage = function (event) {
        var message;
        try {
          message = JSON.parse(event.data);
        } catch {
          return;
        }
        handleServerMessage(message);
      };
      eventSource.onerror = function () {
        /* EventSource reconnects on its own; avoid noisy console errors during shutdown. */
      };
    } catch {
      /* keep the frame usable without live events */
    }
  }

  // ------------------------------------------------------------------ host save shortcut

  var saveInFlight = null;

  async function hostSave() {
    if (saveInFlight) return saveInFlight;
    saveInFlight = (async function () {
      await dispatchFrameEvent('editor.flush', undefined, true);
      for (var session of Array.from(activeSessions)) {
        await session.flush();
      }
      var response = await postJson('/__orca/document/save', { tabId: tabId });
      if (response && response.document) {
        currentDocumentInfo = response.document;
        notifyDocumentChange(currentDocumentInfo);
      }
      return response;
    })();
    try {
      return await saveInFlight;
    } finally {
      saveInFlight = null;
    }
  }

  window.addEventListener(
    'keydown',
    function (event) {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) return;
      var key = typeof event.key === 'string' ? event.key.toLowerCase() : '';
      if (key !== 's' && event.code !== 'KeyS') return;
      event.preventDefault();
      event.stopImmediatePropagation();
      void hostSave().catch(function (err) {
        console.error('[orca-bridge] host save failed:', err && err.message ? err.message : err);
      });
    },
    true
  );

  // ------------------------------------------------------------------ global API

  var api = {
    api: { major: 1, minor: 10, patch: 0 },
    locale: cfg.locale,
    host: {
      call: hostCall,
      has: function (method) {
        return FRAME_HOST_METHODS.has(method);
      }
    },
    on: function (event, handler) {
      var disposable = addListener(frameListeners, event, handler);
      if (event === 'theme') {
        queueMicrotask(function () {
          try {
            handler(THEME);
          } catch (err) {
            console.error('[orca-bridge] theme handler failed:', err && err.message ? err.message : err);
          }
        });
      }
      return disposable;
    },
    plugin: pluginApi,
    document: documentApi
  };

  Object.defineProperty(window, 'orca', {
    value: api,
    configurable: true,
    enumerable: true,
    writable: false
  });
  try {
    globalThis.orca = api;
  } catch {
    /* window.orca is the documented entry point */
  }

  connectEventStream();

  window.addEventListener('beforeunload', function () {
    try {
      if (eventSource) eventSource.close();
    } catch {
      /* ignore */
    }
    eventSource = null;
    for (var session of Array.from(activeSessions)) {
      try {
        session.dispose();
      } catch {
        /* ignore */
      }
    }
  });
})(__ORCA_BRIDGE_CONFIG__);
