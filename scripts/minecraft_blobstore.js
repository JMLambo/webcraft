// minecraft-web by chiikabu (https://github.com/chiikabu)

(function (root, factory) {
  var api = factory();
  if (typeof module !== "undefined" && module.exports) { module.exports = api; }
  if (typeof root !== "undefined") {
    root.__minecraftInstallWebStore = function () {
      if (!root.__minecraftWebStore && typeof root.indexedDB !== "undefined" && root.indexedDB) {
        try { root.__minecraftWebStore = api.idbBackendMulti(root.indexedDB, "minecraft-web", "blobs"); }
        catch (e) { root.__minecraftWebStore = null; }
      }
      return root.__minecraftWebStore || null;
    };
    root.__minecraftIdbBackendMulti = api.idbBackendMulti;
    root.__minecraftInstallOfflineCache = function () {
      if (!root.__minecraftOfflineCache && typeof root.indexedDB !== "undefined" && root.indexedDB) {
        try { root.__minecraftOfflineCache = api.idbBackendMulti(root.indexedDB, "minecraft-offline-cache", "blobs"); }
        catch (e) { root.__minecraftOfflineCache = null; }
      }
      return root.__minecraftOfflineCache || null;
    };
    root.__minecraftFetchThenCache = api.fetchThenCache;
    root.__minecraftPruneStore = api.prune;
    root.__minecraftHasCacheHints = api.hasHints;
    root.__minecraftAddCacheHint = api.addHint;
    root.__minecraftRemoveCacheHint = api.removeHint;
    root.__minecraftSetCacheWritesDeferred = api.setWritesDeferred;
    root.__minecraftFlushCacheWrites = api.flushDeferredWrites;
  }
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  "use strict";

  function req(r) {
    return new Promise(function (resolve, reject) {
      r.onsuccess = function () { resolve(r.result); };
      r.onerror = function () { reject(r.error); };
    });
  }

  function open(idb, dbName, storeName) {
    return new Promise(function (resolve, reject) {
      var o = idb.open(dbName, 1);
      o.onupgradeneeded = function () {
        var db = o.result;
        if (!db.objectStoreNames.contains(storeName)) { db.createObjectStore(storeName); }
      };
      o.onsuccess = function () { resolve(o.result); };
      o.onerror = function () { reject(o.error); };
    });
  }

  function cachedDb(idb, dbName, storeName) {
    var dbPromise = null;
    function reset() { dbPromise = null; }
    function getDb() {
      if (!dbPromise) {
        dbPromise = open(idb, dbName, storeName).then(function (db) {
          db.onclose = reset;
          db.onversionchange = function () {
            reset();
            try { db.close(); } catch (e) {}
          };
          return db;
        }, function (err) {
          reset();
          throw err;
        });
      }
      return dbPromise;
    }
    return function withDb(fn) {
      return getDb().then(function (db) {
        try {
          return fn(db);
        } catch (e) {
          reset();
          return getDb().then(fn);
        }
      });
    };
  }

  function unwrapBytes(v) {
    if (v === undefined || v === null) { return null; }
    if (typeof Blob !== "undefined" && v instanceof Blob) {
      return v.arrayBuffer().then(function (b) { return new Uint8Array(b); });
    }
    return v instanceof Uint8Array ? v : new Uint8Array(v);
  }

  function idbBackendMulti(idb, dbName, storeName) {
    var withDb = cachedDb(idb, dbName, storeName);
    var pendingGets = null;
    function flushGets() {
      var batch = pendingGets;
      pendingGets = null;
      if (!batch || !batch.length) { return; }
      withDb(function (db) {
        var tx = db.transaction(storeName, "readonly");
        var os = tx.objectStore(storeName);
        for (var i = 0; i < batch.length; i++) {
          (function (item) {
            var r = os.get(item.key);
            r.onsuccess = function () {
              try { Promise.resolve(unwrapBytes(r.result)).then(item.resolve, item.reject); }
              catch (err) { item.reject(err); }
            };
            r.onerror = function () { item.reject(r.error); };
          })(batch[i]);
        }
      }).catch(function (err) {
        for (var j = 0; j < batch.length; j++) { batch[j].reject(err); }
      });
    }
    return {
      _hintKey: dbName ? (dbName + ".shards_v1") : null,
      get: function (key) {
        return new Promise(function (resolve, reject) {
          if (!pendingGets) {
            pendingGets = [];
            Promise.resolve().then(flushGets);
          }
          pendingGets.push({ key: key, resolve: resolve, reject: reject });
        });
      },
      put: function (key, bytes) {
        var payload = (typeof Blob !== "undefined") ? new Blob([bytes]) : bytes;
        return withDb(function (db) {
          return new Promise(function (resolve, reject) {
            var tx = db.transaction(storeName, "readwrite");
            tx.objectStore(storeName).put(payload, key);
            tx.oncomplete = function () { resolve(); };
            tx.onerror = function () { reject(tx.error); };
            tx.onabort = function () { reject(tx.error); };
          });
        });
      },
      keys: function () {
        return withDb(function (db) {
          var tx = db.transaction(storeName, "readonly");
          return req(tx.objectStore(storeName).getAllKeys()).then(function (ks) {
            return ks || [];
          });
        });
      },
      del: function (key) {
        return withDb(function (db) {
          return new Promise(function (resolve, reject) {
            var tx = db.transaction(storeName, "readwrite");
            tx.objectStore(storeName).delete(key);
            tx.oncomplete = function () { resolve(); };
            tx.onerror = function () { reject(tx.error); };
            tx.onabort = function () { reject(tx.error); };
          });
        });
      }
    };
  }

  var hintCache = Object.create(null);

  function readHints(hintKey) {
    if (!hintKey || typeof localStorage === "undefined" || !localStorage) { return null; }
    if (Object.prototype.hasOwnProperty.call(hintCache, hintKey)) { return hintCache[hintKey]; }
    var raw;
    try { raw = localStorage.getItem(hintKey); } catch (e) { return null; }
    var map = {};
    if (raw) {
      try {
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) { map = parsed; }
      } catch (e) {}
    }
    hintCache[hintKey] = map;
    return map;
  }

  function writeHints(hintKey, map) {
    if (!hintKey || typeof localStorage === "undefined" || !localStorage) { return; }
    hintCache[hintKey] = map;
    try { localStorage.setItem(hintKey, JSON.stringify(map)); } catch (e) {}
  }

  function addHint(hintKey, key) {
    var h = readHints(hintKey);
    if (h === null || h[key] === 1) { return; }
    h[key] = 1;
    writeHints(hintKey, h);
  }

  function removeHint(hintKey, key) {
    var h = readHints(hintKey);
    if (h === null || !Object.prototype.hasOwnProperty.call(h, key)) { return; }
    delete h[key];
    writeHints(hintKey, h);
  }

  function pruneHints(hintKey, keepSet) {
    var h = readHints(hintKey);
    if (h === null) { return; }
    var changed = false;
    var keys = Object.keys(h);
    for (var i = 0; i < keys.length; i++) {
      if (!keepSet[keys[i]]) { delete h[keys[i]]; changed = true; }
    }
    if (changed) { writeHints(hintKey, h); }
  }

  var writesDeferred = false;
  var deferredPutQueue = [];
  var deferredDraining = false;

  function drainDeferredPuts() {
    if (deferredDraining) { return; }
    deferredDraining = true;
    function next() {
      if (!deferredPutQueue.length) {
        deferredDraining = false;
        return;
      }
      var item = deferredPutQueue.shift();
      try {
        Promise.resolve(item.store.put(item.key, item.bytes)).then(function () {
          if (item.hintKey) { addHint(item.hintKey, item.key); }
        }, function () {}).then(next, next);
      } catch (e) {
        next();
      }
    }
    next();
  }

  function setWritesDeferred(flag) {
    writesDeferred = !!flag;
    if (!writesDeferred && deferredPutQueue.length) {
      drainDeferredPuts();
    }
  }

  function flushDeferredWrites() {
    writesDeferred = false;
    if (deferredPutQueue.length) {
      drainDeferredPuts();
    }
  }

  function fetchThenCache(store, key, urls, opts) {
    opts = opts || {};
    var hintKey = (store && store._hintKey) ? store._hintKey : null;
    var hints = hintKey ? readHints(hintKey) : null;
    function downloadAndStore() {
      return fetchFirst(urls, 0, !!opts.decompress).then(function (bytes) {
        if (store) {
          if (writesDeferred) {
            deferredPutQueue.push({ store: store, key: key, bytes: bytes, hintKey: hintKey });
          } else {
            var doPut = function () {
              try {
                Promise.resolve(store.put(key, bytes)).then(function () {
                  if (hintKey) { addHint(hintKey, key); }
                }, function () {});
              } catch (e) {}
            };
            if (typeof setTimeout === "function") { setTimeout(doPut, 60); } else { doPut(); }
          }
        }
        return bytes;
      });
    }
    if (hints !== null && !hints[key]) {
      return downloadAndStore();
    }
    return Promise.resolve(store ? store.get(key) : null)
      .catch(function () { return null; })
      .then(function (cached) {
        if (cached && cached.length) { return cached; }
        if (hintKey) { removeHint(hintKey, key); }
        return downloadAndStore();
      });
  }

  var GATEWAY_TIMEOUT_MS = 12000;

  function fetchFirst(urls, i, decompress) {
    if (!urls || i >= urls.length) { return Promise.reject(new Error("no gateway succeeded")); }
    return fetchOne(urls[i], decompress).catch(function (e) {
      if (i + 1 >= urls.length) { throw e; }
      return fetchFirst(urls, i + 1, decompress);
    });
  }

  function fetchOne(url, decompress) {
    var ctrl = (typeof AbortController !== "undefined") ? new AbortController() : null;
    var timer = ctrl ? setTimeout(function () { ctrl.abort(); }, GATEWAY_TIMEOUT_MS) : null;
    return fetch(url, ctrl ? { signal: ctrl.signal } : undefined).then(function (res) {
      if (timer) { clearTimeout(timer); timer = null; }
      if (!res.ok) { throw new Error("HTTP " + res.status + " for " + url); }
      if (!decompress) {
        return res.arrayBuffer().then(function (b) { return new Uint8Array(b); });
      }
      if (typeof DecompressionStream === "undefined") { throw new Error("DecompressionStream unavailable"); }
      var stream = res.body.pipeThrough(new DecompressionStream("gzip"));
      return new Response(stream).arrayBuffer().then(function (b) { return new Uint8Array(b); });
    }).catch(function (e) {
      if (timer) { clearTimeout(timer); timer = null; }
      throw e;
    });
  }

  function prune(store, keep) {
    if (!store || !store.keys || !store.del) { return Promise.resolve(); }
    var set = {};
    for (var i = 0; i < keep.length; i++) { set[keep[i]] = true; }
    if (store._hintKey) { pruneHints(store._hintKey, set); }
    return Promise.resolve(store.keys()).then(function (ks) {
      var dels = [];
      for (var j = 0; j < ks.length; j++) {
        if (!set[ks[j]]) { dels.push(store.del(ks[j])); }
      }
      return Promise.all(dels);
    }).catch(function () {});
  }

  function storeHasHints(store, keys) {
    if (!store || !store._hintKey) { return true; }
    var h = readHints(store._hintKey);
    if (h === null) { return true; }
    for (var i = 0; i < keys.length; i++) {
      if (!h[keys[i]]) { return false; }
    }
    return true;
  }

  function storeAddHint(store, key) {
    if (store && store._hintKey) { addHint(store._hintKey, key); }
  }

  function storeRemoveHint(store, key) {
    if (store && store._hintKey) { removeHint(store._hintKey, key); }
  }

  return {
    idbBackendMulti: idbBackendMulti,
    fetchThenCache: fetchThenCache,
    prune: prune,
    hasHints: storeHasHints,
    addHint: storeAddHint,
    removeHint: storeRemoveHint,
    setWritesDeferred: setWritesDeferred,
    flushDeferredWrites: flushDeferredWrites
  };
});
