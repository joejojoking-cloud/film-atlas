(function installPreviewHtml(config) {
  const nativeWrite = Document.prototype.write;
  const nativeSetAttribute = Element.prototype.setAttribute;
  for (const entries of config.attributes) {
    const template = document.createElement('template');
    template.innerHTML = '<span ' + entries.map(([name, encoded]) => `${name}="${encoded}"`).join(' ') + '></span>';
    for (const entry of entries) entry[1] = template.content.firstChild.getAttribute(entry[0]);
  }
  globalThis.__siteArchiveWriteHtml = index => {
    const script = document.currentScript;
    loadAttributes(document);
    script?.remove();
    nativeWrite.call(document, config.html[index]);
  };
  const marker = 'data-site-archive-attributes';
  function loadAttributes(root) {
    const elements = root.querySelectorAll ? Array.from(root.querySelectorAll(`[${marker}]`)) : [];
    if (root.nodeType === 1 && root.hasAttribute(marker)) elements.unshift(root);
    for (const element of elements) {
      for (const [name, value] of config.attributes[Number(element.getAttribute(marker))]) {
        nativeSetAttribute.call(element, name, value);
      }
      element.removeAttribute(marker);
    }
  }
  const observer = new MutationObserver(records => {
    for (const record of records) for (const node of record.addedNodes) loadAttributes(node);
  });
  observer.observe(document, { childList: true, subtree: true });
  loadAttributes(document);
})(globalThis.__siteArchivePreviewConfig);(function installOfflineRuntime(config, resolveImport) {
  // Hydrated routers must start at the captured URL, not at /saved/index.html.
  // Keep native history entries for back/forward while exposing the site's
  // original state object and route to its scripts.
  const nativeLocation = location;
  const nativeHistory = history;
  const stateGetter = Object.getOwnPropertyDescriptor(History.prototype, 'state').get;
  const readHistory = () => stateGetter.call(nativeHistory);
  const historyKey = '__siteArchiveHistory';
  const savedHistory = state => state?.[historyKey]?.source === config.page.pageUrl ? state[historyKey] : null;
  const previous = savedHistory(readHistory());
  let routeUrl = new URL(previous?.url || config.page.pageUrl);
  const nativeReplaceState = nativeHistory.replaceState;
  nativeReplaceState.call(nativeHistory, { [historyKey]: { source: config.page.pageUrl, url: routeUrl.href, state: previous ? previous.state : readHistory() } }, '');
  Object.defineProperty(nativeHistory, 'state', { configurable: true, get() {
    const state = readHistory();
    const saved = savedHistory(state);
    return saved ? saved.state : state;
  } });
  for (const name of ['pushState', 'replaceState']) {
    const native = nativeHistory[name];
    nativeHistory[name] = function(state, unused, url) {
      const next = url == null ? routeUrl : new URL(String(url), routeUrl);
      if (next.origin !== new URL(config.page.pageUrl).origin) throw new DOMException('History URL must have the captured origin', 'SecurityError');
      native.call(this, { [historyKey]: { source: config.page.pageUrl, url: next.href, state } }, unused);
      routeUrl = next;
    };
  }
  addEventListener('popstate', event => {
    const saved = savedHistory(readHistory());
    if (saved) {
      routeUrl = new URL(saved.url);
      Object.defineProperty(event, 'state', { value: saved.state });
    } else routeUrl.hash = nativeLocation.hash;
  }, true);
  addEventListener('hashchange', () => { routeUrl.hash = nativeLocation.hash; }, true);
  const urlProperties = new Set(['href', 'origin', 'protocol', 'host', 'hostname', 'port', 'pathname', 'search', 'hash']);
  const locationView = new Proxy(Object.create(Location.prototype), {
    ownKeys() { return Reflect.ownKeys(nativeLocation); },
    has(target, key) { return key in nativeLocation; },
    getOwnPropertyDescriptor(target, key) {
      const descriptor = Object.getOwnPropertyDescriptor(nativeLocation, key);
      return descriptor && { configurable: true, enumerable: descriptor.enumerable, writable: true, value: locationView[key] };
    },
    get(target, key) {
      if (urlProperties.has(key)) return routeUrl[key];
      if (key === 'toString' || key === Symbol.toPrimitive) return () => routeUrl.href;
      const value = nativeLocation[key];
      return typeof value === 'function' ? value.bind(nativeLocation) : value;
    },
    set(target, key, value) {
      nativeLocation[key] = value;
      if (key === 'hash') routeUrl.hash = value;
      return true;
    }
  });
  const views = new Map([window, document].map(target => [target, new Proxy(target, {
    get(target, key) { return key === 'location' ? locationView : Reflect.get(target, key, target); }
  })]));
  globalThis.__siteArchiveBrowser = value => value === nativeLocation ? locationView : views.get(value) || value;
  const NativeBlob = globalThis.Blob;
  const assets = config.assets;
  const assetBlobs = new Map();
  // Phaser 等加载器拒绝 data: 文件地址。资源首次使用时才解码，避免大地图包启动时
  // 同时展开全部可选场景；重复加载复用同一个 Blob URL。
  for (const [url, data] of Object.entries(assets)) {
    const comma = data.indexOf(',');
    if (!data.startsWith('data:') || !data.slice(0, comma).endsWith(';base64')) continue;
    let value = data;
    let pending = true;
    Object.defineProperty(assets, url, { configurable: true, enumerable: true,
      get() {
        if (pending) {
          const type = value.slice(5, comma - ';base64'.length);
          const binary = atob(value.slice(comma + 1));
          const bytes = new Uint8Array(binary.length);
          for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index);
          const blob = new NativeBlob([bytes], { type });
          assetBlobs.set(url, blob);
          value = URL.createObjectURL(blob);
          pending = false;
        }
        return value;
      },
      set(next) { value = next; pending = false; }
    });
  }
  // 地址别名共享规范地址的惰性解码结果，两个 URL 都能读到同一份资源。
  for (const [url, target] of Object.entries(config.assetAliases || {})) {
    Object.defineProperty(assets, url, { configurable: true, enumerable: true,
      get() { return assets[target]; }
    });
  }
  const modules = {};
  const imports = {};
  const issues = [];
  globalThis.__siteArchiveAssets = assets;
  globalThis.__siteArchiveOfflineIssues = issues;

  function originalUrl(value, base = config.page.assetBaseUrl || config.page.pageUrl) {
    let url = new URL(value, base);
    const preview = new URL(location.href);
    if (url.protocol === 'file:' || (url.origin === preview.origin && /^https?:$/.test(preview.protocol) && url.origin !== new URL(base).origin)) {
      const folder = new URL('.', preview).pathname;
      url = url.pathname.startsWith(folder)
        ? new URL(url.pathname.slice(folder.length) + url.search, base)
        : new URL(url.pathname + url.search, new URL(base).origin);
    }
    return url.href;
  }

  function missing(url, kind) {
    const message = `${kind} is not saved in this package: ${url}`;
    if (!issues.includes(message)) {
      issues.push(message);
      console.error('[Save for AI]', message);
    }
    return new TypeError(message);
  }

  const idByUrl = Object.create(null);
  for (const [id, source, url, mime] of config.modules) {
    const blob = URL.createObjectURL(new NativeBlob([source], { type: mime || 'text/javascript' }));
    imports[id] = blob;
    // Hydration may create new inline modules from manifest strings at runtime.
    // Their absolute imports are resolved by the browser, outside our JS rewrite.
    if (/^https?:/.test(url) && !url.endsWith('/') && Object.prototype.hasOwnProperty.call(assets, url)) {
      imports[url] = blob;
      const source = new URL(url);
      if (source.origin === new URL(config.page.pageUrl).origin) {
        try { imports[new URL(source.pathname + source.search + source.hash, location.href).href] = blob; }
        catch (error) { /* about:srcdoc has no URL path; rewritten imports still use module IDs. */ }
      }
    }
    modules[url] = blob;
    modules[id] = blob;
    idByUrl[url] = id;
    idByUrl[id] = id;
  }
  const importerBase = config.page.assetBaseUrl || config.page.pageUrl;
  for (const map of config.page.importMaps || []) {
    for (const [specifier, target] of Object.entries(map.imports || {})) {
      if (specifier.endsWith('/')) {
        const prefix = /^(?:data:|blob:|site-archive\/)/i.test(target) ? target
          : (() => { try { return new URL(target, importerBase).href; } catch { return target; } })();
        for (const [url, blob] of Object.entries(modules)) {
          if (!url.startsWith(prefix) || url.length <= prefix.length) continue;
          const key = specifier + url.slice(prefix.length);
          if (!imports[key]) imports[key] = blob;
        }
        continue;
      }
      const blob = modules[target] || imports[target];
      if (blob) imports[specifier] = blob;
    }
  }
  globalThis.__siteArchiveModuleUrl = (name, importer) => {
    const raw = String(name);
    if (modules[raw]) return modules[raw];
    if (imports[raw]) return imports[raw];
    const url = resolveImport(raw, importer, config.page);
    if (modules[url]) return modules[url];
    if (imports[url]) return imports[url];
    if (/^(?:blob:)/i.test(url) && !modules[url]) throw missing(url, 'Module');
    if (/^(?:data:)/i.test(url)) return url;
    throw missing(url, 'Module');
  };
  const meta = new Map();
  globalThis.__siteArchiveMeta = url => {
    if (!meta.has(url)) meta.set(url, { url, resolve: name => resolveImport(String(name), url, config.page) });
    return meta.get(url);
  };
  const map = document.createElement('script');
  map.type = 'importmap';
  map.textContent = JSON.stringify({ imports });
  document.currentScript.after(map);

  function mappedSpecifier(spec, importer) {
    if (imports[spec]) return spec;
    try {
      const url = resolveImport(String(spec), importer, config.page);
      return idByUrl[url] || spec;
    } catch (error) {
      return spec;
    }
  }
  function rewriteTransientModule(source, importer) {
    return String(source).replace(/(?:\bimport\s*\(\s*|\bfrom\s+|\bimport\s+)(['"])([^'"]+)\1/g, (all, quote, spec) => {
      const mapped = mappedSpecifier(spec, importer);
      return mapped === spec ? all : all.slice(0, all.length - spec.length - 1) + mapped + quote;
    });
  }
  function SiteArchiveBlob(parts, options) {
    const type = (options && options.type) || '';
    if (/javascript|ecmascript/i.test(type) && parts && typeof parts[Symbol.iterator] === 'function') {
      const text = [...parts].map(part => typeof part === 'string' ? part : '').join('');
      if (/\b(?:import|export)\b/.test(text)) {
        return new NativeBlob([rewriteTransientModule(text, importerBase)], options);
      }
    }
    return new NativeBlob(parts, options);
  }
  SiteArchiveBlob.prototype = NativeBlob.prototype;
  Object.setPrototypeOf(SiteArchiveBlob, NativeBlob);
  globalThis.Blob = SiteArchiveBlob;

  function resolveMapped(raw, includeModules = false) {
    if (raw == null || raw === '') return null;
    if (/^(?:data:|blob:|#)/i.test(String(raw))) return String(raw);
    const url = originalUrl(String(raw));
    return ((includeModules && modules[url]) || assets[url] || null);
  }
  function lookup(raw, kind, includeModules = false) {
    const mapped = resolveMapped(raw, includeModules);
    if (mapped) return mapped;
    let url = String(raw);
    try { url = originalUrl(url); } catch (error) {}
    throw missing(url, kind);
  }

  const nativeFetch = globalThis.fetch;
  globalThis.fetch = async function(input, init) {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const method = (init?.method || input?.method || 'GET').toUpperCase();
    if (!['GET', 'HEAD'].includes(method)) throw missing(raw, `${method} request requires a backend`);
    if (method === 'HEAD' && !resolveMapped(raw)) return new Response(null, { status: 404, statusText: 'Not Found' });
    const mapped = lookup(raw, 'Request');
    const response = await nativeFetch.call(this, input instanceof Request ? new Request(mapped, input) : mapped, init);
    if (mapped !== raw) Object.defineProperty(response, 'url', { value: originalUrl(raw) });
    return response;
  };

  // Classic Workers have their own globals: page-level fetch/XHR patches do not
  // reach font layout (Troika), model decoders or other Blob worker code.
  function installWorkerResources(assets, base, pageBase, previewUrl) {
    self.__siteArchiveBrowser = value => value;
    const nativeImportScripts = self.importScripts;
    function original(raw) {
      let url = new URL(String(raw), base);
      const preview = new URL(previewUrl);
      if (url.protocol === 'file:' || (url.origin === preview.origin && /^https?:$/.test(preview.protocol) && url.origin !== new URL(pageBase).origin)) {
        const folder = new URL('.', preview).pathname;
        url = url.pathname.startsWith(folder)
          ? new URL(url.pathname.slice(folder.length) + url.search, pageBase)
          : new URL(url.pathname + url.search, new URL(pageBase).origin);
      }
      return url.href;
    }
    function lookup(raw) {
      if (/^(?:data:|blob:)/i.test(String(raw))) return String(raw);
      const url = original(raw);
      if (Object.prototype.hasOwnProperty.call(assets, url)) return assets[url];
      throw new TypeError(`Worker resource is not saved in this package: ${url}`);
    }
    function readOnly(method) {
      if (!['GET', 'HEAD'].includes(String(method).toUpperCase())) throw new TypeError(`Worker ${method} request requires a backend`);
    }
    const nativeFetch = self.fetch;
    self.fetch = async function(input, init) {
      const raw = input instanceof Request ? input.url : String(input);
      readOnly(init?.method || input?.method || 'GET');
      const mapped = lookup(raw);
      const response = await nativeFetch.call(this, input instanceof Request ? new Request(mapped, input) : mapped, init);
      if (mapped !== raw) Object.defineProperty(response, 'url', { value: original(raw) });
      return response;
    };
    const nativeOpen = XMLHttpRequest.prototype.open;
    XMLHttpRequest.prototype.open = function(method, url, ...args) {
      readOnly(method);
      return nativeOpen.call(this, method, lookup(url), ...args);
    };
    self.importScripts = (...urls) => nativeImportScripts(...urls.map(lookup));
  }
  const NativeWorker = globalThis.Worker;
  if (NativeWorker) {
    const nativeCreateObjectURL = URL.createObjectURL;
    const nativeRevokeObjectURL = URL.revokeObjectURL;
    const blobs = new Map();
    URL.createObjectURL = function(blob) {
      const url = nativeCreateObjectURL.call(this, blob);
      blobs.set(url, blob);
      return url;
    };
    URL.revokeObjectURL = function(url) {
      blobs.delete(String(url));
      return nativeRevokeObjectURL.call(this, url);
    };
    let workerAssets;
    function Worker(url, options) {
      if (!new.target) throw new TypeError("Worker constructor requires 'new'");
      // Module workers need a separate module graph; retain their existing behavior.
      if (options?.type === 'module') return Reflect.construct(NativeWorker, [url, options], new.target);
      const raw = String(url);
      const entry = lookup(raw, 'Worker');
      // Blob objects share their bytes through structured cloning. A file://
      // Worker must create its own URLs: page-owned blob:null URLs are unreadable.
      workerAssets ||= Object.fromEntries(Object.keys(assets).map(url => {
        const mapped = assets[url];
        return [url, assetBlobs.get(config.assetAliases?.[url] || url) || blobs.get(mapped) || mapped];
      }));
      const pageBase = config.page.assetBaseUrl || config.page.pageUrl;
      const base = /^(?:data:|blob:)/i.test(raw) ? pageBase : originalUrl(raw);
      const source = blobs.get(entry) || assetBlobs.get(base) || entry;
      const bootstrap = nativeCreateObjectURL.call(URL, new NativeBlob([
        `self.addEventListener('message', function initialize(event) {
          event.stopImmediatePropagation();
          const { assets, source, base, pageBase, previewUrl } = event.data;
          for (const url of Object.keys(assets)) if (assets[url] instanceof Blob) assets[url] = URL.createObjectURL(assets[url]);
          (${installWorkerResources.toString()})(assets, base, pageBase, previewUrl);
          importScripts(source instanceof Blob ? URL.createObjectURL(source) : source);
        }, { once: true });`
      ], { type: 'text/javascript' }));
      const release = () => nativeRevokeObjectURL.call(URL, bootstrap);
      try {
        const worker = Reflect.construct(NativeWorker, [bootstrap, options], new.target);
        worker.postMessage({ assets: workerAssets, source, base, pageBase, previewUrl: location.href });
        const terminate = worker.terminate;
        worker.terminate = function() { release(); return terminate.call(this); };
        worker.addEventListener('error', release, { once: true });
        return worker;
      } catch (error) { release(); throw error; }
    }
    Worker.prototype = NativeWorker.prototype;
    Object.setPrototypeOf(Worker, NativeWorker);
    globalThis.Worker = Worker;
  }

  // 动态 srcdoc 和新生成的 HTML Blob 使用采集时对应的子文档。
  function documentKey(value) {
    let hash = 2166136261;
    for (let i = 0; i < value.length; i++) hash = Math.imul(hash ^ value.charCodeAt(i), 16777619);
    return `${value.length}:${hash >>> 0}`;
  }
  const documents = new Map((config.documents || []).map(item => [item.key, item]));
  const documentsByUrl = new Map((config.documents || []).map(item => [item.url, item]));
  const staticFrames = new Map((config.documents || []).filter(item => item.id !== undefined).map(item => [item.id, item]));
  const previewBase = globalThis.__siteArchivePreviewBase || (location.protocol === 'file:'
    ? new URL('.', new URL(config.page.previewRoot || './index.html', location.href)).href : null);
  for (const item of config.documents || []) {
    if (item.url && !item.url.startsWith('about:')) assets[item.url] = item.content;
  }
  function documentHtml(item) {
    const html = new TextDecoder().decode(Uint8Array.from(atob(item.content.slice(item.content.indexOf(',') + 1)), char => char.charCodeAt(0)));
    if (!item.localPreview) return html;
    // srcdoc 继承本地父文档的来源；传递 ZIP 根目录，让任意层级的大预览都能读取分块脚本。
    return html.replace(/<head\b[^>]*>/i, head => head + '<script>globalThis.__siteArchivePreviewBase='
      + JSON.stringify(previewBase).replaceAll('<', '\\u003c') + ';<' + '/script>');
  }
  const frameSrc = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'src');
  const frameSrcdoc = Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype, 'srcdoc');
  const frameLoads = new WeakMap();
  function setFrame(element, attribute, value) {
    value = String(value);
    const load = {};
    frameLoads.set(element, load);
    if (attribute === 'srcdoc') {
      const captured = documents.get(documentKey(value));
      if (!captured) missing('srcdoc', 'Sub-document');
      frameSrcdoc.set.call(element, captured ? documentHtml(captured) : '');
    } else if (value.startsWith('blob:') && !assets[value]) {
      nativeFetch(value).then(response => response.text()).then(html => {
        if (frameLoads.get(element) !== load) return;
        const captured = documents.get(documentKey(html));
        if (!captured) throw missing(value, 'Blob sub-document');
        frameSrcdoc.set.call(element, documentHtml(captured));
      }).catch(error => console.error('[Save for AI]', error));
    } else {
      try {
        const captured = value !== 'about:blank' && documentsByUrl.get(originalUrl(value));
        if (captured?.localPreview) frameSrcdoc.set.call(element, documentHtml(captured));
        else frameSrc.set.call(element, value === 'about:blank' ? value : lookup(value, 'iframe.src'));
      }
      catch (error) { frameSrc.set.call(element, 'about:blank'); }
    }
  }
  Object.defineProperty(HTMLIFrameElement.prototype, 'src', { ...frameSrc, set(value) { setFrame(this, 'src', value); } });
  Object.defineProperty(HTMLIFrameElement.prototype, 'srcdoc', { ...frameSrcdoc, set(value) { setFrame(this, 'srcdoc', value); } });

  // 每层只内嵌子文档一次。等解析器完成 iframe 初始导航后再挂载，避免 about:blank 覆盖。
  function loadStaticFrames(node) {
    const frames = node.nodeType === 1 && node.matches('iframe[data-site-archive-frame]') ? [node] : [];
    if (node.querySelectorAll) frames.push(...node.querySelectorAll('iframe[data-site-archive-frame]'));
    for (const frame of frames) {
      const captured = staticFrames.get(frame.getAttribute('data-site-archive-frame'));
      frame.removeAttribute('data-site-archive-frame');
      if (captured && !frameLoads.has(frame)) {
        const load = {};
        frameLoads.set(frame, load);
        setTimeout(() => {
          if (frame.isConnected && frameLoads.get(frame) === load) {
            if (captured.localPreview) frameSrcdoc.set.call(frame, documentHtml(captured));
            else frameSrc.set.call(frame, captured.content);
          }
        }, 0);
      }
    }
  }
  const frameObserver = new MutationObserver(records => {
    for (const record of records) for (const node of record.addedNodes) loadStaticFrames(node);
  });
  frameObserver.observe(document, { childList: true, subtree: true });
  loadStaticFrames(document);

  const nativeOpen = XMLHttpRequest.prototype.open;
  const nativeSend = XMLHttpRequest.prototype.send;
  XMLHttpRequest.prototype.open = function(method, url, ...args) {
    const verb = String(method).toUpperCase();
    if (!['GET', 'HEAD'].includes(verb)) throw missing(url, `${method} request requires a backend`);
    this.__siteArchiveMissingHead = false;
    if (verb === 'HEAD') {
      const mapped = resolveMapped(url);
      if (mapped) return nativeOpen.call(this, method, mapped, ...args);
      this.__siteArchiveMissingHead = true;
      this.__siteArchiveHeadAsync = args.length ? args[0] !== false : true;
      return;
    }
    return nativeOpen.call(this, method, lookup(url, 'XHR'), ...args);
  };
  XMLHttpRequest.prototype.send = function(body) {
    if (this.__siteArchiveMissingHead) {
      const xhr = this;
      const finish = () => {
        Object.defineProperty(xhr, 'readyState', { configurable: true, get: () => 4 });
        Object.defineProperty(xhr, 'status', { configurable: true, get: () => 404 });
        Object.defineProperty(xhr, 'statusText', { configurable: true, get: () => 'Not Found' });
        Object.defineProperty(xhr, 'response', { configurable: true, get: () => '' });
        Object.defineProperty(xhr, 'responseText', { configurable: true, get: () => '' });
        xhr.onreadystatechange?.call(xhr);
        xhr.onload?.call(xhr);
        xhr.onloadend?.call(xhr);
      };
      if (this.__siteArchiveHeadAsync === false) finish();
      else queueMicrotask(finish);
      return;
    }
    return nativeSend.call(this, body);
  };

  // 处理脚本创建资源元素后设置 src/href 的常见加载方式。
  const resourceAttributes = new Map([
    [HTMLImageElement, ['src', 'srcset']], [HTMLScriptElement, ['src']], [HTMLLinkElement, ['href']],
    [HTMLMediaElement, ['src']], [HTMLSourceElement, ['src', 'srcset']], [HTMLVideoElement, ['poster']]
  ]);
  const scriptSources = new WeakMap();
  const nativeGetAttribute = Element.prototype.getAttribute;
  const nativeSetAttribute = Element.prototype.setAttribute;
  const nativeRemoveAttribute = Element.prototype.removeAttribute;
  // 属性保留原始文本，.src 保留解析后的地址；实际加载仍使用内嵌资源。
  Element.prototype.getAttribute = function(name) {
    const value = nativeGetAttribute.call(this, name);
    if (value !== null && this instanceof HTMLScriptElement && String(name).toLowerCase() === 'src') {
      return scriptSources.get(this)?.attribute ?? nativeGetAttribute.call(this, 'data-site-archive-original-src-attribute') ?? value;
    }
    return value;
  };
  Element.prototype.removeAttribute = function(name) {
    if (this instanceof HTMLScriptElement && String(name).toLowerCase() === 'src') {
      scriptSources.delete(this);
      nativeRemoveAttribute.call(this, 'data-site-archive-original-src');
      nativeRemoveAttribute.call(this, 'data-site-archive-original-src-attribute');
    }
    return nativeRemoveAttribute.call(this, name);
  };
  function mappedSrcset(value) {
    const input = String(value);
    const candidates = [];
    let index = 0;
    while (index < input.length) {
      while (/[\s,]/.test(input[index] || '') && index < input.length) index++;
      const start = index;
      while (index < input.length && !/\s/.test(input[index])) index++;
      let url = input.slice(start, index), descriptor = '';
      if (url.endsWith(',')) url = url.replace(/,+$/, '');
      else {
        const start = index;
        let parentheses = 0;
        while (index < input.length) {
          const char = input[index];
          if (char === ',' && !parentheses) break;
          if (char === '(') parentheses++;
          if (char === ')') parentheses--;
          index++;
        }
        descriptor = input.slice(start, index).trim();
        index++;
      }
      if (!url) continue;
      let mapped;
      try { mapped = resolveMapped(url); } catch (error) {}
      // Only expose saved candidates; the browser can choose another resolution
      // instead of requesting an uncaptured responsive variant.
      if (mapped) candidates.push(mapped + (descriptor ? ' ' + descriptor : ''));
    }
    if (!candidates.length && input.trim()) missing(input, 'srcset');
    return candidates.join(', ');
  }
  function resourceUrl(element, attribute, value) {
    if (attribute === 'srcset') return mappedSrcset(value);
    if (element instanceof HTMLScriptElement && attribute === 'src') {
      const source = { attribute: String(value), url: String(value) };
      try { source.url = source.attribute ? originalUrl(source.attribute) : ''; }
      catch (error) {}
      scriptSources.set(element, source);
      // HTML 字符串和 cloneNode 不保留 WeakMap，随元素保存两种地址。
      nativeSetAttribute.call(element, 'data-site-archive-original-src', source.url);
      nativeSetAttribute.call(element, 'data-site-archive-original-src-attribute', source.attribute);
    }
    if (element instanceof HTMLLinkElement && !['stylesheet', 'preload', 'modulepreload', 'icon'].some(rel => element.relList.contains(rel))) {
      try { return assets[originalUrl(value)] || modules[originalUrl(value)] || value; } catch (error) { return value; }
    }
    try {
      return lookup(value, `${element.tagName.toLowerCase()}.${attribute}`, element instanceof HTMLScriptElement || element instanceof HTMLLinkElement);
    } catch (error) {
      return 'data:,';
    }
  }
  for (const [type, attributes] of resourceAttributes) {
    for (const attribute of attributes) {
      const descriptor = Object.getOwnPropertyDescriptor(type.prototype, attribute);
      if (!descriptor?.set) continue;
      Object.defineProperty(type.prototype, attribute, {
        ...descriptor,
        ...(type === HTMLScriptElement && attribute === 'src' ? {
          get() {
            if (nativeGetAttribute.call(this, 'src') === null) return descriptor.get.call(this);
            return scriptSources.get(this)?.url ?? nativeGetAttribute.call(this, 'data-site-archive-original-src') ?? descriptor.get.call(this);
          }
        } : {}),
        set(value) { descriptor.set.call(this, resourceUrl(this, attribute, value)); }
      });
    }
  }
  Element.prototype.setAttribute = function(name, value) {
    if (this instanceof HTMLIFrameElement && ['src', 'srcdoc'].includes(String(name).toLowerCase())) {
      setFrame(this, String(name).toLowerCase(), value);
      return;
    }
    const attribute = String(name).toLowerCase();
    for (const [type, attributes] of resourceAttributes) {
      if (this instanceof type && attributes.includes(attribute)) {
        value = resourceUrl(this, attribute, value);
        break;
      }
    }
    return nativeSetAttribute.call(this, name, value);
  };
  // HTML 字符串的解析不经过 src setter；在惰性模板中映射后再插入，
  // 避免等 MutationObserver 回调时浏览器已经向原站发起图片请求。
  const nativeInnerHtml = Object.getOwnPropertyDescriptor(Element.prototype, 'innerHTML');
  function resourceHtml(value) {
    if (!/<(?:img|script|link|audio|video|source)\b(?:[^'">]|"[^"]*"|'[^']*')*\b(?:src|srcset|href|poster)\s*=/i.test(String(value))) return value;
    const template = document.createElement('template');
    nativeInnerHtml.set.call(template, value);
    for (const element of template.content.querySelectorAll('img[src],img[srcset],script[src],link[href],audio[src],video[src],source[src],source[srcset],video[poster]')) {
      for (const [type, attributes] of resourceAttributes) {
        if (!(element instanceof type)) continue;
        for (const attribute of attributes) {
          if (!element.hasAttribute(attribute)) continue;
          const original = element.getAttribute(attribute);
          const mapped = resourceUrl(element, attribute, original);
          nativeSetAttribute.call(element, attribute, mapped);
        }
      }
    }
    return nativeInnerHtml.get.call(template);
  }
  Object.defineProperty(Element.prototype, 'innerHTML', { ...nativeInnerHtml,
    set(value) { nativeInnerHtml.set.call(this, /^(?:SCRIPT|STYLE)$/.test(this.tagName) ? value : resourceHtml(value)); }
  });
  const nativeInsertAdjacentHtml = Element.prototype.insertAdjacentHTML;
  Element.prototype.insertAdjacentHTML = function(position, value) {
    return nativeInsertAdjacentHtml.call(this, position, resourceHtml(value));
  };
  // write 的脚本由解析器同步执行；只映射完整的资源开始标签，保留文档流与脚本文本。
  function writtenResourceHtml(value) {
    return value.replace(/<!--[\s\S]*?-->|(<(script|style|textarea|title)\b(?:[^'">]|"[^"]*"|'[^']*')*>)[\s\S]*?<\/\2\s*>|(<(?:[^'">]|"[^"]*"|'[^']*')+>)/gi, (tag, rawOpening, rawType, otherOpening) => {
      const opening = rawOpening || otherOpening;
      if (!opening || !/^<(?:img|script|link|audio|video|source)\b/i.test(opening)) return tag;
      const mapped = resourceHtml(opening).replace(/<\/(?:script|audio|video)>$/i, '');
      return mapped + tag.slice(opening.length);
    });
  }
  for (const method of ['write', 'writeln']) {
    const nativeWrite = Document.prototype[method];
    Document.prototype[method] = function(...values) {
      return nativeWrite.call(this, writtenResourceHtml(values.map(value => String(value)).join('')));
    };
  }
  // 静态资源只在清单保存一次；解析后用同一个缓存 Blob URL 填回属性，避免大资源重复展开 HTML。
  const staticResourceAttributes = ['src', 'href', 'srcset', 'poster'];
  const staticResourceSelector = staticResourceAttributes.map(attribute => `[data-site-archive-resource-${attribute}]`).join(',');
  function loadStaticResources(root) {
    const elements = root.querySelectorAll ? Array.from(root.querySelectorAll(staticResourceSelector)) : [];
    if (root.nodeType === 1 && root.matches(staticResourceSelector)) elements.unshift(root);
    for (const element of elements) {
      for (const attribute of staticResourceAttributes) {
        const marker = `data-site-archive-resource-${attribute}`;
        if (!element.hasAttribute(marker)) continue;
        const value = element.getAttribute(marker);
        element.removeAttribute(marker);
        nativeSetAttribute.call(element, attribute, resourceUrl(element, attribute, value));
      }
    }
  }
  const resourceObserver = new MutationObserver(records => {
    for (const record of records) for (const node of record.addedNodes) loadStaticResources(node);
  });
  resourceObserver.observe(document, { childList: true, subtree: true });
  loadStaticResources(document);
  // new Audio(url) 在浏览器内部设置 src，不经过 JS 的原型 setter。
  const NativeAudio = globalThis.Audio;
  function Audio(src) {
    const element = Reflect.construct(NativeAudio, [], new.target || NativeAudio);
    if (arguments.length) element.src = src;
    return element;
  }
  Audio.prototype = NativeAudio.prototype;
  Object.setPrototypeOf(Audio, NativeAudio);
  globalThis.Audio = Audio;
})(globalThis.__siteArchivePreviewConfig,function resolveImport(name, importer, page) {
    const base = page.assetBaseUrl || page.pageUrl;
    const isUrl = /^(?:[./]|[a-z][a-z\d+.-]*:)/i.test(name);
    let normalized;
    if (isUrl) {
      try { normalized = new URL(name, importer).href; }
      catch (error) { throw new Error(`Cannot resolve relative import ${name} from a transient module without a parse base`); }
    } else normalized = name;
    function match(entries) {
      for (const [key, value] of Object.entries(entries || {}).sort((a, b) => b[0].length - a[0].length)) {
        const normalizedKey = /^(?:[./]|[a-z][a-z\d+.-]*:)/i.test(key) ? new URL(key, base).href : key;
        if (normalized === normalizedKey || (normalizedKey.endsWith('/') && normalized.startsWith(normalizedKey))) {
          if (typeof value !== 'string') throw new Error(`Import map entry blocks loading ${name}`);
          const combined = value + normalized.slice(normalizedKey.length);
          if (/^(?:data:|blob:)/i.test(combined) || combined.startsWith('site-archive/')) return combined;
          return new URL(combined, base).href;
        }
      }
    }
    for (const map of page.importMaps || []) {
      const scopes = Object.entries(map.scopes || {}).map(([key, value]) => [new URL(key, base).href, value])
        .sort((a, b) => b[0].length - a[0].length);
      for (const [scope, entries] of scopes) {
        if (importer.startsWith(scope)) {
          const resolved = match(entries);
          if (resolved) return resolved;
        }
      }
      const resolved = match(map.imports);
      if (resolved) return resolved;
    }
    if (!isUrl) throw new Error(`Cannot resolve bare module name ${name}`);
    return normalized;
  });(function installRemixOffline(enabled, childEnabled, reportIssue) {
  if (!enabled && !childEnabled) return;
  const states = new WeakMap();
  const replayButtons = new WeakMap();
  const player = { id: 'site-archive-local', name: 'Offline player', username: 'Offline player', purchasedItems: [] };
  window.addEventListener('message', event => {
    const source = event.source;
    const own = source === window;
    if ((own && !enabled) || (!own && (!childEnabled || ![...document.querySelectorAll('iframe')].some(frame => frame.contentWindow === source)))) return;
    if (event.data?.type !== 'game_event') return;
    const type = event.data.event?.type;
    const data = event.data.event?.data;
    const reply = (type, data) => source.postMessage({ type: 'game_event', event: { type, data } }, '*');
    if (type === 'ready') reply('game_info', { player, players: [player], shopItems: [],
      viewContext: 'full_screen', contentSafeAreaInset: { top: 0, right: 0, bottom: 0, left: 0 },
      initialGameState: states.has(source) ? { id: 'offline', gameState: states.get(source) } : null });
    else if (type === 'save_game_state') {
      const state = data?.gameState ?? data;
      states.set(source, state);
      reply('game_state_updated', { id: 'offline', gameState: state });
    } else if (type === 'purchase') {
      reportIssue('Remix purchase', 'Purchases require the online platform');
      reply('purchase_complete', { success: false, error: 'Unavailable offline' });
    } else if (/^multiplayer_|^refute_/.test(type || '')) {
      reportIssue(`Remix ${type}`, 'Multiplayer requires the online platform');
      if (type === 'multiplayer_create_room' || type === 'multiplayer_join_room') {
        reply('multiplayer_error', { code: 'join_failed', message: 'Realtime rooms are unavailable offline' });
      }
    } else if (type === 'game_over') {
      reportIssue('Remix game_over', 'Offline scores are not submitted to the online leaderboard');
      replayButtons.get(source)?.remove();
      const button = document.createElement('button');
      button.textContent = 'Play again · Offline';
      button.style.cssText = 'position:fixed;bottom:24px;left:50%;transform:translateX(-50%);z-index:2147483647;padding:12px 24px;border:1px solid #fff;border-radius:8px;background:#2563eb;color:#fff;cursor:pointer;font:600 16px sans-serif';
      button.addEventListener('click', () => { button.remove(); reply('play_again', undefined); });
      replayButtons.set(source, button);
      document.body.append(button);
    }
  });
})(false,false,(url,kind)=>{const message=kind+': '+url;if(!globalThis.__siteArchiveOfflineIssues.includes(message)){globalThis.__siteArchiveOfflineIssues.push(message);console.error('[Save for AI]',message)}});(function installAstrocadeOffline(bootstrap, childEnabled, reportIssue) {
  if (!bootstrap && !childEnabled) return;
  // data: 子文档不提供 secure-context randomUUID，SDK 用它关联本地请求。
  if (bootstrap && !crypto.randomUUID) crypto.randomUUID = () => {
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    bytes[6] = (bytes[6] & 15) | 64;
    bytes[8] = (bytes[8] & 63) | 128;
    const hex = [...bytes].map(value => value.toString(16).padStart(2, '0')).join('');
    return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
  };
  const states = new Map();
  window.addEventListener('message', event => {
    const source = event.source;
    // 外层源码也可能响应 IFRAME_READY；当前作品只使用自己保存的启动配置。
    if (bootstrap && source === window.parent && source !== window && event.data?.type === 'RUN_WITH_CONFIG') {
      event.stopImmediatePropagation();
      return;
    }
    if (source === window ? !bootstrap : !childEnabled || ![...document.querySelectorAll('iframe')].some(frame => frame.contentWindow === source)) return;
    const message = event.data;
    if (!message || !message.messageId) return;
    const { type, payload = {}, messageId } = message;
    const reply = (type, response) => source.postMessage({ type, messageId, response }, '*');
    const gameId = payload.gameId;
    if (['USER_GAME_STATE_GET', 'USER_GAME_STATE_SET', 'USER_GAME_STATE_DELETE'].includes(type)) {
      if (!gameId) { reply('USER_GAME_STATE_RESPONSE', { error: 'Missing game ID' }); return; }
      if (type === 'USER_GAME_STATE_SET') states.set(gameId, payload.state);
      if (type === 'USER_GAME_STATE_DELETE') states.delete(gameId);
      reply('USER_GAME_STATE_RESPONSE', { data: { state: states.get(gameId) ?? null } });
    } else if (['LEADERBOARD_GET_ENTRIES', 'LEADERBOARD_ADD_SCORE', 'LLM_REQUEST'].includes(type)) {
      reportIssue(type, 'This feature requires the online platform');
      reply(type === 'LLM_REQUEST' ? 'LLM_RESPONSE' : 'LEADERBOARD_RESPONSE', { error: 'Unavailable offline' });
    }
  });
  if (!bootstrap) return;
  const start = () => {
    if (!window.lib) { reportIssue('Astrocade', 'The work runtime library is not loaded'); return; }
    // 一些作品自行启动，没有 run()；此空函数仅让运行库接收配置与游戏元数据。
    if (bootstrap.startMode === 'self' && typeof window.run !== 'function') window.run = () => {};
    if (typeof window.run !== 'function') { reportIssue('Astrocade', "The work's run() is not loaded"); return; }
    window.postMessage({ type: 'RUN_WITH_CONFIG', gameConfig: bootstrap.gameConfig,
      gameMetadata: bootstrap.gameMetadata, mode: 'play', hideClickToPlayOverlay: true,
      messageId: 'site-archive-start', runId: 'site-archive-local' }, '*');
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', start, { once: true });
  else start();
})(globalThis.__siteArchivePreviewConfig.astrocade,false,(url,kind)=>{const message=kind+': '+url;if(!globalThis.__siteArchiveOfflineIssues.includes(message)){globalThis.__siteArchiveOfflineIssues.push(message);console.error('[Save for AI]',message)}});(function installPokiOffline(enabled, reportIssue) {
  if (!enabled) return;
  const sdk = {
    init() { return Promise.resolve(); },
    gameLoadingStart() {},
    gameLoadingFinished() {},
    gameplayStart() {},
    gameplayStop() {},
    commercialBreak(pause) {
      try { pause?.(); } catch (error) {}
      return Promise.resolve();
    },
    rewardedBreak(pause) {
      try { pause?.(); } catch (error) {}
      reportIssue('Poki rewardedBreak', 'Rewarded ads are unavailable offline; no reward is granted');
      return Promise.resolve(false);
    },
    happyTime() {},
    shareableURL() { return Promise.resolve(location.href); },
    getURLParam(name) {
      try { return new URLSearchParams(location.search).get(name) || ''; }
      catch (error) { return ''; }
    },
    logError() {},
    movePill() {}
  };
  try {
    Object.defineProperty(window, 'PokiSDK', { configurable: false, enumerable: true, writable: false, value: sdk });
  } catch (error) { window.PokiSDK = sdk; }
})(false,(url,kind)=>{const message=kind+': '+url;if(!globalThis.__siteArchiveOfflineIssues.includes(message)){globalThis.__siteArchiveOfflineIssues.push(message);console.error('[Save for AI]',message)}});(function installCrayonOffline(payload, childEnabled, reportIssue) {
  if (!payload && !childEnabled) return;
  const delivered = new WeakSet();
  function send(target) {
    if (!payload || !target || delivered.has(target)) return;
    delivered.add(target);
    try {
      const data = payload.assetsCode
        ? { kind: 'load', assetsCode: payload.assetsCode || '', stateCode: payload.stateCode || '',
            uiCode: payload.uiCode || '', code: payload.mainCode || payload.code, sky: payload.sky ?? null }
        : { kind: 'load', code: payload.code, sky: payload.sky ?? null };
      if (payload.spriteManifest) data.spriteManifest = payload.spriteManifest;
      target.postMessage(data, '*');
    } catch (error) {}
  }
  window.addEventListener('message', event => {
    if (event.data?.kind !== 'host-ready') return;
    if (event.source && event.source !== window && childEnabled &&
        [...document.querySelectorAll('iframe')].some(frame => frame.contentWindow === event.source)) {
      send(event.source);
      return;
    }
    if (payload && (!event.source || event.source === window || event.source === window.parent)) send(window);
  });
  if (!payload) return;
  const wait = setInterval(() => {
    if (typeof window.__playlabsRestart !== 'function') return;
    clearInterval(wait);
    setTimeout(() => send(window), 0);
  }, 50);
  setTimeout(() => clearInterval(wait), 15000);
})(globalThis.__siteArchivePreviewConfig.crayon,false,(url,kind)=>{const message=kind+': '+url;if(!globalThis.__siteArchiveOfflineIssues.includes(message)){globalThis.__siteArchiveOfflineIssues.push(message);console.error('[Save for AI]',message)}});(function installGenexOffline(enabled, childEnabled) {
  if (!enabled && !childEnabled) return;
  try {
    if (!/#genex_/.test(location.hash || '')) {
      try { history.replaceState(null, '', `${location.pathname}${location.search}#genex_guest=1`); }
      catch (error) { location.hash = 'genex_guest=1'; }
    }
  } catch (error) {}
  function authorizeUrl(value) {
    try {
      const url = new URL(String(value), location.href);
      return url.pathname === '/play/authorize' && /(?:^|\.)genex\.games$/i.test(url.hostname);
    } catch (error) { return false; }
  }
  const replace = Location.prototype.replace;
  Location.prototype.replace = function(url) {
    if (authorizeUrl(url)) return;
    return replace.call(this, url);
  };
  const assign = Location.prototype.assign;
  Location.prototype.assign = function(url) {
    if (authorizeUrl(url)) return;
    return assign.call(this, url);
  };
  const href = Object.getOwnPropertyDescriptor(Location.prototype, 'href');
  if (window.navigation?.addEventListener) {
    window.navigation.addEventListener('navigate', event => {
      if (authorizeUrl(event.destination.url)) event.preventDefault();
    });
  }
  const inner = globalThis.fetch;
  globalThis.fetch = async function(input, init) {
    const raw = typeof input === 'string' ? input : input instanceof URL ? input.href : input?.url;
    const method = (init?.method || input?.method || 'GET').toUpperCase();
    try {
      const url = new URL(String(raw), location.href);
      if (method === 'POST' && url.hostname === 'api.genex.games') {
        if (url.pathname === '/api/embed/guest-session') {
          return new Response(JSON.stringify({ embedToken: 'site-archive-local', user: { id: 'local:offline', name: 'Offline' } }),
            { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
        if (url.pathname === '/api/embed/session/refresh') {
          return new Response(JSON.stringify({ embedToken: 'site-archive-local' }),
            { status: 200, headers: { 'Content-Type': 'application/json' } });
        }
      }
    } catch (error) {}
    return inner.apply(this, arguments);
  };
})(false,false);(function installYoutubeOffline(enabled) {
  if (!enabled) return;
  function patchSystem(system) {
    if (!system || system.__siteArchiveLocal) return system;
    const getLanguage = typeof system.getLanguage === 'function' ? system.getLanguage.bind(system) : null;
    system.getLanguage = function() {
      const playable = window.ytgame?.IN_PLAYABLES_ENV;
      if (!playable) return Promise.resolve(navigator.language || 'en');
      if (!getLanguage) return Promise.resolve(navigator.language || 'en');
      return Promise.race([
        getLanguage(),
        new Promise(resolve => setTimeout(() => resolve(navigator.language || 'en'), 100))
      ]);
    };
    system.__siteArchiveLocal = true;
    return system;
  }
  function patchAds(ads) {
    if (!ads || ads.__siteArchiveLocal) return ads;
    const rewarded = typeof ads.requestRewardedAd === 'function' ? ads.requestRewardedAd.bind(ads) : null;
    ads.requestRewardedAd = function(id) {
      if (!window.ytgame?.IN_PLAYABLES_ENV) return Promise.resolve(false);
      return rewarded ? rewarded(id) : Promise.resolve(false);
    };
    const interstitial = typeof ads.requestInterstitialAd === 'function' ? ads.requestInterstitialAd.bind(ads) : null;
    ads.requestInterstitialAd = function() {
      if (!window.ytgame?.IN_PLAYABLES_ENV) return Promise.resolve();
      return interstitial ? interstitial() : Promise.resolve();
    };
    ads.__siteArchiveLocal = true;
    return ads;
  }
  function patch(yt) {
    if (!yt || typeof yt !== 'object') return yt;
    if (yt.system) patchSystem(yt.system);
    if (yt.ads) patchAds(yt.ads);
    return yt;
  }
  let current = window.ytgame;
  try {
    Object.defineProperty(window, 'ytgame', {
      configurable: true,
      enumerable: true,
      get() { return current; },
      set(value) {
        current = patch(value);
        if (current && current.system) {
          let system = current.system;
          Object.defineProperty(current, 'system', {
            configurable: true, enumerable: true,
            get() { return system; },
            set(next) { system = patchSystem(next); }
          });
        }
      }
    });
  } catch (error) {}
  if (current) current = patch(current);
  const timer = setInterval(() => { if (window.ytgame) patch(window.ytgame); }, 20);
  setTimeout(() => clearInterval(timer), 15000);
})(false);delete globalThis.__siteArchivePreviewConfig;