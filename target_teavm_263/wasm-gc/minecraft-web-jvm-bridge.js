// minecraft-web 26.3 In-Browser JDK + Fabric API + Minecraft 26.3 + Mixin Runtime Bridge.
// 100% offline Chromebook-ready runtime bridge for minecraft-web-jvm-translator.js & WebMods.java.
// Exposes window.EaglerJvmBridge and window.MinecraftWebJvmBridge (and module.exports under CommonJS).
(function (root) {
	"use strict";

	var nextIdentityHash = 0x100001;
	var identityHashes = typeof WeakMap === "function" ? new WeakMap() : null;

	function getIdentityHash(obj) {
		if (obj === null || obj === undefined) { return 0; }
		if (typeof obj === "string") { return javaStringHash(obj); }
		if (typeof obj === "number") { return obj | 0; }
		if (typeof obj === "boolean") { return obj ? 1231 : 1237; }
		if (typeof obj === "bigint") { return Number(BigInt.asIntN(32, obj ^ (obj >> BigInt(32)))) | 0; }
		if (typeof obj === "object" || typeof obj === "function") {
			if (identityHashes) {
				var h = identityHashes.get(obj);
				if (h === undefined) {
					nextIdentityHash = (Math.imul(nextIdentityHash, 1664525) + 1013904223) | 0;
					h = (nextIdentityHash & 0x7fffffff) || 1;
					identityHashes.set(obj, h);
				}
				return h;
			}
			if (obj.__idHash === undefined) {
				nextIdentityHash = (Math.imul(nextIdentityHash, 1664525) + 1013904223) | 0;
				obj.__idHash = (nextIdentityHash & 0x7fffffff) || 1;
			}
			return obj.__idHash;
		}
		return 0;
	}

	function javaStringHash(s) {
		var h = 0;
		for (var i = 0; i < s.length; i++) {
			h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0;
		}
		return h;
	}

	function isJavaString(v) {
		return typeof v === "string" || (v !== null && typeof v === "object" &&
			(v.__cls === "java/lang/String" || v.__class === "java/lang/String" || v.$class === "java/lang/String"));
	}

	function toJsStr(v) {
		if (v === null || v === undefined) { return "null"; }
		if (typeof v === "string") { return v; }
		if (typeof v === "boolean") { return v ? "true" : "false"; }
		if (typeof v === "number") { return String(v); }
		if (typeof v === "bigint") { return v.toString(); }
		if (typeof v === "object") {
			if (typeof v.__value === "string") { return v.__value; }
			if (typeof v._strValue === "string") { return v._strValue; }
			if (v.__cls === "java/lang/String" || v.__class === "java/lang/String" || v.$class === "java/lang/String") {
				return typeof v.value === "string" ? v.value : "";
			}
			var cName = v.__cls || v.__class || v.$class || "";
			if (typeof v.getString === "function" &&
				(cName === "net/minecraft/network/chat/Component" ||
				 cName === "net/minecraft/network/chat/MutableComponent")) {
				return String(v.getString());
			}
			if (typeof v.toString === "function" && v.toString !== Object.prototype.toString) {
				var r = v.toString();
				if (typeof r === "string") { return r; }
			}
			var cls = cName || "java/lang/Object";
			return cls.replace(/\//g, ".") + "@" + (getIdentityHash(v) >>> 0).toString(16);
		}
		return String(v);
	}

	function toJsStrOrNull(v) {
		if (v === null || v === undefined) { return null; }
		return toJsStr(v);
	}

	function toNum(v) {
		if (typeof v === "number") { return v; }
		if (typeof v === "bigint") { return Number(v); }
		if (typeof v === "boolean") { return v ? 1 : 0; }
		if (v && typeof v === "object") {
			if (typeof v._numValue === "number") { return v._numValue; }
			if (typeof v._numValue === "bigint") { return Number(v._numValue); }
			if (typeof v.value === "number") { return v.value; }
			if (typeof v.value === "bigint") { return Number(v.value); }
			if (typeof v.lo === "number" && typeof v.hi === "number") {
				return v.hi * 4294967296 + (v.lo >>> 0);
			}
			if (typeof v.doubleValue === "function") { return Number(v.doubleValue()); }
		}
		var n = Number(v);
		return isNaN(n) ? 0 : n;
	}

	function toInt(v) {
		return toNum(v) | 0;
	}

	function toCharCode(v) {
		if (typeof v === "number") { return v & 0xffff; }
		if (typeof v === "string") { return v.length ? (v.charCodeAt(0) & 0xffff) : 0; }
		if (v && typeof v === "object") {
			if (typeof v._charValue === "number") { return v._charValue & 0xffff; }
			if (typeof v.value === "number") { return v.value & 0xffff; }
		}
		return toInt(v) & 0xffff;
	}

	function toBool(v) {
		if (typeof v === "boolean") { return v; }
		if (typeof v === "number") { return v !== 0; }
		if (v && typeof v === "object") {
			if (typeof v._boolValue === "boolean") { return v._boolValue; }
			if (typeof v.value === "boolean") { return v.value; }
			if (v.__cls === "java/lang/Boolean" && typeof v.value === "number") { return v.value !== 0; }
		}
		return !!v;
	}

	var NOOP_FN = function () {};
	var RET_THIS = function () { return this; };
	var RET_NULL = function () { return null; };
	var RET_TRUE = function () { return 1; };
	RET_TRUE._jvmBool = true;
	var RET_FALSE = function () { return 0; };
	RET_FALSE._jvmBool = true;

	function wrapJvmBoolFn(fn) {
		if (fn && fn._jvmBool) { return fn; }
		var wrapped = function () { return fn.apply(this, arguments) ? 1 : 0; };
		wrapped._jvmBool = true;
		return wrapped;
	}

	function unwrapArray(a) {
		if (!a) { return null; }
		if (Array.isArray(a) || ArrayBuffer.isView(a)) { return a; }
		if (a.data && (Array.isArray(a.data) || ArrayBuffer.isView(a.data))) { return a.data; }
		if (a.elements && (Array.isArray(a.elements) || ArrayBuffer.isView(a.elements))) { return a.elements; }
		if (a._arr && (Array.isArray(a._arr) || ArrayBuffer.isView(a._arr))) { return a._arr; }
		return a;
	}

	function makeTypedArray(rt, desc, arr) {
		if (rt && typeof rt.createArray === "function") {
			try {
				var created = rt.createArray(desc, arr.length);
				if (ArrayBuffer.isView(created) && typeof created.set === "function") {
					created.set(arr);
				} else {
					for (var ci = 0; ci < arr.length; ci++) { created[ci] = arr[ci]; }
				}
				return created;
			} catch (e0) { /* fallback */ }
		}
		if (rt && typeof rt.newArray === "function") {
			try {
				var wrapped = rt.newArray(desc, arr.length);
				var dst = unwrapArray(wrapped);
				if (dst && dst !== wrapped || (dst && typeof dst.length === "number")) {
					if (ArrayBuffer.isView(dst) && typeof dst.set === "function") {
						dst.set(arr);
					} else {
						for (var i = 0; i < arr.length; i++) { dst[i] = arr[i]; }
					}
					return wrapped;
				}
			} catch (e) { /* fall back to raw typed array */ }
		}
		if (arr && typeof arr === "object" && !arr.__cls) { arr.__cls = desc; }
		return arr;
	}

	function makeByteArray(rt, bytes) {
		var out = bytes instanceof Int8Array ? bytes : new Int8Array(bytes);
		return makeTypedArray(rt, "[B", out);
	}

	function makeCharArray(rt, codes) {
		var out = codes instanceof Uint16Array ? codes : new Uint16Array(codes);
		return makeTypedArray(rt, "[C", out);
	}

	function makeObjectArray(rt, elemDesc, items) {
		var out = Array.isArray(items) ? items : Array.prototype.slice.call(items || []);
		return makeTypedArray(rt, "[" + elemDesc, out);
	}

	function getClassNameOf(obj) {
		if (obj === null || obj === undefined) { return "java/lang/Object"; }
		if (typeof obj === "string") { return "java/lang/String"; }
		if (typeof obj === "boolean") { return "java/lang/Boolean"; }
		if (typeof obj === "number") { return "java/lang/Double"; }
		if (typeof obj === "bigint") { return "java/lang/Long"; }
		if (typeof obj === "object" && (obj.__cls || obj.__class || obj.$class || obj._class)) {
			return obj.__cls || obj.__class || obj.$class || obj._class;
		}
		if (Array.isArray(obj)) { return "[Ljava/lang/Object;"; }
		if (obj instanceof Int8Array) { return "[B"; }
		if (obj instanceof Uint16Array) { return "[C"; }
		if (obj instanceof Int32Array) { return "[I"; }
		if (obj instanceof Float32Array) { return "[F"; }
		if (obj instanceof Float64Array) { return "[D"; }
		return "java/lang/Object";
	}

	function javaEquals(rt, a, b) {
		if (a === b) { return true; }
		if (a === null || a === undefined || b === null || b === undefined) { return false; }
		if (isJavaString(a) && isJavaString(b)) { return toJsStr(a) === toJsStr(b); }
		if (typeof a === "object" && typeof a.equals === "function") {
			try { return !!a.equals(b); } catch (e) { /* fallback */ }
		}
		if (rt && typeof a === "object" && (a.__cls || a.__class || a.$class)) {
			try {
				if (typeof rt.invokeVirtual === "function") {
					return !!rt.invokeVirtual(a, "equals", "(Ljava/lang/Object;)Z", [b]);
				}
			} catch (e) { /* fallback */ }
		}
		return false;
	}

	function javaHashCode(rt, a) {
		if (a === null || a === undefined) { return 0; }
		if (isJavaString(a)) { return javaStringHash(toJsStr(a)); }
		if (typeof a === "object" && typeof a.hashCode === "function") {
			try { return toInt(a.hashCode()); } catch (e) { /* fallback */ }
		}
		if (rt && typeof a === "object" && (a.__cls || a.__class || a.$class)) {
			try {
				if (typeof rt.invokeVirtual === "function") {
					return toInt(rt.invokeVirtual(a, "hashCode", "()I", []));
				}
			} catch (e) { /* fallback */ }
		}
		return getIdentityHash(a);
	}

	function javaToString(rt, a) {
		if (a === null || a === undefined) { return "null"; }
		if (isJavaString(a)) { return toJsStr(a); }
		if (typeof a === "object" && typeof a.toString === "function" && a.toString !== Object.prototype.toString) {
			try { return toJsStr(a.toString()); } catch (e) { /* fallback */ }
		}
		if (rt && typeof a === "object" && (a.__cls || a.__class || a.$class)) {
			try {
				if (typeof rt.invokeVirtual === "function") {
					return toJsStr(rt.invokeVirtual(a, "toString", "()Ljava/lang/String;", []));
				}
			} catch (e) { /* fallback */ }
		}
		return toJsStr(a);
	}

	function javaCompare(rt, a, b) {
		if (a === b) { return 0; }
		if (a === null || a === undefined) { return -1; }
		if (b === null || b === undefined) { return 1; }
		if (typeof a === "number" && typeof b === "number") { return a < b ? -1 : (a > b ? 1 : 0); }
		if (typeof a === "bigint" && typeof b === "bigint") { return a < b ? -1 : (a > b ? 1 : 0); }
		if (isJavaString(a) && isJavaString(b)) {
			var sa = toJsStr(a), sb = toJsStr(b);
			return sa < sb ? -1 : (sa > sb ? 1 : 0);
		}
		if (typeof a === "object" && typeof a.compareTo === "function") {
			return toInt(a.compareTo(b));
		}
		if (rt && typeof rt.invokeVirtual === "function" && typeof a === "object" && (a.__cls || a.__class || a.$class)) {
			try { return toInt(rt.invokeVirtual(a, "compareTo", "(Ljava/lang/Object;)I", [b])); } catch (e) {}
		}
		var s1 = javaToString(rt, a), s2 = javaToString(rt, b);
		return s1 < s2 ? -1 : (s1 > s2 ? 1 : 0);
	}

	var EMPTY_ARGS = [];

	// Universal callback / functional-interface invoker for translated Java lambdas & classes.
	function invokeJavaCallback(rt, target, methodNames, desc, args) {
		if (target === null || target === undefined) { return undefined; }
		var callArgs = args || EMPTY_ARGS;
		if (typeof target === "function") {
			return target.apply(null, callArgs);
		}
		// minecraft-web-jvm-translator.js LambdaMetafactory proxy fast path
		if (typeof target.__jsCallable === "function") {
			return target.__jsCallable.apply(target, callArgs);
		}
		var isArr = Array.isArray(methodNames);
		var nameCount = isArr ? methodNames.length : 1;
		if (target.__samMethodMap) {
			var smap = target.__samMethodMap;
			for (var si = 0; si < nameCount; si++) {
				var sm = isArr ? methodNames[si] : methodNames;
				var sfn = (desc && smap[sm + desc]) || smap[sm];
				if (typeof sfn === "function") { return sfn.apply(target, callArgs); }
			}
			if (target.__samName && typeof smap[target.__samName] === "function") {
				return smap[target.__samName].apply(target, callArgs);
			}
		}
		// Other lambda wrapper shapes
		if (typeof target.__lambda === "function") {
			return target.__lambda.apply(target, callArgs);
		}
		if (typeof target.fn === "function" && !target.__cls && !target.__class && !target.$class) {
			return target.fn.apply(target, callArgs);
		}
		// Direct JS method on object (with descriptor or bare name)
		for (var i = 0; i < nameCount; i++) {
			var m = isArr ? methodNames[i] : methodNames;
			if (desc && typeof target[m + desc] === "function") {
				return target[m + desc].apply(target, callArgs);
			}
			if (typeof target[m] === "function") {
				return target[m].apply(target, callArgs);
			}
		}
		// Runtime virtual / interface dispatch
		var clsName = target.__cls || target.__class || target.$class;
		if (rt && clsName) {
			for (var j = 0; j < nameCount; j++) {
				var mn = isArr ? methodNames[j] : methodNames;
				if (typeof rt.invokeVirtual === "function") {
					try { return rt.invokeVirtual(target, mn, desc || "()V", callArgs); } catch (e1) {
						if (e1 && (e1.__javaException || (e1.__cls && e1.__cls !== "java/lang/NoSuchMethodError"))) { throw e1; }
					}
				}
				if (typeof rt.invokeInterface === "function") {
					try { return rt.invokeInterface(target, mn, desc || "()V", callArgs); } catch (e2) {
						if (e2 && (e2.__javaException || (e2.__cls && e2.__cls !== "java/lang/AbstractMethodError"))) { throw e2; }
					}
				}
				if (typeof rt.invoke === "function") {
					try { return rt.invoke(target, mn, desc || null, callArgs); } catch (e3) {
						if (e3 && e3.__javaException) { throw e3; }
					}
				}
			}
			// Fallback: inspect single abstract method on class if translated lambda kept SAM name
			var clsObj = (rt.definedClasses && rt.definedClasses.get(clsName)) ||
				(rt.classes && (typeof rt.classes.get === "function" ? rt.classes.get(clsName) : rt.classes[clsName]));
			if (clsObj && clsObj.methodDefs) {
				var dKeys = Object.keys(clsObj.methodDefs);
				for (var dk = 0; dk < dKeys.length; dk++) {
					var dm = clsObj.methodDefs[dKeys[dk]];
					if (!dm || dm.name === "<init>" || dm.name === "<clinit>") { continue; }
					if (typeof rt.invokeVirtual === "function") {
						return rt.invokeVirtual(target, dm.name, dm.descriptor, callArgs);
					}
				}
			}
			if (clsObj && clsObj.methods) {
				var keys = Object.keys(clsObj.methods);
				for (var k = 0; k < keys.length; k++) {
					var mk = keys[k];
					if (mk.indexOf("<init>") === 0 || mk.indexOf("<clinit>") === 0) { continue; }
					if (typeof clsObj.methods[mk] === "function") {
						return clsObj.methods[mk].apply(target, callArgs);
					}
				}
			}
		}
		if (typeof target.invoke === "function") {
			return target.invoke.apply(target, callArgs);
		}
		return undefined;
	}

	// Pre-resolve a Java lambda / SAM listener once at registration time for zero-allocation hot dispatch.
	function bindDirectCaller(fn, thisArg, arity) {
		if (arity === 0) { return function () { return fn.call(thisArg); }; }
		if (arity === 1) { return function (a0) { return fn.call(thisArg, a0); }; }
		if (arity === 2) { return function (a0, a1) { return fn.call(thisArg, a0, a1); }; }
		if (arity === 3) { return function (a0, a1, a2) { return fn.call(thisArg, a0, a1, a2); }; }
		if (arity === 4) { return function (a0, a1, a2, a3) { return fn.call(thisArg, a0, a1, a2, a3); }; }
		return function () { return fn.apply(thisArg, arguments); };
	}

	function compileFastCallbackInvoker(rt, target, methodNames, desc, arity) {
		if (target === null || target === undefined) { return function () { return undefined; }; }
		if (typeof target === "function") {
			return arity >= 0 && arity <= 4 ? bindDirectCaller(target, null, arity) : target;
		}
		if (typeof target.__jsCallable === "function") {
			return bindDirectCaller(target.__jsCallable, target, arity);
		}
		var names = Array.isArray(methodNames) ? methodNames : [methodNames];
		if (target.__samMethodMap) {
			var smap = target.__samMethodMap;
			for (var si = 0; si < names.length; si++) {
				var sm = names[si];
				var sfn = (desc && smap[sm + desc]) || smap[sm];
				if (typeof sfn === "function") { return bindDirectCaller(sfn, target, arity); }
			}
			if (target.__samName && typeof smap[target.__samName] === "function") {
				return bindDirectCaller(smap[target.__samName], target, arity);
			}
		}
		if (typeof target.__lambda === "function") {
			return bindDirectCaller(target.__lambda, target, arity);
		}
		if (typeof target.fn === "function" && !target.__cls && !target.__class && !target.$class) {
			return bindDirectCaller(target.fn, target, arity);
		}
		for (var i = 0; i < names.length; i++) {
			var m = names[i];
			if (desc && typeof target[m + desc] === "function") {
				return bindDirectCaller(target[m + desc], target, arity);
			}
			if (typeof target[m] === "function") {
				return bindDirectCaller(target[m], target, arity);
			}
		}
		var clsName = target.__cls || target.__class || target.$class;
		if (rt && clsName && typeof rt._resolveClassNoInit === "function" && typeof rt._lookupMethodHierarchy === "function") {
			try {
				var cls = rt._resolveClassNoInit(clsName);
				var found = null;
				for (var j = 0; j < names.length && !found; j++) {
					found = rt._lookupMethodHierarchy(cls, names[j], desc || "()V", true);
				}
				if (found && typeof found.fn === "function") {
					var ffn = found.fn;
					if (ffn.__isCompiled) {
						if (ffn.__direct && typeof rt._bindCompiledInstance === "function") {
							var directBound = rt._bindCompiledInstance(ffn, target, arity);
							if (directBound) { return directBound; }
						}
						if (arity === 0) {
							var c0 = [target];
							return function () { return ffn(rt, c0); };
						}
						if (arity === 1) {
							var c1 = [target, null], b1 = false;
							return function (a0) {
								if (!b1) {
									b1 = true; c1[1] = a0;
									try { return ffn(rt, c1); } finally { c1[1] = null; b1 = false; }
								}
								return ffn(rt, [target, a0]);
							};
						}
						if (arity === 2) {
							var c2 = [target, null, null], b2 = false;
							return function (a0, a1) {
								if (!b2) {
									b2 = true; c2[1] = a0; c2[2] = a1;
									try { return ffn(rt, c2); } finally { c2[1] = null; c2[2] = null; b2 = false; }
								}
								return ffn(rt, [target, a0, a1]);
							};
						}
						if (arity === 3) {
							var c3 = [target, null, null, null], b3 = false;
							return function (a0, a1, a2) {
								if (!b3) {
									b3 = true; c3[1] = a0; c3[2] = a1; c3[3] = a2;
									try { return ffn(rt, c3); } finally { c3[1] = null; c3[2] = null; c3[3] = null; b3 = false; }
								}
								return ffn(rt, [target, a0, a1, a2]);
							};
						}
						if (arity === 4) {
							var c4 = [target, null, null, null, null], b4 = false;
							return function (a0, a1, a2, a3) {
								if (!b4) {
									b4 = true; c4[1] = a0; c4[2] = a1; c4[3] = a2; c4[4] = a3;
									try { return ffn(rt, c4); } finally { c4[1] = null; c4[2] = null; c4[3] = null; c4[4] = null; b4 = false; }
								}
								return ffn(rt, [target, a0, a1, a2, a3]);
							};
						}
					} else {
						return bindDirectCaller(ffn, target, arity);
					}
				}
			} catch (e) { /* fall through to universal fallback */ }
		}
		// Fallback with pre-allocated fixed-arity arg array
		if (arity === 0) {
			return function () { return invokeJavaCallback(rt, target, names, desc, EMPTY_ARGS); };
		}
		if (arity === 1) {
			var f1 = [null], fb1 = false;
			return function (a0) {
				if (!fb1) {
					fb1 = true; f1[0] = a0;
					try { return invokeJavaCallback(rt, target, names, desc, f1); } finally { f1[0] = null; fb1 = false; }
				}
				return invokeJavaCallback(rt, target, names, desc, [a0]);
			};
		}
		if (arity === 2) {
			var f2 = [null, null], fb2 = false;
			return function (a0, a1) {
				if (!fb2) {
					fb2 = true; f2[0] = a0; f2[1] = a1;
					try { return invokeJavaCallback(rt, target, names, desc, f2); } finally { f2[0] = null; f2[1] = null; fb2 = false; }
				}
				return invokeJavaCallback(rt, target, names, desc, [a0, a1]);
			};
		}
		return function () {
			var a = new Array(arguments.length);
			for (var ai = 0; ai < arguments.length; ai++) { a[ai] = arguments[ai]; }
			return invokeJavaCallback(rt, target, names, desc, a);
		};
	}

	function detectLongMode(rt) {
		var mode = { useBigInt: typeof BigInt === "function", factory: null };
		if (!rt) { return mode; }
		if (typeof rt.makeLong === "function") {
			mode.factory = function (n) { return rt.makeLong(n); };
			try { mode.useBigInt = typeof rt.makeLong(0) === "bigint"; } catch (e) {}
			return mode;
		}
		if (typeof rt.toLong === "function") {
			try {
				var probe = rt.toLong(0);
				mode.useBigInt = typeof probe === "bigint";
				mode.factory = function (n) { return rt.toLong(n); };
				return mode;
			} catch (e) {}
		}
		if (typeof rt.useBigInt === "boolean") {
			mode.useBigInt = rt.useBigInt;
			return mode;
		}
		if (typeof rt.bigIntLongs === "boolean") {
			mode.useBigInt = rt.bigIntLongs;
			return mode;
		}
		if (rt.longMode === "number") {
			mode.useBigInt = false;
			return mode;
		}
		return mode;
	}

	function makeLong(ctx, n) {
		if (ctx && ctx.longMode) {
			if (ctx.longMode.factory) { return ctx.longMode.factory(n); }
			if (ctx.longMode.useBigInt && typeof BigInt === "function") {
				return typeof n === "bigint" ? BigInt.asIntN(64, n) : BigInt.asIntN(64, BigInt(Math.trunc(Number(n) || 0)));
			}
		}
		return typeof n === "bigint" ? Number(n) : Math.trunc(Number(n) || 0);
	}

	function observeLongArg(ctx, v) {
		if (ctx && ctx.longMode && !ctx.longMode.factory) {
			if (typeof v === "bigint") { ctx.longMode.useBigInt = true; }
		}
	}

	var FS_PREFIX = "eagler.jvmfs.";
	var FS_DIRS_KEY = "eagler.jvmfs.__dirs__";

	function normalizePath(p) {
		var s = String(p == null ? "" : p).replace(/\\/g, "/").trim();
		if (!s) { return "/"; }
		var parts = s.split("/");
		var out = [];
		for (var i = 0; i < parts.length; i++) {
			var seg = parts[i];
			if (!seg || seg === ".") { continue; }
			if (seg === "..") {
				if (out.length > 0) { out.pop(); }
			} else {
				out.push(seg);
			}
		}
		return "/" + out.join("/");
	}

	function createVirtualFs() {
		var memFiles = Object.create(null);
		var memDirs = Object.create(null);
		var dirsCache = null;
		var lsAvailable = false;
		var utf8Enc = typeof TextEncoder === "function" ? new TextEncoder() : null;
		var utf8Dec = typeof TextDecoder === "function" ? new TextDecoder("utf-8") : null;
		try {
			if (typeof root.localStorage !== "undefined" && root.localStorage) {
				root.localStorage.setItem("__eagler_jvmfs_probe__", "1");
				root.localStorage.removeItem("__eagler_jvmfs_probe__");
				lsAvailable = true;
			}
		} catch (e) { lsAvailable = false; }

		function loadDirs() {
			if (dirsCache) { return dirsCache; }
			var set = Object.create(null);
			set["/"] = true;
			set["/config"] = true;
			set["/config/mods"] = true;
			set["/logs"] = true;
			set["/saves"] = true;
			set["/resourcepacks"] = true;
			if (lsAvailable) {
				try {
					var raw = root.localStorage.getItem(FS_DIRS_KEY);
					if (raw) {
						var arr = JSON.parse(raw);
						if (Array.isArray(arr)) {
							for (var i = 0; i < arr.length; i++) {
								if (typeof arr[i] === "string") { set[normalizePath(arr[i])] = true; }
							}
						}
					}
				} catch (e) {}
			}
			var memKeys = Object.keys(memDirs);
			for (var j = 0; j < memKeys.length; j++) { set[memKeys[j]] = true; }
			dirsCache = set;
			return set;
		}

		function saveDirs(set) {
			memDirs = set;
			dirsCache = set;
			if (lsAvailable) {
				try {
					root.localStorage.setItem(FS_DIRS_KEY, JSON.stringify(Object.keys(set)));
				} catch (e) {}
			}
		}

		function ensureParents(path) {
			var norm = normalizePath(path);
			var idx = norm.lastIndexOf("/");
			if (idx <= 0) { return; }
			var dirs = loadDirs();
			var cur = "";
			var parts = norm.slice(1, idx).split("/");
			var changed = false;
			for (var i = 0; i < parts.length; i++) {
				cur += "/" + parts[i];
				if (!dirs[cur]) { dirs[cur] = true; changed = true; }
			}
			if (changed) { saveDirs(dirs); }
		}

		function bytesToBase64(bytes) {
			var len = bytes.length;
			if (typeof btoa === "function") {
				var chunks = [];
				for (var i = 0; i < len; i += 8192) {
					var end = Math.min(len, i + 8192);
					var sub = new Array(end - i);
					for (var j = i; j < end; j++) { sub[j - i] = bytes[j] & 0xff; }
					chunks.push(String.fromCharCode.apply(null, sub));
				}
				return btoa(chunks.join(""));
			}
			if (typeof Buffer !== "undefined") { return Buffer.from(bytes).toString("base64"); }
			var bin = "";
			for (var k = 0; k < len; k++) { bin += String.fromCharCode(bytes[k] & 0xff); }
			return bin;
		}

		function base64ToBytes(b64) {
			var bin;
			if (typeof atob === "function") {
				bin = atob(b64);
			} else if (typeof Buffer !== "undefined") {
				var buf = Buffer.from(b64, "base64");
				var arr = new Uint8Array(buf.length);
				for (var bi = 0; bi < buf.length; bi++) { arr[bi] = buf[bi]; }
				return arr;
			} else {
				bin = b64;
			}
			var out = new Uint8Array(bin.length);
			for (var i = 0; i < bin.length; i++) { out[i] = bin.charCodeAt(i) & 0xff; }
			return out;
		}

		function encodeUtf8(str) {
			if (utf8Enc) { return utf8Enc.encode(str); }
			var out = [];
			for (var i = 0; i < str.length; i++) {
				var c = str.charCodeAt(i);
				if (c < 0x80) { out.push(c); }
				else if (c < 0x800) { out.push(0xc0 | (c >> 6), 0x80 | (c & 0x3f)); }
				else { out.push(0xe0 | (c >> 12), 0x80 | ((c >> 6) & 0x3f), 0x80 | (c & 0x3f)); }
			}
			return new Uint8Array(out);
		}

		function decodeUtf8(bytes) {
			var u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes.buffer || bytes, bytes.byteOffset || 0, bytes.length);
			if (utf8Dec) { return utf8Dec.decode(u8); }
			var out = "";
			for (var i = 0; i < u8.length; i++) {
				var c = u8[i];
				if (c < 0x80) { out += String.fromCharCode(c); }
				else if ((c & 0xe0) === 0xc0 && i + 1 < u8.length) {
					out += String.fromCharCode(((c & 0x1f) << 6) | (u8[++i] & 0x3f));
				} else if ((c & 0xf0) === 0xe0 && i + 2 < u8.length) {
					out += String.fromCharCode(((c & 0x0f) << 12) | ((u8[++i] & 0x3f) << 6) | (u8[++i] & 0x3f));
				} else {
					out += String.fromCharCode(c);
				}
			}
			return out;
		}

		function rawGet(norm) {
			if (lsAvailable) {
				try {
					var v = root.localStorage.getItem(FS_PREFIX + norm);
					if (v !== null) { return v; }
				} catch (e) {}
			}
			return Object.prototype.hasOwnProperty.call(memFiles, norm) ? memFiles[norm] : null;
		}

		function rawSet(norm, encoded) {
			if (lsAvailable) {
				try {
					root.localStorage.setItem(FS_PREFIX + norm, encoded);
					delete memFiles[norm];
					return;
				} catch (e) {}
			}
			memFiles[norm] = encoded;
		}

		function rawRemove(norm) {
			delete memFiles[norm];
			if (lsAvailable) {
				try { root.localStorage.removeItem(FS_PREFIX + norm); } catch (e) {}
			}
		}

		return {
			normalize: normalizePath,
			encodeUtf8: encodeUtf8,
			decodeUtf8: decodeUtf8,
			isDirectory: function (p) {
				var norm = normalizePath(p);
				var dirs = loadDirs();
				return !!dirs[norm];
			},
			isFile: function (p) {
				var norm = normalizePath(p);
				return rawGet(norm) !== null;
			},
			exists: function (p) {
				var norm = normalizePath(p);
				return rawGet(norm) !== null || !!loadDirs()[norm];
			},
			mkdirs: function (p) {
				var norm = normalizePath(p);
				var dirs = loadDirs();
				var parts = norm.split("/").filter(Boolean);
				var cur = "";
				for (var i = 0; i < parts.length; i++) {
					cur += "/" + parts[i];
					dirs[cur] = true;
				}
				saveDirs(dirs);
				return true;
			},
			readString: function (p) {
				var norm = normalizePath(p);
				var raw = rawGet(norm);
				if (raw === null) { return null; }
				if (raw.indexOf("utf8:") === 0) { return raw.slice(5); }
				if (raw.indexOf("b64:") === 0) { return decodeUtf8(base64ToBytes(raw.slice(4))); }
				return raw;
			},
			writeString: function (p, text, append) {
				var norm = normalizePath(p);
				ensureParents(norm);
				var content = String(text == null ? "" : text);
				if (append) {
					var existing = this.readString(norm);
					if (existing !== null) { content = existing + content; }
				}
				rawSet(norm, "utf8:" + content);
			},
			readBytes: function (p) {
				var norm = normalizePath(p);
				var raw = rawGet(norm);
				if (raw === null) { return null; }
				if (raw.indexOf("b64:") === 0) { return base64ToBytes(raw.slice(4)); }
				if (raw.indexOf("utf8:") === 0) { return encodeUtf8(raw.slice(5)); }
				return encodeUtf8(raw);
			},
			writeBytes: function (p, bytes, append) {
				var norm = normalizePath(p);
				ensureParents(norm);
				var src = unwrapArray(bytes) || new Uint8Array(0);
				var u8 = new Uint8Array(src.length);
				for (var i = 0; i < src.length; i++) { u8[i] = src[i] & 0xff; }
				if (append) {
					var prev = this.readBytes(norm);
					if (prev && prev.length) {
						var merged = new Uint8Array(prev.length + u8.length);
						merged.set(prev, 0);
						merged.set(u8, prev.length);
						u8 = merged;
					}
				}
				rawSet(norm, "b64:" + bytesToBase64(u8));
			},
			deleteEntry: function (p) {
				var norm = normalizePath(p);
				if (rawGet(norm) !== null) {
					rawRemove(norm);
					return true;
				}
				var dirs = loadDirs();
				if (dirs[norm] && norm !== "/") {
					delete dirs[norm];
					saveDirs(dirs);
					return true;
				}
				return false;
			},
			list: function (dirPath) {
				var norm = normalizePath(dirPath);
				var prefix = norm === "/" ? "/" : norm + "/";
				var seen = Object.create(null);
				var allPaths = Object.keys(memFiles).concat(Object.keys(loadDirs()));
				if (lsAvailable) {
					try {
						for (var i = 0; i < root.localStorage.length; i++) {
							var k = root.localStorage.key(i);
							if (k && k.indexOf(FS_PREFIX) === 0 && k !== FS_DIRS_KEY) {
								allPaths.push(k.slice(FS_PREFIX.length));
							}
						}
					} catch (e) {}
				}
				for (var j = 0; j < allPaths.length; j++) {
					var ap = allPaths[j];
					if (ap.indexOf(prefix) === 0 && ap.length > prefix.length) {
						var rest = ap.slice(prefix.length);
						var slash = rest.indexOf("/");
						var child = slash >= 0 ? rest.slice(0, slash) : rest;
						if (child) { seen[child] = true; }
					}
				}
				return Object.keys(seen).sort();
			}
		};
	}

	var VFS = createVirtualFs();

	var GLFW_KEYS = {
		GLFW_RELEASE: 0, GLFW_PRESS: 1, GLFW_REPEAT: 2,
		GLFW_MOD_SHIFT: 1, GLFW_MOD_CONTROL: 2, GLFW_MOD_ALT: 4, GLFW_MOD_SUPER: 8,
		GLFW_MOD_CAPS_LOCK: 16, GLFW_MOD_NUM_LOCK: 32,
		GLFW_MOUSE_BUTTON_1: 0, GLFW_MOUSE_BUTTON_2: 1, GLFW_MOUSE_BUTTON_3: 2,
		GLFW_MOUSE_BUTTON_4: 3, GLFW_MOUSE_BUTTON_5: 4, GLFW_MOUSE_BUTTON_6: 5,
		GLFW_MOUSE_BUTTON_7: 6, GLFW_MOUSE_BUTTON_8: 7,
		GLFW_MOUSE_BUTTON_LEFT: 0, GLFW_MOUSE_BUTTON_RIGHT: 1, GLFW_MOUSE_BUTTON_MIDDLE: 2,
		GLFW_KEY_UNKNOWN: -1,
		GLFW_KEY_SPACE: 32, GLFW_KEY_APOSTROPHE: 39, GLFW_KEY_COMMA: 44,
		GLFW_KEY_MINUS: 45, GLFW_KEY_PERIOD: 46, GLFW_KEY_SLASH: 47,
		GLFW_KEY_0: 48, GLFW_KEY_1: 49, GLFW_KEY_2: 50, GLFW_KEY_3: 51, GLFW_KEY_4: 52,
		GLFW_KEY_5: 53, GLFW_KEY_6: 54, GLFW_KEY_7: 55, GLFW_KEY_8: 56, GLFW_KEY_9: 57,
		GLFW_KEY_SEMICOLON: 59, GLFW_KEY_EQUAL: 61,
		GLFW_KEY_A: 65, GLFW_KEY_B: 66, GLFW_KEY_C: 67, GLFW_KEY_D: 68, GLFW_KEY_E: 69,
		GLFW_KEY_F: 70, GLFW_KEY_G: 71, GLFW_KEY_H: 72, GLFW_KEY_I: 73, GLFW_KEY_J: 74,
		GLFW_KEY_K: 75, GLFW_KEY_L: 76, GLFW_KEY_M: 77, GLFW_KEY_N: 78, GLFW_KEY_O: 79,
		GLFW_KEY_P: 80, GLFW_KEY_Q: 81, GLFW_KEY_R: 82, GLFW_KEY_S: 83, GLFW_KEY_T: 84,
		GLFW_KEY_U: 85, GLFW_KEY_V: 86, GLFW_KEY_W: 87, GLFW_KEY_X: 88, GLFW_KEY_Y: 89,
		GLFW_KEY_Z: 90,
		GLFW_KEY_LEFT_BRACKET: 91, GLFW_KEY_BACKSLASH: 92, GLFW_KEY_RIGHT_BRACKET: 93,
		GLFW_KEY_GRAVE_ACCENT: 96, GLFW_KEY_WORLD_1: 161, GLFW_KEY_WORLD_2: 162,
		GLFW_KEY_ESCAPE: 256, GLFW_KEY_ENTER: 257, GLFW_KEY_TAB: 258,
		GLFW_KEY_BACKSPACE: 259, GLFW_KEY_INSERT: 260, GLFW_KEY_DELETE: 261,
		GLFW_KEY_RIGHT: 262, GLFW_KEY_LEFT: 263, GLFW_KEY_DOWN: 264, GLFW_KEY_UP: 265,
		GLFW_KEY_PAGE_UP: 266, GLFW_KEY_PAGE_DOWN: 267, GLFW_KEY_HOME: 268, GLFW_KEY_END: 269,
		GLFW_KEY_CAPS_LOCK: 280, GLFW_KEY_SCROLL_LOCK: 281, GLFW_KEY_NUM_LOCK: 282,
		GLFW_KEY_PRINT_SCREEN: 283, GLFW_KEY_PAUSE: 284,
		GLFW_KEY_F1: 290, GLFW_KEY_F2: 291, GLFW_KEY_F3: 292, GLFW_KEY_F4: 293,
		GLFW_KEY_F5: 294, GLFW_KEY_F6: 295, GLFW_KEY_F7: 296, GLFW_KEY_F8: 297,
		GLFW_KEY_F9: 298, GLFW_KEY_F10: 299, GLFW_KEY_F11: 300, GLFW_KEY_F12: 301,
		GLFW_KEY_F13: 302, GLFW_KEY_F14: 303, GLFW_KEY_F15: 304, GLFW_KEY_F16: 305,
		GLFW_KEY_F17: 306, GLFW_KEY_F18: 307, GLFW_KEY_F19: 308, GLFW_KEY_F20: 309,
		GLFW_KEY_F21: 310, GLFW_KEY_F22: 311, GLFW_KEY_F23: 312, GLFW_KEY_F24: 313,
		GLFW_KEY_F25: 314,
		GLFW_KEY_KP_0: 320, GLFW_KEY_KP_1: 321, GLFW_KEY_KP_2: 322, GLFW_KEY_KP_3: 323,
		GLFW_KEY_KP_4: 324, GLFW_KEY_KP_5: 325, GLFW_KEY_KP_6: 326, GLFW_KEY_KP_7: 327,
		GLFW_KEY_KP_8: 328, GLFW_KEY_KP_9: 329,
		GLFW_KEY_KP_DECIMAL: 330, GLFW_KEY_KP_DIVIDE: 331, GLFW_KEY_KP_MULTIPLY: 332,
		GLFW_KEY_KP_SUBTRACT: 333, GLFW_KEY_KP_ADD: 334, GLFW_KEY_KP_ENTER: 335,
		GLFW_KEY_KP_EQUAL: 336,
		GLFW_KEY_LEFT_SHIFT: 340, GLFW_KEY_LEFT_CONTROL: 341, GLFW_KEY_LEFT_ALT: 342,
		GLFW_KEY_LEFT_SUPER: 343, GLFW_KEY_RIGHT_SHIFT: 344, GLFW_KEY_RIGHT_CONTROL: 345,
		GLFW_KEY_RIGHT_ALT: 346, GLFW_KEY_RIGHT_SUPER: 347, GLFW_KEY_MENU: 348,
		GLFW_KEY_LAST: 348
	};

	var DOM_CODE_TO_GLFW = {
		Space: 32, Quote: 39, Comma: 44, Minus: 45, Period: 46, Slash: 47,
		Digit0: 48, Digit1: 49, Digit2: 50, Digit3: 51, Digit4: 52,
		Digit5: 53, Digit6: 54, Digit7: 55, Digit8: 56, Digit9: 57,
		Semicolon: 59, Equal: 61,
		KeyA: 65, KeyB: 66, KeyC: 67, KeyD: 68, KeyE: 69, KeyF: 70, KeyG: 71,
		KeyH: 72, KeyI: 73, KeyJ: 74, KeyK: 75, KeyL: 76, KeyM: 77, KeyN: 78,
		KeyO: 79, KeyP: 80, KeyQ: 81, KeyR: 82, KeyS: 83, KeyT: 84, KeyU: 85,
		KeyV: 86, KeyW: 87, KeyX: 88, KeyY: 89, KeyZ: 90,
		BracketLeft: 91, Backslash: 92, BracketRight: 93, Backquote: 96,
		Escape: 256, Enter: 257, Tab: 258, Backspace: 259, Insert: 260, Delete: 261,
		ArrowRight: 262, ArrowLeft: 263, ArrowDown: 264, ArrowUp: 265,
		PageUp: 266, PageDown: 267, Home: 268, End: 269,
		CapsLock: 280, ScrollLock: 281, NumLock: 282, PrintScreen: 283, Pause: 284,
		F1: 290, F2: 291, F3: 292, F4: 293, F5: 294, F6: 295, F7: 296, F8: 297,
		F9: 298, F10: 299, F11: 300, F12: 301, F13: 302, F14: 303, F15: 304, F16: 305,
		Numpad0: 320, Numpad1: 321, Numpad2: 322, Numpad3: 323, Numpad4: 324,
		Numpad5: 325, Numpad6: 326, Numpad7: 327, Numpad8: 328, Numpad9: 329,
		NumpadDecimal: 330, NumpadDivide: 331, NumpadMultiply: 332,
		NumpadSubtract: 333, NumpadAdd: 334, NumpadEnter: 335, NumpadEqual: 336,
		ShiftLeft: 340, ControlLeft: 341, AltLeft: 342, MetaLeft: 343,
		ShiftRight: 344, ControlRight: 345, AltRight: 346, MetaRight: 347,
		ContextMenu: 348
	};

	function domEventToGlfwKey(ev) {
		if (!ev) { return -1; }
		if (ev.code && Object.prototype.hasOwnProperty.call(DOM_CODE_TO_GLFW, ev.code)) {
			return DOM_CODE_TO_GLFW[ev.code];
		}
		var k = ev.key;
		if (typeof k === "string" && k.length === 1) {
			var up = k.toUpperCase().charCodeAt(0);
			if (up >= 65 && up <= 90) { return up; }
			if (up >= 48 && up <= 57) { return up; }
			if (k === " ") { return 32; }
		}
		return -1;
	}

	function domModsToGlfw(ev) {
		var m = 0;
		if (ev.shiftKey) { m |= 1; }
		if (ev.ctrlKey) { m |= 2; }
		if (ev.altKey) { m |= 4; }
		if (ev.metaKey) { m |= 8; }
		return m;
	}

	function glfwKeyName(code) {
		if (code >= 65 && code <= 90) { return "key.keyboard." + String.fromCharCode(code + 32); }
		if (code >= 48 && code <= 57) { return "key.keyboard." + String.fromCharCode(code); }
		if (code >= 290 && code <= 314) { return "key.keyboard.f" + (code - 289); }
		var names = {
			32: "space", 256: "escape", 257: "enter", 258: "tab", 259: "backspace",
			260: "insert", 261: "delete", 262: "right", 263: "left", 264: "down", 265: "up",
			340: "left.shift", 341: "left.control", 342: "left.alt", 343: "left.win",
			344: "right.shift", 345: "right.control", 346: "right.alt", 347: "right.win"
		};
		return "key.keyboard." + (names[code] || "unknown");
	}

	var TEXT_SCREEN_RE = /Chat|Edit|Anvil|Sign|Book|CommandBlock/i;

	function isTextInputActive() {
		if (typeof document === "undefined") { return false; }
		var el = document.activeElement;
		if (el) {
			var tag = (el.tagName || "").toUpperCase();
			if (tag === "INPUT" || tag === "TEXTAREA" || el.isContentEditable) { return true; }
		}
		try {
			var em = root.EaglerMods;
			var st = (em && em._liveState) || (activeBridgeCtx && activeBridgeCtx.cachedState) || null;
			if (!st && em && typeof em.getState === "function") {
				st = em.getState();
			}
			if (st && st.screen && TEXT_SCREEN_RE.test(st.screen)) {
				return true;
			}
		} catch (e) {}
		return false;
	}

	var _keyDownBits = new Uint8Array(512);
	var _keyClickCounts = new Int32Array(512);
	var _mouseDownBits = new Uint8Array(16);

	var InputState = {
		keyDownBits: _keyDownBits,
		keysDown: _keyDownBits,
		keyClickCounts: _keyClickCounts,
		mouseDownBits: _mouseDownBits,
		mouseDown: _mouseDownBits,
		registeredMappings: [],
		listenersAttached: false,
		activeRuntimes: [],
		_keyEv: { key: 0, scancode: 0, action: 0, modifiers: 0, cancelled: false },
		_mouseEv: { button: 0, action: 0, modifiers: 0, cancelled: false },
		_scrollEv: { horizontal: 0, vertical: 0, xoffset: 0, yoffset: 0, cancelled: false },
		_clickEv: { button: 0, cancelled: false },
		_turnEv: { value: 0, returnValue: undefined, cancelled: false },
		_fogEv: { fogData: null, renderDistance: 0, value: null, cancelled: false },
		_fogRes: { cancelled: false, environmentalStart: 0, environmentalEnd: 0, renderDistanceStart: 0, renderDistanceEnd: 0, skyEnd: 0, cloudEnd: 0 },
		_entityEv: { entity: null, level: null, cancelled: false },
		_soundEv: { sound: null, cancelled: false },
		_simpleEv: { cancelled: false },
		_blockEv: { pos: null, level: null, cancelled: false },
		hasInputHooks: function (hookName) {
			var rts = this.activeRuntimes;
			for (var i = 0, n = rts.length; i < n; i++) {
				if (hasRegisteredHooks(rts[i], hookName)) { return true; }
			}
			return false;
		},
		attachDomListeners: function () {
			if (this.listenersAttached || typeof window === "undefined" || typeof window.addEventListener !== "function") {
				return;
			}
			this.listenersAttached = true;
			var self = this;
			var kBits = self.keyDownBits;
			var kClicks = self.keyClickCounts;
			var mBits = self.mouseDownBits;

			window.addEventListener("keydown", function (ev) {
				var glfw = domEventToGlfwKey(ev);
				if (glfw < 0 || glfw >= 512) { return; }
				var wasDown = kBits[glfw] !== 0;
				kBits[glfw] = 1;
				if (!isTextInputActive()) {
					if (!wasDown) { kClicks[glfw] = (kClicks[glfw] + 1) | 0; }
					var mappings = self.registeredMappings;
					for (var i = 0, len = mappings.length; i < len; i++) {
						var km = mappings[i];
						if (km && km._keyType === "KEYSYM" && km._keyCode === glfw) {
							km._down = true;
							if (!wasDown) { km._clickCount = (km._clickCount + 1) | 0; }
						}
					}
				}
				if (!root.__mcWebModsDrivesKey && self.hasInputHooks("key")) {
					var kev = self._keyEv;
					kev.key = glfw;
					kev.scancode = 0;
					kev.action = ev.repeat ? 2 : 1;
					kev.modifiers = domModsToGlfw(ev);
					kev.cancelled = false;
					self.fireInputHook("key", kev);
					if (kev.cancelled) {
						if (typeof ev.preventDefault === "function") { ev.preventDefault(); }
						if (typeof ev.stopImmediatePropagation === "function") { ev.stopImmediatePropagation(); }
					}
				}
			}, true);

			window.addEventListener("keyup", function (ev) {
				var glfw = domEventToGlfwKey(ev);
				if (glfw < 0 || glfw >= 512) { return; }
				kBits[glfw] = 0;
				var mappings = self.registeredMappings;
				for (var i = 0, len = mappings.length; i < len; i++) {
					var km = mappings[i];
					if (km && km._keyType === "KEYSYM" && km._keyCode === glfw) {
						km._down = false;
					}
				}
				if (!root.__mcWebModsDrivesKey && self.hasInputHooks("key")) {
					var kev = self._keyEv;
					kev.key = glfw;
					kev.scancode = 0;
					kev.action = 0;
					kev.modifiers = domModsToGlfw(ev);
					kev.cancelled = false;
					self.fireInputHook("key", kev);
					if (kev.cancelled) {
						if (typeof ev.preventDefault === "function") { ev.preventDefault(); }
						if (typeof ev.stopImmediatePropagation === "function") { ev.stopImmediatePropagation(); }
					}
				}
			}, true);

			window.addEventListener("mousedown", function (ev) {
				var rawBtn = ev.button | 0;
				var btn = rawBtn === 1 ? 2 : (rawBtn === 2 ? 1 : rawBtn);
				if (btn < 0 || btn >= 16) { return; }
				var wasDown = mBits[btn] !== 0;
				mBits[btn] = 1;
				if (!isTextInputActive()) {
					var mappings = self.registeredMappings;
					for (var i = 0, len = mappings.length; i < len; i++) {
						var km = mappings[i];
						if (km && km._keyType === "MOUSE" && km._keyCode === btn) {
							km._down = true;
							if (!wasDown) { km._clickCount = (km._clickCount + 1) | 0; }
						}
					}
				}
				if (!root.__mcWebModsDrivesMouse && self.hasInputHooks("mouse")) {
					var mev = self._mouseEv;
					mev.button = btn;
					mev.action = 1;
					mev.modifiers = domModsToGlfw(ev);
					mev.cancelled = false;
					self.fireInputHook("mouse", mev);
				}
				if (!root.__mcWebModsDrivesMouse && typeof document !== "undefined" && document.pointerLockElement) {
					if (btn === 0 && self.hasInputHooks("clientLeftClick")) {
						self.fireInputHook("clientLeftClick", { button: 0, cancelled: false });
					} else if (btn === 1 && self.hasInputHooks("clientRightClick")) {
						self.fireInputHook("clientRightClick", { button: 1, cancelled: false });
					}
				}
			}, true);

			window.addEventListener("mouseup", function (ev) {
				var rawBtn = ev.button | 0;
				var btn = rawBtn === 1 ? 2 : (rawBtn === 2 ? 1 : rawBtn);
				if (btn < 0 || btn >= 16) { return; }
				mBits[btn] = 0;
				var mappings = self.registeredMappings;
				for (var i = 0, len = mappings.length; i < len; i++) {
					var km = mappings[i];
					if (km && km._keyType === "MOUSE" && km._keyCode === btn) {
						km._down = false;
					}
				}
				if (!root.__mcWebModsDrivesMouse && self.hasInputHooks("mouse")) {
					var mev = self._mouseEv;
					mev.button = btn;
					mev.action = 0;
					mev.modifiers = domModsToGlfw(ev);
					mev.cancelled = false;
					self.fireInputHook("mouse", mev);
				}
			}, true);

			window.addEventListener("wheel", function (ev) {
				if (root.__mcWebModsDrivesMouse || !self.hasInputHooks("scroll")) { return; }
				var dx = -(ev.deltaX || 0) / 100;
				var dy = -(ev.deltaY || 0) / 100;
				var sev = self._scrollEv;
				sev.horizontal = dx;
				sev.vertical = dy;
				sev.xoffset = dx;
				sev.yoffset = dy;
				sev.cancelled = false;
				self.fireInputHook("scroll", sev);
			}, { passive: true, capture: true });

			window.addEventListener("blur", function () {
				kBits.fill(0);
				mBits.fill(0);
				var mappings = self.registeredMappings;
				for (var i = 0, len = mappings.length; i < len; i++) {
					if (mappings[i]) { mappings[i]._down = false; }
				}
			});
		},
		fireInputHook: function (hookName, payload) {
			var rts = this.activeRuntimes;
			for (var i = 0, len = rts.length; i < len; i++) {
				fireHooks(rts[i], hookName, payload);
			}
		}
	};

	var activeBridgeCtx = null;

	function formatHookError(e) {
		if (!e) { return String(e); }
		if (e.__cls) { return e.__cls + (e.detailMessage ? ": " + e.detailMessage : ""); }
		if (e.message) { return String(e.message); }
		return String(e);
	}

	function makeJavaList(ctx, items) {
		var arr = items ? items.slice() : [];
		return ctx.makeObj("java/util/ArrayList", { _arr: arr, _items: arr });
	}

	function makeJavaMap(ctx) {
		return ctx.makeObj("java/util/HashMap", { _entries: [] });
	}

	function logHookErrorOnce(ctx, hookName, modId, e) {
		if (!ctx._loggedHookErrors) { ctx._loggedHookErrors = Object.create(null); }
		var key = String(modId || "") + "|" + String(hookName || "") + "|" + formatHookError(e);
		if (ctx._loggedHookErrors[key]) { return; }
		ctx._loggedHookErrors[key] = true;
		if (typeof console !== "undefined" && console.warn) {
			console.warn("[jvm-bridge] hook skipped (" + (modId ? modId + ":" : "") + hookName + "): " + formatHookError(e));
		}
	}

	function fireHooks(ctx, hookName, payload) {
		if (!ctx) { return payload; }
		var rt = ctx.rt;
		if (rt) {
			// Zero-allocation fast path directly over translator runtime's hooks Map
			if (rt.hooks && typeof rt.hooks.get === "function") {
				var rList = rt.hooks.get(hookName);
				if (rList && rList.length > 0) {
					for (var ri = 0; ri < rList.length; ri++) {
						var rEntry = rList[ri];
						if (!rEntry) { continue; }
						try { rEntry.fn(payload, rt); } catch (e) { logHookErrorOnce(ctx, hookName, rEntry.modId, e); }
					}
				}
				return payload;
			}
			if (typeof rt.dispatchHook === "function") {
				try { rt.dispatchHook(hookName, payload); } catch (e) { logHookErrorOnce(ctx, hookName, "", e); }
				return payload;
			}
			if (typeof rt.emitHook === "function") {
				try { rt.emitHook(hookName, payload); } catch (e) { logHookErrorOnce(ctx, hookName, "", e); }
				return payload;
			}
		}
		var list = ctx.localHooks[hookName];
		if (list && list.length > 0) {
			for (var i = 0; i < list.length; i++) {
				var entry = list[i];
				if (!entry) { continue; }
				try { entry.fn(payload); } catch (e) { logHookErrorOnce(ctx, hookName, entry.modId, e); }
			}
		}
		return payload;
	}

	function hasRegisteredHooks(ctx, hookName) {
		if (!ctx) { return false; }
		var localList = ctx.localHooks[hookName];
		if (localList && localList.length > 0) { return true; }
		var rt = ctx.rt;
		if (!rt) { return false; }
		if (rt.hooks) {
			if (typeof rt.hooks.get === "function") {
				var mList = rt.hooks.get(hookName);
				return !!(mList && mList.length > 0);
			}
			var oList = rt.hooks[hookName];
			return !!(oList && oList.length > 0);
		}
		if (typeof rt.hasHooks === "function" && rt.hasHooks(hookName)) { return true; }
		return false;
	}

	function registerHookOn(ctx, modId, hookName, fn) {
		var rt = ctx.rt;
		var ownerId = modId || (rt && rt.currentModId) || "__bridge__";
		ctx._hookEpoch = ((ctx._hookEpoch | 0) + 1) | 0;
		if (rt && typeof rt.registerHook === "function") {
			var unreg = rt.registerHook(ownerId, hookName, fn);
			return function () {
				ctx._hookEpoch = ((ctx._hookEpoch | 0) + 1) | 0;
				if (typeof unreg === "function") { unreg(); }
			};
		}
		if (!ctx.localHooks[hookName]) { ctx.localHooks[hookName] = []; }
		var entry = { modId: ownerId, fn: fn };
		ctx.localHooks[hookName].push(entry);
		return function () {
			ctx._hookEpoch = ((ctx._hookEpoch | 0) + 1) | 0;
			var arr = ctx.localHooks[hookName];
			if (!arr) { return; }
			var idx = arr.indexOf(entry);
			if (idx >= 0) { arr.splice(idx, 1); }
		};
	}

	function addOverloads(map, fn, keys) {
		for (var i = 0; i < keys.length; i++) {
			map[keys[i]] = fn;
		}
	}

	function removeDenseByModId(fns, modIds, rawList, targetModId) {
		var w = 0;
		for (var i = 0, len = modIds.length; i < len; i++) {
			if (modIds[i] !== targetModId) {
				if (w !== i) {
					fns[w] = fns[i];
					modIds[w] = modIds[i];
					if (rawList) { rawList[w] = rawList[i]; }
				}
				w++;
			}
		}
		fns.length = w;
		modIds.length = w;
		if (rawList) { rawList.length = w; }
	}

	function buildBridgeContext(rt) {
		var fallbackState = {
			fps: 60, frame: 0, tick: 0, inWorld: false, paused: false,
			screen: null, screenTitle: "", username: "Player", profile: "vanilla",
			renderDistance: 8, fov: 70, gamma: 0.5, player: null, world: null
		};
		var ctx = {
			rt: rt,
			longMode: detectLongMode(rt),
			nativeDefs: Object.create(null),
			nativeProtos: Object.create(null),
			classObjects: Object.create(null),
			aliases: Object.create(null),
			localHooks: Object.create(null),
			_fallbackState: fallbackState,
			cachedState: null,
			_cachedState: null,
			cachedStateSeq: -1,
			cachedStateTime: 0,
			statePulseId: 0,
			cachedPulseId: -1,
			dispatchDepth: 0,
			lastTickNumber: -1,
			lastFrameNumber: -1,
			lastTickTimeMs: Date.now(),
			baseFov: null,
			baseGamma: null,
			fovOverrideActive: false,
			gammaOverrideActive: false,
			hudCallbacks: [],
			tickStartListeners: [],
			tickEndListeners: [],
			worldTickStartListeners: [],
			worldTickEndListeners: [],
			// Flat dense pre-resolved Fabric listener arrays (zero slice/iterator alloc per tick/frame)
			_tickStartFns: [],
			_tickStartModIds: [],
			_tickEndFns: [],
			_tickEndModIds: [],
			_worldTickStartFns: [],
			_worldTickStartModIds: [],
			_worldTickEndFns: [],
			_worldTickEndModIds: [],
			_hudRenderFns: [],
			_hudRenderModIds: [],
			_unregTickStartHook: null,
			_unregTickEndHook: null,
			_unregHudHook: null,
			_unregCmdHook: null,
			_bridgedWeaveRollbacks: Object.create(null),
			deferredMixins: [],
			_modContainerCache: null,
			_modContainerCacheKey: "",
			_hookEpoch: 0,
			commandDispatcher: null,
			minecraftSingleton: null,
			fabricLoaderSingleton: null,
			fabricObjectShare: null,
			overlayCanvas: null,
			overlayCtx: null,
			guiGraphicsSingleton: null,
			poseStackSingleton: null,
			cameraSingleton: null,
			deltaTrackerSingleton: null,
			fontSingleton: null,
			windowSingleton: null,
			optionsSingleton: null,
			guiSingleton: null,
			chatComponentSingleton: null,
			playerSingleton: null,
			foodDataSingleton: null,
			levelSingleton: null,
			emptyItemStack: null,
			_vec3Scratch: null,
			_compProto: null,
			_vec3Proto: null,
			_bpProto: null,
			_idProto: null,
			_dimKeyCache: Object.create(null),
			_cachedScreenName: null,
			_cachedScreenTitle: null,
			_cachedScreenW: -1,
			_cachedScreenH: -1,
			_cachedScreenObj: null,
			_cachedUuidName: null,
			_cachedUuidObj: null,
			_cachedUuidStr: null,
			// Reusable depth-2 Mixin CallbackInfo / CallbackInfoReturnable pools
			_ciPool: null,
			_ciDepth: 0,
			_cirPool: null,
			_cirDepth: 0,
			// Reusable hot-path event payloads (zero per-tick / per-frame object alloc)
			_tickEv: { tick: 0, state: null, cancelled: false },
			_hudEv: { guiGraphics: null, deltaTracker: null, tickDelta: 0, guiWidth: 0, guiHeight: 0, guiScale: 1, state: null },
			_fovEv: { value: 70, returnValue: undefined, cancelled: false },
			_gammaEv: { value: 0.5, returnValue: undefined, cancelled: false },
			_frameRenderCtx: { rt: rt, frameInfo: null },
			// Cached window metrics + ResizeObserver layout tracking (zero per-frame getBoundingClientRect)
			_gameCanvas: null,
			_observedCanvas: null,
			_resizeObserver: null,
			_resizeListenersAttached: false,
			_metricsDirty: true,
			_metricsVersion: 0,
			_ovLayoutVersion: -1,
			_metrics: { canvas: null, fbW: 854, fbH: 480, cssW: 854, cssH: 480, left: 0, top: 0, guiScale: 2, guiWidth: 427, guiHeight: 240 },
			_overlayHandle: { canvas: null, ctx2d: null, metrics: null },
			_overlayVisible: false,
			_overlayDirty: false,
			// Double-buffered flat HUD draw command lists for 0% GPU redraw on steady frames
			_cmdCurNum: new Float64Array(256 * 7),
			_cmdCurStr: new Array(256),
			_cmdPrevNum: new Float64Array(256 * 7),
			_cmdPrevStr: new Array(256),
			_cmdCurCount: 0,
			_cmdCurHash: 0,
			_cmdPrevCount: 0,
			_cmdPrevHash: 0,
			_lastRenderW: -1,
			_lastRenderH: -1,
			_lastRenderScale: -1,
			sprintingLocal: null,
			yawLocal: null,
			pitchLocal: null,
			bobViewLocal: true,
			hideGuiLocal: false,
			pumpInstalled: false,
			sysProps: {
				"os.name": "Linux",
				"os.arch": "wasm",
				"os.version": "6.0",
				"java.version": "21.0.0",
				"java.vm.name": "minecraft-web In-Browser JVM",
				"java.vendor": "minecraft-web",
				"user.dir": "/",
				"user.home": "/",
				"user.name": "Player",
				"file.separator": "/",
				"path.separator": ":",
				"line.separator": "\n"
			}
		};

		ctx.removeModListeners = function (modId) {
			var mid = String(modId || "");
			if (!mid) { return; }
			ctx._modContainerCache = null;
			ctx._modContainerCacheKey = "";
			removeDenseByModId(ctx._tickStartFns, ctx._tickStartModIds, ctx.tickStartListeners, mid);
			removeDenseByModId(ctx._tickEndFns, ctx._tickEndModIds, ctx.tickEndListeners, mid);
			removeDenseByModId(ctx._worldTickStartFns, ctx._worldTickStartModIds, ctx.worldTickStartListeners, mid);
			removeDenseByModId(ctx._worldTickEndFns, ctx._worldTickEndModIds, ctx.worldTickEndListeners, mid);
			removeDenseByModId(ctx._hudRenderFns, ctx._hudRenderModIds, ctx.hudCallbacks, mid);
			if (ctx._tickStartFns.length === 0 && ctx._worldTickStartFns.length === 0 && ctx._unregTickStartHook) {
				ctx._unregTickStartHook();
				ctx._unregTickStartHook = null;
			}
			if (ctx._tickEndFns.length === 0 && ctx._worldTickEndFns.length === 0 && ctx._unregTickEndHook) {
				ctx._unregTickEndHook();
				ctx._unregTickEndHook = null;
			}
			if (ctx._hudRenderFns.length === 0 && ctx._unregHudHook) {
				ctx._unregHudHook();
				ctx._unregHudHook = null;
			}
			if (ctx._clientStartedFns && ctx._clientStartedFns.length > 0) {
				for (var csi = ctx._clientStartedFns.length - 1; csi >= 0; csi--) {
					var cse = ctx._clientStartedFns[csi];
					if (cse && cse.modId === mid) { ctx._clientStartedFns.splice(csi, 1); }
				}
			}
			if ((!ctx._clientStartedFns || ctx._clientStartedFns.length === 0) && ctx._unregClientStartedHook) {
				ctx._unregClientStartedHook();
				ctx._unregClientStartedHook = null;
			}
			// Strip listeners registered by this mod and remove custom Event instances owned by this mod
			if (ctx._fabricEvents && ctx._fabricEvents.length > 0) {
				for (var fei = ctx._fabricEvents.length - 1; fei >= 0; fei--) {
					var fev = ctx._fabricEvents[fei];
					if (fev && fev._ownerModId === mid) {
						if (fev._listeners) { fev._listeners.length = 0; }
						if (fev._fastListeners) { fev._fastListeners.length = 0; }
						if (fev._listenerModIds) { fev._listenerModIds.length = 0; }
						fev._cachedInvoker = null;
						fev._onRegister = null;
						fev._invokerFactory = null;
						ctx._fabricEvents.splice(fei, 1);
						continue;
					}
					var fMods = fev && fev._listenerModIds;
					if (!fMods || fMods.length === 0) { continue; }
					var fChanged = false;
					for (var fli = fMods.length - 1; fli >= 0; fli--) {
						if (fMods[fli] === mid) {
							fMods.splice(fli, 1);
							if (fev._listeners && fli < fev._listeners.length) { fev._listeners.splice(fli, 1); }
							if (fev._fastListeners && fli < fev._fastListeners.length) { fev._fastListeners.splice(fli, 1); }
							fChanged = true;
						}
					}
					if (fChanged) { fev._cachedInvoker = null; }
				}
			}
			// Clean up key mappings registered by this mod so reloads don't accumulate mappings
			for (var ki = InputState.registeredMappings.length - 1; ki >= 0; ki--) {
				var km = InputState.registeredMappings[ki];
				if (km && km._modId === mid) { InputState.registeredMappings.splice(ki, 1); }
			}
			// Clean up Brigadier commands registered by this mod
			if (ctx.commandDispatcher && Array.isArray(ctx.commandDispatcher._roots)) {
				var roots = ctx.commandDispatcher._roots;
				for (var ci = roots.length - 1; ci >= 0; ci--) {
					if (roots[ci] && roots[ci]._modId === mid) { roots.splice(ci, 1); }
				}
				if (roots.length === 0 && ctx._unregCmdHook) {
					ctx._unregCmdHook();
					ctx._unregCmdHook = null;
				}
			}
			// Roll back any Tier-3 bridged-method weaves, duck interfaces/methods, and @Accessor/@Invoker patches
			if (ctx._bridgedWeaveRollbacks && ctx._bridgedWeaveRollbacks[mid]) {
				var rbs = ctx._bridgedWeaveRollbacks[mid];
				var rtRb = ctx.rt;
				var prevRbDefer = !!(rtRb && rtRb._deferInvalidate);
				if (rtRb && typeof rtRb === "object") { rtRb._deferInvalidate = true; }
				try {
					for (var rbi = rbs.length - 1; rbi >= 0; rbi--) {
						try { rbs[rbi](); } catch (eRb) {}
					}
				} finally {
					if (rtRb && typeof rtRb === "object") {
						rtRb._deferInvalidate = prevRbDefer;
						if (!prevRbDefer && typeof rtRb._invalidateCaches === "function") {
							rtRb._invalidateCaches();
						}
					}
				}
				delete ctx._bridgedWeaveRollbacks[mid];
			}
			// Remove pending deferred cross-mod mixins owned by this mod
			if (Array.isArray(ctx.deferredMixins)) {
				for (var dli = ctx.deferredMixins.length - 1; dli >= 0; dli--) {
					if (ctx.deferredMixins[dli] && ctx.deferredMixins[dli].modId === mid) {
						ctx.deferredMixins.splice(dli, 1);
					}
				}
			}
			// Prune per-mod error dedupe, invoked custom entrypoints, and mod-owned registries/conditions
			if (ctx._loggedHookErrors) {
				var errPfx = mid + "|";
				var errKs = Object.keys(ctx._loggedHookErrors);
				for (var ei = 0; ei < errKs.length; ei++) {
					if (errKs[ei].indexOf(errPfx) === 0) { delete ctx._loggedHookErrors[errKs[ei]]; }
				}
			}
			if (ctx._invokedCustomEntrypoints) {
				var epNeedle = "|" + mid + "|";
				var epKs = Object.keys(ctx._invokedCustomEntrypoints);
				for (var epi = 0; epi < epKs.length; epi++) {
					if (epKs[epi].indexOf(epNeedle) >= 0) { delete ctx._invokedCustomEntrypoints[epKs[epi]]; }
				}
			}
			var regTables = [ctx._dynamicRegistries, ctx._customRegistries, ctx._resourceConditions];
			for (var rti = 0; rti < regTables.length; rti++) {
				var rtMap = regTables[rti];
				if (!rtMap) { continue; }
				var rtKs = Object.keys(rtMap);
				for (var rki = 0; rki < rtKs.length; rki++) {
					var rVal = rtMap[rtKs[rki]];
					if (rVal && rVal._modId === mid) { delete rtMap[rtKs[rki]]; }
				}
			}
			// Also clean localHooks if fallback registry was used
			var hkKeys = Object.keys(ctx.localHooks);
			for (var hi = 0; hi < hkKeys.length; hi++) {
				var hl = ctx.localHooks[hkKeys[hi]];
				if (!hl) { continue; }
				for (var j = hl.length - 1; j >= 0; j--) {
					if (hl[j] && hl[j].modId === mid) { hl.splice(j, 1); }
				}
			}
			ctx._hookEpoch = (ctx._hookEpoch + 1) | 0;
		};

		ctx.regClass = function (name, spec) {
			var methods = Object.create(null);
			var staticMethods = spec.staticMethods ? Object.create(null) : null;
			var boolBareNames = null;
			var nonBoolBareNames = null;

			function collect(src, dst) {
				if (!src) { return; }
				var ks = Object.keys(src);
				for (var i = 0; i < ks.length; i++) {
					var k = ks[i];
					var fn = src[k];
					var pIdx = typeof fn === "function" ? k.indexOf("(") : -1;
					if (pIdx > 0) {
						var bName = k.slice(0, pIdx);
						if (k.length > 2 && k.charCodeAt(k.length - 1) === 90 && k.charCodeAt(k.length - 2) === 41) {
							if (!boolBareNames) { boolBareNames = Object.create(null); }
							boolBareNames[bName] = true;
							dst[k] = wrapJvmBoolFn(fn);
						} else {
							if (!nonBoolBareNames) { nonBoolBareNames = Object.create(null); }
							nonBoolBareNames[bName] = true;
							dst[k] = fn;
						}
					} else {
						dst[k] = fn;
					}
				}
			}
			collect(spec.methods, methods);
			if (staticMethods) {
				collect(spec.staticMethods, staticMethods);
			}

			// Also coerce bare-name boolean methods to 1/0 for JVM IFEQ/IFNE compatibility
			// (only when all descriptor overloads of that bare name return boolean)
			if (boolBareNames) {
				var mKeys = Object.keys(methods);
				for (var bi = 0; bi < mKeys.length; bi++) {
					var mk = mKeys[bi];
					if (mk.indexOf("(") < 0 && boolBareNames[mk] && !(nonBoolBareNames && nonBoolBareNames[mk]) && typeof methods[mk] === "function") {
						methods[mk] = wrapJvmBoolFn(methods[mk]);
					}
				}
			}
			if (staticMethods) {
				var sKeys = Object.keys(staticMethods);
				for (var si = 0; si < sKeys.length; si++) {
					var sk = sKeys[si];
					if (boolBareNames && sk.indexOf("(") < 0 && boolBareNames[sk] && !(nonBoolBareNames && nonBoolBareNames[sk]) && typeof staticMethods[sk] === "function") {
						staticMethods[sk] = wrapJvmBoolFn(staticMethods[sk]);
					}
					if (!(sk in methods)) { methods[sk] = staticMethods[sk]; }
				}
			}

			var superName = spec.superName !== undefined ? spec.superName : (name === "java/lang/Object" ? null : "java/lang/Object");
			var staticFieldMap = spec.staticFields || spec.statics || {};
			var def = {
				name: name,
				superName: superName,
				interfaces: spec.interfaces || [],
				isInterface: !!spec.isInterface,
				statics: staticFieldMap,
				staticFields: staticFieldMap,
				fields: spec.fields || {},
				methods: methods,
				_ownMethods: true,
				staticMethods: staticMethods || {},
				ctor: spec.ctor || spec.construct || null,
				construct: spec.construct || spec.ctor || null
			};
			ctx.nativeDefs[name] = def;
			if (rt && typeof rt.registerNativeClass === "function") {
				rt.registerNativeClass(name, def);
			}
			return def;
		};

		ctx.setStaticField = function (className, fieldName, value) {
			var def = ctx.nativeDefs[className];
			if (def) {
				def.statics[fieldName] = value;
				def.staticFields[fieldName] = value;
			}
			if (rt) {
				var existing = rt.nativeClasses && rt.nativeClasses.get(className);
				if (existing && existing.staticFields) {
					existing.staticFields[fieldName] = value;
					if (className === "java/lang/Boolean") {
						if (fieldName === "TRUE") { rt._boolTrue = value; }
						else if (fieldName === "FALSE") { rt._boolFalse = value; }
					}
					return;
				}
				if (typeof rt.registerNativeClass === "function") {
					var patch = {};
					patch[fieldName] = value;
					rt.registerNativeClass(className, { staticFields: patch });
				}
			}
		};

		ctx.setDynamicStaticFields = function (className, factoryFn, seedObj, protectSeed) {
			var backing = Object.create(null);
			var seededKeys = Object.create(null);
			if (seedObj) {
				var sks = Object.keys(seedObj);
				for (var i = 0; i < sks.length; i++) {
					backing[sks[i]] = seedObj[sks[i]];
					seededKeys[sks[i]] = true;
				}
			}
			var proxy = typeof Proxy !== "undefined" ? new Proxy(backing, {
				get: function (target, prop) {
					if (typeof prop === "symbol") { return target[prop]; }
					if (!Object.prototype.hasOwnProperty.call(target, prop)) {
						target[prop] = factoryFn(prop);
					}
					return target[prop];
				},
				has: function (target, prop) {
					return typeof prop === "string";
				},
				getOwnPropertyDescriptor: function (target, prop) {
					if (typeof prop === "symbol") { return Object.getOwnPropertyDescriptor(target, prop); }
					if (!Object.prototype.hasOwnProperty.call(target, prop)) {
						target[prop] = factoryFn(prop);
					}
					return { configurable: true, enumerable: true, writable: true, value: target[prop] };
				},
				defineProperty: function (target, prop, descriptor) {
					if (protectSeed && typeof prop === "string" && seededKeys[prop] &&
						descriptor && "value" in descriptor && descriptor.value &&
						descriptor.value.__cls === "net/minecraft/core/DefaultedRegistry" &&
						target[prop] && target[prop].__cls === "net/minecraft/core/DefaultedMappedRegistry") {
						return true;
					}
					if (descriptor && "value" in descriptor) {
						target[prop] = descriptor.value;
						return true;
					}
					return Reflect.defineProperty(target, prop, descriptor);
				},
				set: function (target, prop, value) {
					if (protectSeed && typeof prop === "string" && seededKeys[prop] &&
						value && value.__cls === "net/minecraft/core/DefaultedRegistry" &&
						target[prop] && target[prop].__cls === "net/minecraft/core/DefaultedMappedRegistry") {
						return true;
					}
					target[prop] = value;
					return true;
				}
			}) : backing;
			var def = ctx.nativeDefs[className];
			if (def) {
				def.statics = proxy;
				def.staticFields = proxy;
			}
			if (rt && rt.nativeClasses && typeof rt.nativeClasses.get === "function") {
				var nc = rt.nativeClasses.get(className);
				if (nc) { nc.staticFields = proxy; }
			}
			return proxy;
		};

		ctx.getProto = function (className) {
			var resolved = ctx.aliases[className] || className;
			if (ctx.nativeProtos[resolved]) { return ctx.nativeProtos[resolved]; }
			var def = ctx.nativeDefs[resolved];
			if (!def) { return Object.prototype; }
			var parentProto = def.superName ? ctx.getProto(def.superName) : Object.prototype;
			var proto = Object.create(parentProto);
			var mk = Object.keys(def.methods);
			for (var i = 0; i < mk.length; i++) {
				var k = mk[i];
				if (k !== "<init>" && k.indexOf("(") < 0) {
					proto[k] = def.methods[k];
				}
			}
			ctx.nativeProtos[resolved] = proto;
			return proto;
		};

		ctx.makeObj = function (className, props) {
			var resolved = ctx.aliases[className] || className;
			var obj = Object.create(ctx.getProto(resolved));
			obj.__cls = resolved;
			obj.__class = resolved;
			obj.$class = resolved;
			if (props) {
				for (var k in props) {
					obj[k] = props[k];
				}
			}
			return obj;
		};
		ctx.makeObjWithGetters = function (className, props) {
			var obj = ctx.makeObj(className, null);
			if (props) {
				var keys = Object.keys(props);
				for (var i = 0; i < keys.length; i++) {
					var k = keys[i];
					var pd = Object.getOwnPropertyDescriptor(props, k);
					if (pd && (pd.get || pd.set)) {
						Object.defineProperty(obj, k, pd);
					} else {
						obj[k] = props[k];
					}
				}
			}
			return obj;
		};

		ctx.getClassObj = function (internalName) {
			var clean = String(internalName || "java/lang/Object").replace(/\./g, "/");
			if (ctx.aliases[clean]) { clean = ctx.aliases[clean]; }
			if (rt && typeof rt.getClassObject === "function") {
				var rObj = rt.getClassObject(clean);
				if (rObj && !rObj._name) { rObj._name = clean; }
				return rObj;
			}
			if (!ctx.classObjects[clean]) {
				ctx.classObjects[clean] = ctx.makeObj("java/lang/Class", { _name: clean, _internalName: clean });
			}
			return ctx.classObjects[clean];
		};

		ctx.regAlias = function (from, to) {
			ctx.aliases[from] = to;
			if (rt && typeof rt.registerAlias === "function") {
				rt.registerAlias(from, to);
			}
		};

		ctx.regMemberAlias = function (owner, from, to) {
			if (rt && typeof rt.registerMemberAlias === "function") {
				rt.registerMemberAlias(owner, from, to);
			}
			// Also attach directly onto native class def so JS/fallback lookup resolves cleanly
			var def = ctx.nativeDefs[owner];
			if (def) {
				if (def.methods[to] && !def.methods[from]) { def.methods[from] = def.methods[to]; }
				if (def.staticMethods[to] && !def.staticMethods[from]) { def.staticMethods[from] = def.staticMethods[to]; }
			}
		};

		// Zero-JSON per-frame state cache refresh (called ONCE at start of tickStart & hudRender)
		ctx.refreshStateCache = function (passedState, frameSeq) {
			ctx.statePulseId = (ctx.statePulseId + 1) | 0;
			var em = root.EaglerMods;
			// 1. Direct zero-JSON / zero-WASM live state object when exposed by WebMods.java
			if (em && em._liveState && typeof em._liveState === "object") {
				ctx.cachedState = em._liveState;
				ctx._cachedState = em._liveState;
				ctx.cachedPulseId = ctx.statePulseId;
				if (typeof em._liveState.frameSeq === "number") {
					ctx.cachedStateSeq = em._liveState.frameSeq;
				} else if (typeof em.frameSeq === "number") {
					ctx.cachedStateSeq = em.frameSeq;
				} else if (typeof frameSeq === "number" && frameSeq >= 0) {
					ctx.cachedStateSeq = frameSeq;
				}
				return ctx.cachedState;
			}
			// 2. Direct state object passed by tick/frame pump
			if (passedState && typeof passedState === "object") {
				ctx.cachedState = passedState;
				ctx._cachedState = passedState;
				ctx.cachedPulseId = ctx.statePulseId;
				if (typeof frameSeq === "number" && frameSeq >= 0) {
					ctx.cachedStateSeq = frameSeq;
				}
				ctx.cachedStateTime = Date.now();
				return ctx.cachedState;
			}
			// 3. Fallback to EaglerMods.getState() cached at most once per frameSeq / pulse
			var seq = (typeof frameSeq === "number" && frameSeq >= 0) ? frameSeq
				: (em && typeof em.frameSeq === "number" ? em.frameSeq : -1);
			if (seq >= 0 && seq === ctx.cachedStateSeq && ctx.cachedState !== null) {
				ctx.cachedPulseId = ctx.statePulseId;
				return ctx.cachedState;
			}
			var st = null;
			try {
				if (em && typeof em.getState === "function") {
					st = em.getState();
				}
			} catch (e) { st = null; }
			ctx.cachedState = st || ctx._fallbackState;
			ctx._cachedState = ctx.cachedState;
			ctx.cachedPulseId = ctx.statePulseId;
			if (seq >= 0) { ctx.cachedStateSeq = seq; }
			ctx.cachedStateTime = Date.now();
			return ctx.cachedState;
		};

		ctx.getGameState = function (forceRefresh) {
			if (!forceRefresh) {
				// Fast path during tick or HUD render: 0 WASM calls, 0 JSON.parse, 0 Date.now()
				if (ctx.dispatchDepth > 0 && ctx.cachedState !== null) {
					return ctx.cachedState;
				}
				var em = root.EaglerMods;
				if (em && em._liveState && typeof em._liveState === "object") {
					ctx.cachedState = em._liveState;
					ctx._cachedState = em._liveState;
					return ctx.cachedState;
				}
				if (ctx.cachedState !== null) {
					if (em && typeof em.frameSeq === "number") {
						if (em.frameSeq === ctx.cachedStateSeq) { return ctx.cachedState; }
					} else if ((Date.now() - ctx.cachedStateTime) < 12) {
						return ctx.cachedState;
					}
				}
			}
			return ctx.refreshStateCache(null, -1);
		};

		ctx.eagler = function () {
			return root.EaglerMods || null;
		};

		return ctx;
	}

	function javaStringFormat(fmt, varargs) {
		var s = toJsStr(fmt);
		var args = unwrapArray(varargs) || [];
		var autoIdx = 0;
		return s.replace(/%(?:(\d+)\$)?([-#+ 0,(<]*)(\d+)?(?:\.(\d+))?([bBhHsScCdoxXeEfgGaAtTn%])/g,
			function (match, posStr, flags, widthStr, precStr, conv) {
				if (conv === "%") { return "%"; }
				if (conv === "n") { return "\n"; }
				var idx = posStr ? (parseInt(posStr, 10) - 1) : autoIdx++;
				var val = idx < args.length ? args[idx] : null;
				var width = widthStr ? parseInt(widthStr, 10) : 0;
				var prec = precStr !== undefined ? parseInt(precStr, 10) : -1;
				var left = flags.indexOf("-") >= 0;
				var zeroPad = flags.indexOf("0") >= 0 && !left;
				var plusSign = flags.indexOf("+") >= 0;
				var spaceSign = flags.indexOf(" ") >= 0;
				var grouping = flags.indexOf(",") >= 0;
				var out = "";

				if (conv === "s" || conv === "S") {
					out = val === null || val === undefined ? "null" : toJsStr(val);
					if (prec >= 0 && out.length > prec) { out = out.slice(0, prec); }
					if (conv === "S") { out = out.toUpperCase(); }
				} else if (conv === "b" || conv === "B") {
					var bv = (val !== null && val !== undefined && val !== false && val !== 0);
					out = bv ? "true" : "false";
					if (conv === "B") { out = out.toUpperCase(); }
				} else if (conv === "c" || conv === "C") {
					out = String.fromCharCode(toCharCode(val));
					if (conv === "C") { out = out.toUpperCase(); }
				} else if (conv === "d") {
					var iv = Math.trunc(toNum(val));
					var neg = iv < 0;
					var digits = String(Math.abs(iv));
					if (grouping) { digits = digits.replace(/\B(?=(\d{3})+(?!\d))/g, ","); }
					var sign = neg ? "-" : (plusSign ? "+" : (spaceSign ? " " : ""));
					out = sign + digits;
				} else if (conv === "x" || conv === "X" || conv === "o") {
					var u = toNum(val);
					var hex = (u < 0 ? (u >>> 0) : Math.trunc(u)).toString(conv === "o" ? 8 : 16);
					out = conv === "X" ? hex.toUpperCase() : hex;
				} else if (conv === "f" || conv === "e" || conv === "E" || conv === "g" || conv === "G") {
					var fv = toNum(val);
					var p = prec >= 0 ? prec : 6;
					var negF = fv < 0;
					var absF = Math.abs(fv);
					var body;
					if (conv === "f") {
						body = absF.toFixed(p);
						if (grouping) {
							var sp = body.split(".");
							sp[0] = sp[0].replace(/\B(?=(\d{3})+(?!\d))/g, ",");
							body = sp.join(".");
						}
					} else if (conv === "e" || conv === "E") {
						body = absF.toExponential(p);
						if (conv === "E") { body = body.toUpperCase(); }
					} else {
						body = absF.toPrecision(Math.max(1, p));
						if (conv === "G") { body = body.toUpperCase(); }
					}
					var fSign = negF ? "-" : (plusSign ? "+" : (spaceSign ? " " : ""));
					out = fSign + body;
				} else if (conv === "h" || conv === "H") {
					out = val === null || val === undefined ? "null" : (getIdentityHash(val) >>> 0).toString(16);
					if (conv === "H") { out = out.toUpperCase(); }
				} else {
					out = toJsStr(val);
				}

				if (width > out.length) {
					var padLen = width - out.length;
					if (left) {
						out = out + " ".repeat(padLen);
					} else if (zeroPad && (out[0] === "-" || out[0] === "+" || out[0] === " ")) {
						out = out[0] + "0".repeat(padLen) + out.slice(1);
					} else {
						out = (zeroPad ? "0" : " ").repeat(padLen) + out;
					}
				}
				return out;
			});
	}

	function formatSlf4j(rt, msg, extraArgs) {
		var text = toJsStr(msg);
		var args = extraArgs || [];
		if (args.length === 1 && (Array.isArray(args[0]) || (args[0] && Array.isArray(args[0].data)))) {
			args = unwrapArray(args[0]);
		}
		var idx = 0;
		return text.replace(/\{\}/g, function () {
			if (idx < args.length) { return javaToString(rt, args[idx++]); }
			return "{}";
		});
	}

	function installJavaLang(ctx) {
		var rt = ctx.rt;

		// Common marker & functional interfaces
		var markerInterfaces = [
			"java/lang/CharSequence", "java/lang/Comparable", "java/lang/Iterable",
			"java/lang/AutoCloseable", "java/io/Closeable", "java/io/Flushable",
			"java/io/Serializable", "java/lang/Cloneable", "java/lang/Appendable",
			"java/lang/Runnable", "java/util/concurrent/Callable",
			"java/util/function/Consumer", "java/util/function/BiConsumer",
			"java/util/function/Function", "java/util/function/BiFunction",
			"java/util/function/Predicate", "java/util/function/BiPredicate",
			"java/util/function/Supplier", "java/util/function/UnaryOperator",
			"java/util/function/BinaryOperator", "java/util/function/IntSupplier",
			"java/util/function/BooleanSupplier", "java/util/function/DoubleSupplier",
			"java/util/function/LongSupplier", "java/util/function/ToIntFunction",
			"java/util/function/ToDoubleFunction", "java/util/function/ToLongFunction"
		];
		for (var mi = 0; mi < markerInterfaces.length; mi++) {
			ctx.regClass(markerInterfaces[mi], { isInterface: true, superName: "java/lang/Object" });
		}

		var objMethods = {};
		addOverloads(objMethods, function () {}, ["<init>", "<init>()V"]);
		addOverloads(objMethods, function () {
			if (typeof this === "string") { return this; }
			var c = getClassNameOf(this).replace(/\//g, ".");
			return c + "@" + (getIdentityHash(this) >>> 0).toString(16);
		}, ["toString", "toString()Ljava/lang/String;"]);
		addOverloads(objMethods, function (other) { return this === other; }, ["equals", "equals(Ljava/lang/Object;)Z"]);
		addOverloads(objMethods, function () { return getIdentityHash(this); }, ["hashCode", "hashCode()I"]);
		addOverloads(objMethods, function () {
			if (this && this.__lambdaSite && rt && typeof rt._getLambdaClassObject === "function") {
				return rt._getLambdaClassObject(this.__lambdaSite);
			}
			return ctx.getClassObj(getClassNameOf(this));
		}, ["getClass", "getClass()Ljava/lang/Class;"]);
		addOverloads(objMethods, function () {}, ["notify", "notify()V", "notifyAll", "notifyAll()V", "wait", "wait()V", "wait(J)V", "wait(JI)V"]);
		addOverloads(objMethods, function () {
			if (!this || typeof this !== "object") { return this; }
			if (Array.isArray(this)) {
				var arrCopy = this.slice();
				arrCopy.__cls = this.__cls;
				arrCopy.__elemType = this.__elemType;
				return arrCopy;
			}
			if (ArrayBuffer.isView(this)) {
				var viewCopy = new this.constructor(this);
				viewCopy.__cls = this.__cls;
				viewCopy.__elemType = this.__elemType;
				return viewCopy;
			}
			var copy = Object.assign(Object.create(Object.getPrototypeOf(this)), this);
			if (this.__fields) { copy.__fields = Object.assign(Object.create(null), this.__fields); }
			return copy;
		}, ["clone", "clone()Ljava/lang/Object;"]);
		ctx.regClass("java/lang/Object", { superName: null, methods: objMethods });

		// java/lang/Class is owned by translator.js (buildJavaLangClassMethods)

		var strMethods = {};
		var strStatics = {};
		function setStrVal(self, v) { self.__value = v; self._strValue = v; self.value = v; }
		strMethods["<init>()V"] = function () { setStrVal(this, ""); };
		strMethods["<init>(Ljava/lang/String;)V"] = function (s) { setStrVal(this, toJsStr(s)); };
		strMethods["<init>(Ljava/lang/StringBuilder;)V"] = function (sb) { setStrVal(this, toJsStr(sb)); };
		strMethods["<init>(Ljava/lang/StringBuffer;)V"] = function (sb) { setStrVal(this, toJsStr(sb)); };
		strMethods["<init>([C)V"] = function (chars) {
			var a = unwrapArray(chars) || [];
			var out = "";
			for (var i = 0; i < a.length; i++) { out += String.fromCharCode(a[i] & 0xffff); }
			setStrVal(this, out);
		};
		strMethods["<init>([CII)V"] = function (chars, off, count) {
			var a = unwrapArray(chars) || [];
			var o = toInt(off), n = toInt(count), out = "";
			for (var i = 0; i < n && (o + i) < a.length; i++) { out += String.fromCharCode(a[o + i] & 0xffff); }
			setStrVal(this, out);
		};
		strMethods["<init>([B)V"] = function (bytes) {
			var a = unwrapArray(bytes) || new Uint8Array(0);
			var u8 = new Uint8Array(a.length);
			for (var i = 0; i < a.length; i++) { u8[i] = a[i] & 0xff; }
			setStrVal(this, VFS.decodeUtf8(u8));
		};
		strMethods["<init>([BII)V"] = function (bytes, off, len) {
			var a = unwrapArray(bytes) || new Uint8Array(0);
			var o = toInt(off), n = toInt(len);
			var u8 = new Uint8Array(n);
			for (var i = 0; i < n && (o + i) < a.length; i++) { u8[i] = a[o + i] & 0xff; }
			setStrVal(this, VFS.decodeUtf8(u8));
		};
		strMethods["<init>([BLjava/nio/charset/Charset;)V"] = strMethods["<init>([B)V"];
		strMethods["<init>([BLjava/lang/String;)V"] = strMethods["<init>([B)V"];
		strMethods["<init>([BIILjava/nio/charset/Charset;)V"] = strMethods["<init>([BII)V"];
		strMethods["<init>"] = function (a, b, c) {
			if (arguments.length === 0) { setStrVal(this, ""); return; }
			if (isJavaString(a)) { setStrVal(this, toJsStr(a)); return; }
			var arr = unwrapArray(a);
			if (arr && (arr instanceof Int8Array || arr instanceof Uint8Array)) {
				if (arguments.length >= 3 && typeof b === "number") {
					strMethods["<init>([BII)V"].call(this, a, b, c);
				} else {
					strMethods["<init>([B)V"].call(this, a);
				}
				return;
			}
			if (arr && (arr instanceof Uint16Array || Array.isArray(arr))) {
				if (arguments.length >= 3) { strMethods["<init>([CII)V"].call(this, a, b, c); }
				else { strMethods["<init>([C)V"].call(this, a); }
				return;
			}
			setStrVal(this, toJsStr(a));
		};

		addOverloads(strMethods, function () { return toJsStr(this).length; }, ["length", "length()I"]);
		addOverloads(strMethods, function () { return toJsStr(this).length === 0; }, ["isEmpty", "isEmpty()Z"]);
		addOverloads(strMethods, function () { return toJsStr(this).trim().length === 0; }, ["isBlank", "isBlank()Z"]);
		addOverloads(strMethods, function (idx) { return toJsStr(this).charCodeAt(toInt(idx)) & 0xffff; }, ["charAt", "charAt(I)C"]);
		addOverloads(strMethods, function (idx) { return toJsStr(this).codePointAt(toInt(idx)) | 0; }, ["codePointAt", "codePointAt(I)I"]);
		addOverloads(strMethods, function (begin, end) {
			var s = toJsStr(this);
			return arguments.length >= 2 && end !== undefined ? s.substring(toInt(begin), toInt(end)) : s.substring(toInt(begin));
		}, ["substring", "substring(I)Ljava/lang/String;", "substring(II)Ljava/lang/String;", "subSequence", "subSequence(II)Ljava/lang/CharSequence;"]);
		strMethods["indexOf(I)I"] = function (ch) { return toJsStr(this).indexOf(String.fromCharCode(toCharCode(ch))); };
		strMethods["indexOf(II)I"] = function (ch, from) { return toJsStr(this).indexOf(String.fromCharCode(toCharCode(ch)), toInt(from)); };
		strMethods["indexOf(Ljava/lang/String;)I"] = function (sub) { return toJsStr(this).indexOf(toJsStr(sub)); };
		strMethods["indexOf(Ljava/lang/String;I)I"] = function (sub, from) { return toJsStr(this).indexOf(toJsStr(sub), toInt(from)); };
		strMethods["indexOf"] = function (needle, from) {
			var s = toJsStr(this);
			var target = typeof needle === "number" ? String.fromCharCode(needle & 0xffff) : toJsStr(needle);
			return arguments.length >= 2 && from !== undefined ? s.indexOf(target, toInt(from)) : s.indexOf(target);
		};
		strMethods["lastIndexOf(I)I"] = function (ch) { return toJsStr(this).lastIndexOf(String.fromCharCode(toCharCode(ch))); };
		strMethods["lastIndexOf(II)I"] = function (ch, from) { return toJsStr(this).lastIndexOf(String.fromCharCode(toCharCode(ch)), toInt(from)); };
		strMethods["lastIndexOf(Ljava/lang/String;)I"] = function (sub) { return toJsStr(this).lastIndexOf(toJsStr(sub)); };
		strMethods["lastIndexOf(Ljava/lang/String;I)I"] = function (sub, from) { return toJsStr(this).lastIndexOf(toJsStr(sub), toInt(from)); };
		strMethods["lastIndexOf"] = function (needle, from) {
			var s = toJsStr(this);
			var target = typeof needle === "number" ? String.fromCharCode(needle & 0xffff) : toJsStr(needle);
			return arguments.length >= 2 && from !== undefined ? s.lastIndexOf(target, toInt(from)) : s.lastIndexOf(target);
		};
		addOverloads(strMethods, function (seq) { return toJsStr(this).indexOf(toJsStr(seq)) >= 0; }, ["contains", "contains(Ljava/lang/CharSequence;)Z"]);
		addOverloads(strMethods, function (pref, off) {
			var s = toJsStr(this), p = toJsStr(pref);
			return arguments.length >= 2 && off !== undefined ? s.startsWith(p, toInt(off)) : s.startsWith(p);
		}, ["startsWith", "startsWith(Ljava/lang/String;)Z", "startsWith(Ljava/lang/String;I)Z"]);
		addOverloads(strMethods, function (suf) { return toJsStr(this).endsWith(toJsStr(suf)); }, ["endsWith", "endsWith(Ljava/lang/String;)Z"]);
		addOverloads(strMethods, function (other) {
			if (!isJavaString(other)) { return false; }
			return toJsStr(this) === toJsStr(other);
		}, ["equals", "equals(Ljava/lang/Object;)Z"]);
		addOverloads(strMethods, function (other) {
			if (other === null || other === undefined) { return false; }
			return toJsStr(this).toLowerCase() === toJsStr(other).toLowerCase();
		}, ["equalsIgnoreCase", "equalsIgnoreCase(Ljava/lang/String;)Z"]);
		addOverloads(strMethods, function (seq) {
			return seq !== null && seq !== undefined && toJsStr(this) === toJsStr(seq);
		}, ["contentEquals", "contentEquals(Ljava/lang/CharSequence;)Z"]);
		addOverloads(strMethods, function (other) {
			var a = toJsStr(this), b = toJsStr(other);
			var min = Math.min(a.length, b.length);
			for (var i = 0; i < min; i++) {
				var d = a.charCodeAt(i) - b.charCodeAt(i);
				if (d !== 0) { return d; }
			}
			return a.length - b.length;
		}, ["compareTo", "compareTo(Ljava/lang/String;)I", "compareTo(Ljava/lang/Object;)I"]);
		addOverloads(strMethods, function (other) {
			var a = toJsStr(this).toLowerCase(), b = toJsStr(other).toLowerCase();
			return a < b ? -1 : (a > b ? 1 : 0);
		}, ["compareToIgnoreCase", "compareToIgnoreCase(Ljava/lang/String;)I"]);
		addOverloads(strMethods, function () { return toJsStr(this).toLowerCase(); }, ["toLowerCase", "toLowerCase()Ljava/lang/String;", "toLowerCase(Ljava/util/Locale;)Ljava/lang/String;"]);
		addOverloads(strMethods, function () { return toJsStr(this).toUpperCase(); }, ["toUpperCase", "toUpperCase()Ljava/lang/String;", "toUpperCase(Ljava/util/Locale;)Ljava/lang/String;"]);
		addOverloads(strMethods, function () {
			var s = toJsStr(this), start = 0, end = s.length;
			while (start < end && s.charCodeAt(start) <= 0x20) { start++; }
			while (end > start && s.charCodeAt(end - 1) <= 0x20) { end--; }
			return s.substring(start, end);
		}, ["trim", "trim()Ljava/lang/String;"]);
		addOverloads(strMethods, function () { return toJsStr(this).trim(); }, ["strip", "strip()Ljava/lang/String;"]);
		addOverloads(strMethods, function () { return toJsStr(this).replace(/^\s+/, ""); }, ["stripLeading", "stripLeading()Ljava/lang/String;"]);
		addOverloads(strMethods, function () { return toJsStr(this).replace(/\s+$/, ""); }, ["stripTrailing", "stripTrailing()Ljava/lang/String;"]);
		strMethods["replace(CC)Ljava/lang/String;"] = function (oldC, newC) {
			return toJsStr(this).split(String.fromCharCode(toCharCode(oldC))).join(String.fromCharCode(toCharCode(newC)));
		};
		strMethods["replace(Ljava/lang/CharSequence;Ljava/lang/CharSequence;)Ljava/lang/String;"] = function (target, repl) {
			return toJsStr(this).split(toJsStr(target)).join(toJsStr(repl));
		};
		strMethods["replace"] = function (a, b) {
			if (typeof a === "number" && typeof b === "number") {
				return strMethods["replace(CC)Ljava/lang/String;"].call(this, a, b);
			}
			return strMethods["replace(Ljava/lang/CharSequence;Ljava/lang/CharSequence;)Ljava/lang/String;"].call(this, a, b);
		};
		var strRxGlobalCache = new Map();
		var strRxPlainCache = new Map();
		var strRxMatchCache = new Map();
		var STR_RX_CACHE_MAX = 256;
		function getCachedStrRx(cache, pat, flags) {
			var re = cache.get(pat);
			if (re !== undefined) {
				if (flags === "g") { re.lastIndex = 0; }
				return re;
			}
			re = new RegExp(pat, flags);
			if (cache.size >= STR_RX_CACHE_MAX) {
				cache.delete(cache.keys().next().value);
			}
			cache.set(pat, re);
			return re;
		}
		function getCachedMatchRx(pat) {
			var re = strRxMatchCache.get(pat);
			if (re !== undefined) { return re; }
			re = new RegExp("^(?:" + pat + ")$");
			if (strRxMatchCache.size >= STR_RX_CACHE_MAX) {
				strRxMatchCache.delete(strRxMatchCache.keys().next().value);
			}
			strRxMatchCache.set(pat, re);
			return re;
		}
		function extractLiteralSplitChar(pat) {
			var len = pat.length;
			if (len === 1) {
				if (".$|()[{^?*+\\".indexOf(pat) < 0) { return pat; }
			} else if (len === 2 && pat.charCodeAt(0) === 92) {
				var ch = pat.charAt(1);
				if (".$|()[{^?*+\\".indexOf(ch) >= 0) { return ch; }
			}
			return null;
		}
		addOverloads(strMethods, function (regex, repl) {
			var re = getCachedStrRx(strRxGlobalCache, toJsStr(regex), "g");
			return toJsStr(this).replace(re, toJsStr(repl));
		}, ["replaceAll", "replaceAll(Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;"]);
		addOverloads(strMethods, function (regex, repl) {
			var re = getCachedStrRx(strRxPlainCache, toJsStr(regex), "");
			return toJsStr(this).replace(re, toJsStr(repl));
		}, ["replaceFirst", "replaceFirst(Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;"]);
		addOverloads(strMethods, function (regex, limit) {
			var s = toJsStr(this);
			var pat = toJsStr(regex);
			var lim = arguments.length >= 2 && limit !== undefined ? toInt(limit) : 0;
			var parts;
			var litCh = extractLiteralSplitChar(pat);
			if (litCh !== null) {
				if (lim > 0) {
					if (lim === 1) {
						parts = [s];
					} else {
						parts = [];
						var lIdx = 0;
						var fIdx;
						while (parts.length < lim - 1 && (fIdx = s.indexOf(litCh, lIdx)) !== -1) {
							parts.push(s.slice(lIdx, fIdx));
							lIdx = fIdx + 1;
						}
						parts.push(s.slice(lIdx));
					}
				} else {
					parts = s.split(litCh);
					if (lim === 0) {
						while (parts.length > 0 && parts[parts.length - 1] === "") { parts.pop(); }
					}
				}
			} else if (lim > 0) {
				if (lim === 1) {
					parts = [s];
				} else {
					var re = getCachedStrRx(strRxGlobalCache, pat, "g");
					parts = [];
					var lastIdx = 0;
					var m;
					while (parts.length < lim - 1 && (m = re.exec(s)) !== null) {
						parts.push(s.slice(lastIdx, m.index));
						lastIdx = m.index + m[0].length;
						if (m[0].length === 0) { re.lastIndex++; }
					}
					re.lastIndex = 0;
					parts.push(s.slice(lastIdx));
				}
			} else {
				parts = s.split(getCachedStrRx(strRxPlainCache, pat, ""));
				if (lim === 0) {
					while (parts.length > 0 && parts[parts.length - 1] === "") { parts.pop(); }
				}
			}
			return makeObjectArray(rt, "Ljava/lang/String;", parts);
		}, ["split", "split(Ljava/lang/String;)[Ljava/lang/String;", "split(Ljava/lang/String;I)[Ljava/lang/String;"]);
		addOverloads(strMethods, function (other) { return toJsStr(this) + toJsStr(other); }, ["concat", "concat(Ljava/lang/String;)Ljava/lang/String;"]);
		addOverloads(strMethods, function (count) { return toJsStr(this).repeat(Math.max(0, toInt(count))); }, ["repeat", "repeat(I)Ljava/lang/String;"]);
		addOverloads(strMethods, function (args) { return javaStringFormat(toJsStr(this), args); }, ["formatted", "formatted([Ljava/lang/Object;)Ljava/lang/String;"]);
		addOverloads(strMethods, function () {
			var s = toJsStr(this);
			var out = new Uint16Array(s.length);
			for (var i = 0; i < s.length; i++) { out[i] = s.charCodeAt(i); }
			return makeCharArray(rt, out);
		}, ["toCharArray", "toCharArray()[C"]);
		addOverloads(strMethods, function () {
			var u8 = VFS.encodeUtf8(toJsStr(this));
			var i8 = new Int8Array(u8.length);
			for (var i = 0; i < u8.length; i++) { i8[i] = (u8[i] << 24) >> 24; }
			return makeByteArray(rt, i8);
		}, ["getBytes", "getBytes()[B", "getBytes(Ljava/nio/charset/Charset;)[B", "getBytes(Ljava/lang/String;)[B"]);
		addOverloads(strMethods, function (regex) {
			return getCachedMatchRx(toJsStr(regex)).test(toJsStr(this));
		}, ["matches", "matches(Ljava/lang/String;)Z"]);
		addOverloads(strMethods, function () { return toJsStr(this); }, ["intern", "intern()Ljava/lang/String;", "toString", "toString()Ljava/lang/String;"]);
		addOverloads(strMethods, function () { return javaStringHash(toJsStr(this)); }, ["hashCode", "hashCode()I"]);

		// Static methods on String
		strStatics["format(Ljava/lang/String;[Ljava/lang/Object;)Ljava/lang/String;"] = function (fmt, args) {
			return javaStringFormat(fmt, args);
		};
		strStatics["format(Ljava/util/Locale;Ljava/lang/String;[Ljava/lang/Object;)Ljava/lang/String;"] = function (_loc, fmt, args) {
			return javaStringFormat(fmt, args);
		};
		strStatics["format"] = function (a, b, c) {
			if (isJavaString(a)) { return javaStringFormat(a, b); }
			return javaStringFormat(b, c);
		};
		strStatics["valueOf(Ljava/lang/Object;)Ljava/lang/String;"] = function (v) { return v === null || v === undefined ? "null" : javaToString(rt, v); };
		strStatics["valueOf(Z)Ljava/lang/String;"] = function (v) { return toBool(v) ? "true" : "false"; };
		strStatics["valueOf(C)Ljava/lang/String;"] = function (v) { return String.fromCharCode(toCharCode(v)); };
		strStatics["valueOf(I)Ljava/lang/String;"] = function (v) { return String(toInt(v)); };
		strStatics["valueOf(J)Ljava/lang/String;"] = function (v) { observeLongArg(ctx, v); return typeof v === "bigint" ? v.toString() : String(Math.trunc(toNum(v))); };
		strStatics["valueOf(F)Ljava/lang/String;"] = function (v) { return String(toNum(v)); };
		strStatics["valueOf(D)Ljava/lang/String;"] = function (v) { return String(toNum(v)); };
		strStatics["valueOf([C)Ljava/lang/String;"] = function (chars) {
			var a = unwrapArray(chars) || [], out = "";
			for (var i = 0; i < a.length; i++) { out += String.fromCharCode(a[i] & 0xffff); }
			return out;
		};
		strStatics["valueOf([CII)Ljava/lang/String;"] = function (chars, off, count) {
			var a = unwrapArray(chars) || [], o = toInt(off), n = toInt(count), out = "";
			for (var i = 0; i < n && (o + i) < a.length; i++) { out += String.fromCharCode(a[o + i] & 0xffff); }
			return out;
		};
		strStatics["valueOf"] = function (v) { return v === null || v === undefined ? "null" : javaToString(rt, v); };
		strStatics["copyValueOf([C)Ljava/lang/String;"] = strStatics["valueOf([C)Ljava/lang/String;"];
		strStatics["copyValueOf([CII)Ljava/lang/String;"] = strStatics["valueOf([CII)Ljava/lang/String;"];
		addOverloads(strStatics, function (delim, elems) {
			var d = toJsStr(delim);
			var parts = [];
			if (elems && (Array.isArray(elems) || Array.isArray(elems.data))) {
				var arr = unwrapArray(elems);
				for (var i = 0; i < arr.length; i++) { parts.push(toJsStr(arr[i])); }
			} else if (elems && elems._arr) {
				for (var j = 0; j < elems._arr.length; j++) { parts.push(toJsStr(elems._arr[j])); }
			} else if (elems && typeof elems.iterator === "function") {
				var it = elems.iterator();
				while (it.hasNext()) { parts.push(toJsStr(it.next())); }
			}
			return parts.join(d);
		}, ["join", "join(Ljava/lang/CharSequence;[Ljava/lang/CharSequence;)Ljava/lang/String;", "join(Ljava/lang/CharSequence;Ljava/lang/Iterable;)Ljava/lang/String;"]);

		addOverloads(strMethods, function () {
			var s = toJsStr(this);
			var arr = new Array(s.length);
			for (var i = 0; i < s.length; i++) { arr[i] = s.charCodeAt(i) | 0; }
			return ctx.makeObj("java/util/stream/IntStream", { _nums: arr });
		}, ["chars", "chars()Ljava/util/stream/IntStream;"]);
		addOverloads(strMethods, function () {
			var s = toJsStr(this);
			var arr = [];
			for (var i = 0; i < s.length; i++) {
				var cp = s.codePointAt(i);
				arr.push(cp | 0);
				if (cp > 0xffff) { i++; }
			}
			return ctx.makeObj("java/util/stream/IntStream", { _nums: arr });
		}, ["codePoints", "codePoints()Ljava/util/stream/IntStream;"]);

		var ciComparator = ctx.makeObj("java/util/Comparator", {
			compare: function (a, b) {
				var sa = toJsStr(a).toLowerCase(), sb = toJsStr(b).toLowerCase();
				return sa < sb ? -1 : (sa > sb ? 1 : 0);
			}
		});
		ctx.regClass("java/lang/String", {
			interfaces: ["java/io/Serializable", "java/lang/Comparable", "java/lang/CharSequence"],
			statics: { CASE_INSENSITIVE_ORDER: ciComparator },
			methods: strMethods,
			staticMethods: strStatics
		});

		function makeStringBuilderClass(clsName) {
			var retDesc = "L" + clsName + ";";
			var m = {};
			m["<init>()V"] = function () { this._buf = ""; };
			m["<init>(I)V"] = function () { this._buf = ""; };
			m["<init>(Ljava/lang/String;)V"] = function (s) { this._buf = s === null || s === undefined ? "" : toJsStr(s); };
			m["<init>(Ljava/lang/CharSequence;)V"] = function (s) { this._buf = s === null || s === undefined ? "" : toJsStr(s); };
			m["<init>"] = function (a) {
				if (arguments.length === 0 || typeof a === "number") { this._buf = ""; }
				else { this._buf = a === null || a === undefined ? "" : toJsStr(a); }
			};
			function bufOf(self) { return typeof self._buf === "string" ? self._buf : (self._buf = ""); }
			m["append(Ljava/lang/String;)" + retDesc] = function (s) { this._buf = bufOf(this) + (s === null || s === undefined ? "null" : toJsStr(s)); return this; };
			m["append(Ljava/lang/Object;)" + retDesc] = function (o) { this._buf = bufOf(this) + (o === null || o === undefined ? "null" : javaToString(rt, o)); return this; };
			m["append(Ljava/lang/CharSequence;)" + retDesc] = function (s) { this._buf = bufOf(this) + (s === null || s === undefined ? "null" : toJsStr(s)); return this; };
			m["append(Ljava/lang/CharSequence;II)" + retDesc] = function (s, st, en) {
				var str = s === null || s === undefined ? "null" : toJsStr(s);
				this._buf = bufOf(this) + str.substring(toInt(st), toInt(en));
				return this;
			};
			m["append(Ljava/lang/StringBuffer;)" + retDesc] = m["append(Ljava/lang/CharSequence;)" + retDesc];
			m["append([C)" + retDesc] = function (chars) {
				var a = unwrapArray(chars) || [], s = "";
				for (var i = 0; i < a.length; i++) { s += String.fromCharCode(a[i] & 0xffff); }
				this._buf = bufOf(this) + s;
				return this;
			};
			m["append([CII)" + retDesc] = function (chars, off, len) {
				var a = unwrapArray(chars) || [], o = toInt(off), n = toInt(len), s = "";
				for (var i = 0; i < n && (o + i) < a.length; i++) { s += String.fromCharCode(a[o + i] & 0xffff); }
				this._buf = bufOf(this) + s;
				return this;
			};
			m["append(Z)" + retDesc] = function (b) { this._buf = bufOf(this) + (toBool(b) ? "true" : "false"); return this; };
			m["append(C)" + retDesc] = function (c) { this._buf = bufOf(this) + String.fromCharCode(toCharCode(c)); return this; };
			m["append(I)" + retDesc] = function (n) { this._buf = bufOf(this) + String(toInt(n)); return this; };
			m["append(J)" + retDesc] = function (n) { observeLongArg(ctx, n); this._buf = bufOf(this) + (typeof n === "bigint" ? n.toString() : String(Math.trunc(toNum(n)))); return this; };
			m["append(F)" + retDesc] = function (n) { this._buf = bufOf(this) + String(toNum(n)); return this; };
			m["append(D)" + retDesc] = function (n) { this._buf = bufOf(this) + String(toNum(n)); return this; };
			m["append"] = function (v) {
				this._buf = bufOf(this) + (v === null || v === undefined ? "null" : javaToString(rt, v));
				return this;
			};
			addOverloads(m, function () { return bufOf(this); }, ["toString", "toString()Ljava/lang/String;"]);
			addOverloads(m, function () { return bufOf(this).length; }, ["length", "length()I"]);
			addOverloads(m, function () { return bufOf(this).length === 0; }, ["isEmpty", "isEmpty()Z"]);
			addOverloads(m, function () { return Math.max(16, bufOf(this).length); }, ["capacity", "capacity()I"]);
			addOverloads(m, function () {}, ["ensureCapacity", "ensureCapacity(I)V"]);
			addOverloads(m, function (newLen) {
				var b = bufOf(this), n = Math.max(0, toInt(newLen));
				this._buf = n < b.length ? b.slice(0, n) : b + "\0".repeat(n - b.length);
			}, ["setLength", "setLength(I)V"]);
			addOverloads(m, function (i) { return bufOf(this).charCodeAt(toInt(i)) & 0xffff; }, ["charAt", "charAt(I)C"]);
			addOverloads(m, function (i, c) {
				var b = bufOf(this), idx = toInt(i);
				this._buf = b.slice(0, idx) + String.fromCharCode(toCharCode(c)) + b.slice(idx + 1);
			}, ["setCharAt", "setCharAt(IC)V"]);
			addOverloads(m, function (start, end) {
				var b = bufOf(this);
				this._buf = b.slice(0, toInt(start)) + b.slice(toInt(end));
				return this;
			}, ["delete", "delete(II)" + retDesc]);
			addOverloads(m, function (idx) {
				var b = bufOf(this), i = toInt(idx);
				this._buf = b.slice(0, i) + b.slice(i + 1);
				return this;
			}, ["deleteCharAt", "deleteCharAt(I)" + retDesc]);
			function doInsert(self, off, str) {
				var b = bufOf(self), idx = Math.max(0, Math.min(b.length, toInt(off)));
				self._buf = b.slice(0, idx) + str + b.slice(idx);
				return self;
			}
			m["insert(IC)" + retDesc] = function (o, c) { return doInsert(this, o, String.fromCharCode(toCharCode(c))); };
			m["insert(IZ)" + retDesc] = function (o, z) { return doInsert(this, o, toBool(z) ? "true" : "false"); };
			m["insert(II)" + retDesc] = function (o, n) { return doInsert(this, o, String(toInt(n))); };
			m["insert(IJ)" + retDesc] = function (o, n) { observeLongArg(ctx, n); return doInsert(this, o, typeof n === "bigint" ? n.toString() : String(Math.trunc(toNum(n)))); };
			m["insert(IF)" + retDesc] = function (o, n) { return doInsert(this, o, String(toNum(n))); };
			m["insert(ID)" + retDesc] = function (o, n) { return doInsert(this, o, String(toNum(n))); };
			m["insert(ILjava/lang/String;)" + retDesc] = function (o, s) { return doInsert(this, o, s === null || s === undefined ? "null" : toJsStr(s)); };
			m["insert(ILjava/lang/Object;)" + retDesc] = function (o, x) { return doInsert(this, o, x === null || x === undefined ? "null" : javaToString(rt, x)); };
			m["insert(ILjava/lang/CharSequence;)" + retDesc] = m["insert(ILjava/lang/String;)" + retDesc];
			m["insert"] = function (o, x) { return doInsert(this, o, x === null || x === undefined ? "null" : javaToString(rt, x)); };
			addOverloads(m, function (start, end, str) {
				var b = bufOf(this);
				this._buf = b.slice(0, toInt(start)) + toJsStr(str) + b.slice(toInt(end));
				return this;
			}, ["replace", "replace(IILjava/lang/String;)" + retDesc]);
			addOverloads(m, function () {
				this._buf = bufOf(this).split("").reverse().join("");
				return this;
			}, ["reverse", "reverse()" + retDesc]);
			addOverloads(m, function (s, e) {
				var b = bufOf(this);
				return arguments.length >= 2 && e !== undefined ? b.substring(toInt(s), toInt(e)) : b.substring(toInt(s));
			}, ["substring", "substring(I)Ljava/lang/String;", "substring(II)Ljava/lang/String;"]);
			addOverloads(m, function (sub, from) {
				var b = bufOf(this);
				return arguments.length >= 2 && from !== undefined ? b.indexOf(toJsStr(sub), toInt(from)) : b.indexOf(toJsStr(sub));
			}, ["indexOf", "indexOf(Ljava/lang/String;)I", "indexOf(Ljava/lang/String;I)I"]);
			addOverloads(m, function (sub, from) {
				var b = bufOf(this);
				return arguments.length >= 2 && from !== undefined ? b.lastIndexOf(toJsStr(sub), toInt(from)) : b.lastIndexOf(toJsStr(sub));
			}, ["lastIndexOf", "lastIndexOf(Ljava/lang/String;)I", "lastIndexOf(Ljava/lang/String;I)I"]);
			ctx.regClass(clsName, {
				interfaces: ["java/lang/CharSequence", "java/lang/Appendable", "java/io/Serializable"],
				methods: m
			});
		}
		makeStringBuilderClass("java/lang/StringBuilder");
		makeStringBuilderClass("java/lang/StringBuffer");

		var mathStatics = {};
		var trig1 = ["sin", "cos", "tan", "asin", "acos", "atan", "sinh", "cosh", "tanh",
			"exp", "expm1", "log", "log10", "log1p", "sqrt", "cbrt", "floor", "ceil"];
		for (var ti = 0; ti < trig1.length; ti++) {
			(function (fnName) {
				var fn = function (x) { return Math[fnName](toNum(x)); };
				addOverloads(mathStatics, fn, [fnName, fnName + "(D)D"]);
			})(trig1[ti]);
		}
		addOverloads(mathStatics, function (y, x) { return Math.atan2(toNum(y), toNum(x)); }, ["atan2", "atan2(DD)D"]);
		addOverloads(mathStatics, function (a, b) { return Math.pow(toNum(a), toNum(b)); }, ["pow", "pow(DD)D"]);
		addOverloads(mathStatics, function (a, b) { return Math.hypot(toNum(a), toNum(b)); }, ["hypot", "hypot(DD)D"]);
		addOverloads(mathStatics, function (x) { return Math.rint ? Math.rint(toNum(x)) : Math.round(toNum(x)); }, ["rint", "rint(D)D"]);
		mathStatics["abs(I)I"] = function (x) { return Math.abs(toInt(x)) | 0; };
		mathStatics["abs(J)J"] = function (x) { observeLongArg(ctx, x); return typeof x === "bigint" ? (x < 0 ? -x : x) : makeLong(ctx, Math.abs(toNum(x))); };
		mathStatics["abs(F)F"] = function (x) { return Math.abs(toNum(x)); };
		mathStatics["abs(D)D"] = function (x) { return Math.abs(toNum(x)); };
		mathStatics["abs"] = function (x) { return typeof x === "bigint" ? (x < 0 ? -x : x) : Math.abs(toNum(x)); };
		mathStatics["min(II)I"] = function (a, b) { return Math.min(toInt(a), toInt(b)) | 0; };
		mathStatics["min(JJ)J"] = function (a, b) { observeLongArg(ctx, a); return typeof a === "bigint" && typeof b === "bigint" ? (a < b ? a : b) : makeLong(ctx, Math.min(toNum(a), toNum(b))); };
		mathStatics["min(FF)F"] = function (a, b) { return Math.min(toNum(a), toNum(b)); };
		mathStatics["min(DD)D"] = function (a, b) { return Math.min(toNum(a), toNum(b)); };
		mathStatics["min"] = function (a, b) { return typeof a === "bigint" && typeof b === "bigint" ? (a < b ? a : b) : Math.min(toNum(a), toNum(b)); };
		mathStatics["max(II)I"] = function (a, b) { return Math.max(toInt(a), toInt(b)) | 0; };
		mathStatics["max(JJ)J"] = function (a, b) { observeLongArg(ctx, a); return typeof a === "bigint" && typeof b === "bigint" ? (a > b ? a : b) : makeLong(ctx, Math.max(toNum(a), toNum(b))); };
		mathStatics["max(FF)F"] = function (a, b) { return Math.max(toNum(a), toNum(b)); };
		mathStatics["max(DD)D"] = function (a, b) { return Math.max(toNum(a), toNum(b)); };
		mathStatics["max"] = function (a, b) { return typeof a === "bigint" && typeof b === "bigint" ? (a > b ? a : b) : Math.max(toNum(a), toNum(b)); };
		mathStatics["round(F)I"] = function (x) { return Math.round(toNum(x)) | 0; };
		mathStatics["round(D)J"] = function (x) { return makeLong(ctx, Math.round(toNum(x))); };
		mathStatics["round"] = function (x) { return Math.round(toNum(x)); };
		mathStatics["clamp(III)I"] = function (v, lo, hi) { return Math.max(toInt(lo), Math.min(toInt(hi), toInt(v))) | 0; };
		mathStatics["clamp(JII)I"] = function (v, lo, hi) { return Math.max(toInt(lo), Math.min(toInt(hi), Math.trunc(toNum(v)))) | 0; };
		mathStatics["clamp(JJJ)J"] = function (v, lo, hi) { observeLongArg(ctx, v); return makeLong(ctx, Math.max(toNum(lo), Math.min(toNum(hi), toNum(v)))); };
		mathStatics["clamp(FFF)F"] = function (v, lo, hi) { return Math.max(toNum(lo), Math.min(toNum(hi), toNum(v))); };
		mathStatics["clamp(DDD)D"] = function (v, lo, hi) { return Math.max(toNum(lo), Math.min(toNum(hi), toNum(v))); };
		mathStatics["clamp"] = mathStatics["clamp(DDD)D"];
		addOverloads(mathStatics, function () { return Math.random(); }, ["random", "random()D"]);
		addOverloads(mathStatics, function (x) { var n = toNum(x); return n > 0 ? 1 : (n < 0 ? -1 : n); }, ["signum", "signum(D)D", "signum(F)F"]);
		addOverloads(mathStatics, function (mag, sign) { var m = Math.abs(toNum(mag)); return toNum(sign) < 0 ? -m : m; }, ["copySign", "copySign(DD)D", "copySign(FF)F"]);
		addOverloads(mathStatics, function (deg) { return toNum(deg) * Math.PI / 180.0; }, ["toRadians", "toRadians(D)D"]);
		addOverloads(mathStatics, function (rad) { return toNum(rad) * 180.0 / Math.PI; }, ["toDegrees", "toDegrees(D)D"]);
		addOverloads(mathStatics, function (x, y) { return Math.floor(toNum(x) / toNum(y)) | 0; }, ["floorDiv", "floorDiv(II)I"]);
		addOverloads(mathStatics, function (x, y) { var a = toInt(x), b = toInt(y); return ((a % b) + b) % b; }, ["floorMod", "floorMod(II)I"]);
		addOverloads(mathStatics, function (a, b) { return (toInt(a) + toInt(b)) | 0; }, ["addExact", "addExact(II)I"]);
		addOverloads(mathStatics, function (a, b) { return (toInt(a) - toInt(b)) | 0; }, ["subtractExact", "subtractExact(II)I"]);
		addOverloads(mathStatics, function (a, b) { return Math.imul(toInt(a), toInt(b)); }, ["multiplyExact", "multiplyExact(II)I"]);
		addOverloads(mathStatics, function (v) { return toInt(v); }, ["toIntExact", "toIntExact(J)I"]);
		var mathFields = { PI: Math.PI, E: Math.E, TAU: Math.PI * 2 };
		ctx.regClass("java/lang/Math", { statics: mathFields, staticMethods: mathStatics });
		ctx.regClass("java/lang/StrictMath", { statics: mathFields, staticMethods: mathStatics });

		function numValOf(o) { return o && o._numValue !== undefined ? o._numValue : (o ? o.value : 0); }
		ctx.regClass("java/lang/Number", {
			interfaces: ["java/io/Serializable"],
			methods: {
				intValue: function () { return toInt(numValOf(this)); },
				"intValue()I": function () { return toInt(numValOf(this)); },
				longValue: function () { return makeLong(ctx, numValOf(this)); },
				"longValue()J": function () { return makeLong(ctx, numValOf(this)); },
				floatValue: function () { return Math.fround(toNum(numValOf(this))); },
				"floatValue()F": function () { return Math.fround(toNum(numValOf(this))); },
				doubleValue: function () { return toNum(numValOf(this)); },
				"doubleValue()D": function () { return toNum(numValOf(this)); },
				byteValue: function () { return (toInt(numValOf(this)) << 24) >> 24; },
				"byteValue()B": function () { return (toInt(numValOf(this)) << 24) >> 24; },
				shortValue: function () { return (toInt(numValOf(this)) << 16) >> 16; },
				"shortValue()S": function () { return (toInt(numValOf(this)) << 16) >> 16; }
			}
		});

		function throwNFE(msg) {
			if (rt && typeof rt.makeException === "function") {
				throw rt.makeException("java/lang/NumberFormatException", msg);
			}
			var err = new Error("NumberFormatException: " + msg);
			err.__javaClass = "java/lang/NumberFormatException";
			throw err;
		}
		function parseJavaBigIntRadix(raw, rad, unsigned, maxBits) {
			if (raw === null || raw === undefined) { throwNFE("Cannot parse null string"); }
			var s = toJsStr(raw);
			var r = rad | 0;
			if (r < 2 || r > 36) { throwNFE("radix " + r + " out of range"); }
			var len = s.length;
			if (len === 0) { throwNFE('For input string: ""'); }
			var i = 0;
			var neg = false;
			var c0 = s.charCodeAt(0);
			if (c0 === 45) {
				if (unsigned) { throwNFE('Illegal leading minus sign on unsigned string "' + s + '"'); }
				neg = true;
				i = 1;
			} else if (c0 === 43) {
				i = 1;
			}
			if (i >= len) { throwNFE('For input string: "' + s + '"'); }
			var acc = 0n;
			var bRad = BigInt(r);
			for (; i < len; i++) {
				var ch = s.charCodeAt(i);
				var d;
				if (ch >= 48 && ch <= 57) { d = ch - 48; }
				else if (ch >= 65 && ch <= 90) { d = ch - 55; }
				else if (ch >= 97 && ch <= 122) { d = ch - 87; }
				else { throwNFE('For input string: "' + s + '"'); }
				if (d >= r) { throwNFE('For input string: "' + s + '"'); }
				acc = acc * bRad + BigInt(d);
			}
			if (neg) { acc = -acc; }
			if (unsigned) {
				var uMax = (1n << BigInt(maxBits)) - 1n;
				if (acc < 0n || acc > uMax) { throwNFE('Value out of range for unsigned ' + maxBits + '-bit: "' + s + '"'); }
			} else {
				var sMin = -(1n << BigInt(maxBits - 1));
				var sMax = (1n << BigInt(maxBits - 1)) - 1n;
				if (acc < sMin || acc > sMax) { throwNFE('Value out of range for ' + maxBits + '-bit: "' + s + '"'); }
			}
			return acc;
		}
		function parseJavaIntStrict(raw, rad, unsigned, bits) {
			var acc = parseJavaBigIntRadix(raw, rad !== undefined ? toInt(rad) : 10, unsigned, bits);
			if (bits === 8) { return (Number(acc) << 24) >> 24; }
			if (bits === 16) { return (Number(acc) << 16) >> 16; }
			return Number(BigInt.asIntN(32, acc)) | 0;
		}
		function parseJavaLongStrict(raw, rad, unsigned) {
			var acc = parseJavaBigIntRadix(raw, rad !== undefined ? toInt(rad) : 10, unsigned, 64);
			return makeLong(ctx, BigInt.asIntN(64, acc));
		}
		var JAVA_FLOAT_DEC_RE = /^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?[fFdD]?$/;
		var JAVA_FLOAT_HEX_RE = /^[+-]?0[xX](?:[0-9a-fA-F]+(?:\.[0-9a-fA-F]*)?|\.[0-9a-fA-F]+)[pP][+-]?\d+[fFdD]?$/;
		function parseJavaDoubleStrict(raw) {
			if (raw === null || raw === undefined) { throwNFE("Cannot parse null string"); }
			var s = toJsStr(raw);
			var start = 0, end = s.length;
			while (start < end && s.charCodeAt(start) <= 32) { start++; }
			while (end > start && s.charCodeAt(end - 1) <= 32) { end--; }
			if (start === end) { throwNFE("empty String"); }
			var t = (start === 0 && end === s.length) ? s : s.slice(start, end);
			if (t === "NaN" || t === "+NaN" || t === "-NaN") { return NaN; }
			if (t === "Infinity" || t === "+Infinity") { return Infinity; }
			if (t === "-Infinity") { return -Infinity; }
			if (JAVA_FLOAT_DEC_RE.test(t)) {
				var last = t.charCodeAt(t.length - 1);
				var numStr = (last === 70 || last === 102 || last === 68 || last === 100) ? t.slice(0, -1) : t;
				return Number(numStr);
			}
			if (JAVA_FLOAT_HEX_RE.test(t)) {
				var lastH = t.charCodeAt(t.length - 1);
				var hStr = (lastH === 70 || lastH === 102 || lastH === 68 || lastH === 100) ? t.slice(0, -1) : t;
				var sign = 1;
				if (hStr.charCodeAt(0) === 45) { sign = -1; hStr = hStr.slice(1); }
				else if (hStr.charCodeAt(0) === 43) { hStr = hStr.slice(1); }
				var pIdx = hStr.search(/[pP]/);
				var mant = hStr.slice(2, pIdx);
				var exp = parseInt(hStr.slice(pIdx + 1), 10);
				var dot = mant.indexOf(".");
				var intPart = dot >= 0 ? mant.slice(0, dot) : mant;
				var fracPart = dot >= 0 ? mant.slice(dot + 1) : "";
				var val = (intPart ? parseInt(intPart, 16) : 0);
				if (fracPart) { val += parseInt(fracPart, 16) / Math.pow(16, fracPart.length); }
				return sign * val * Math.pow(2, exp);
			}
			throwNFE('For input string: "' + s + '"');
		}
		function toBigInt64(v) {
			if (typeof v === "bigint") { return BigInt.asIntN(64, v); }
			if (v && typeof v === "object") {
				var nv = numValOf(v);
				if (typeof nv === "bigint") { return BigInt.asIntN(64, nv); }
				return BigInt.asIntN(64, BigInt(Math.trunc(toNum(nv)) || 0));
			}
			return BigInt.asIntN(64, BigInt(Math.trunc(toNum(v)) || 0));
		}
		function compareJavaFloat(a, b) {
			if (a < b) { return -1; }
			if (a > b) { return 1; }
			if (a !== a) { return b !== b ? 0 : 1; }
			if (b !== b) { return -1; }
			if (a === 0 && b === 0) {
				var sa = 1 / a, sb = 1 / b;
				return sa === sb ? 0 : (sa < sb ? -1 : 1);
			}
			return 0;
		}

		function makeNumWrapper(clsName, primDesc, parseFn, coerceFn, staticsExtra, methodsExtra) {
			var isLong = primDesc === "J";
			var isFloat = primDesc === "F" || primDesc === "D";
			var eqFn = isLong
				? function (o) { return !!(o && getClassNameOf(o) === clsName && toBigInt64(numValOf(o)) === toBigInt64(numValOf(this))); }
				: (isFloat
					? function (o) { return !!(o && getClassNameOf(o) === clsName && Object.is(toNum(numValOf(o)), toNum(numValOf(this)))); }
					: function (o) { return !!(o && getClassNameOf(o) === clsName && toNum(numValOf(o)) === toNum(numValOf(this))); });
			var hcFn = isLong
				? function () { var u = BigInt.asUintN(64, toBigInt64(numValOf(this))); return Number((u ^ (u >> 32n)) & 0xffffffffn) | 0; }
				: function () { return toInt(numValOf(this)); };
			var cmpInstFn = isLong
				? function (o) { var a = toBigInt64(numValOf(this)), b = toBigInt64(o); return a < b ? -1 : (a > b ? 1 : 0); }
				: (isFloat
					? function (o) { return compareJavaFloat(toNum(numValOf(this)), toNum(o)); }
					: function (o) { var a = toNum(numValOf(this)), b = toNum(o); return a < b ? -1 : (a > b ? 1 : 0); });
			var cmpStaticFn = isLong
				? function (a, b) { var ba = toBigInt64(a), bb = toBigInt64(b); return ba < bb ? -1 : (ba > bb ? 1 : 0); }
				: (isFloat
					? function (a, b) { return compareJavaFloat(toNum(a), toNum(b)); }
					: function (a, b) { var na = toNum(a), nb = toNum(b); return na < nb ? -1 : (na > nb ? 1 : 0); });
			var m = {
				"<init>": function (v) { this._numValue = coerceFn(isJavaString(v) ? parseFn(v) : v); this.value = this._numValue; },
				toString: function () { var nv = numValOf(this); return typeof nv === "bigint" ? nv.toString() : String(nv); },
				"toString()Ljava/lang/String;": function () { var nv = numValOf(this); return typeof nv === "bigint" ? nv.toString() : String(nv); },
				equals: eqFn,
				"equals(Ljava/lang/Object;)Z": eqFn,
				hashCode: hcFn,
				"hashCode()I": hcFn,
				compareTo: cmpInstFn,
				"compareTo(Ljava/lang/Object;)I": cmpInstFn
			};
			m["<init>(" + primDesc + ")V"] = function (v) { this._numValue = coerceFn(v); this.value = this._numValue; };
			m["<init>(Ljava/lang/String;)V"] = function (s) { this._numValue = coerceFn(parseFn(s)); this.value = this._numValue; };
			m["compareTo(L" + clsName + ";)I"] = cmpInstFn;
			if (methodsExtra) { Object.assign(m, methodsExtra); }
			var numProto = null;
			function allocBox(cv) {
				var o = Object.create(numProto || ctx.getProto(clsName));
				o.__cls = clsName;
				o.__class = clsName;
				o.$class = clsName;
				o._numValue = cv;
				o.value = cv;
				return o;
			}
			var boxCache = (primDesc === "B" || primDesc === "S" || primDesc === "I" || primDesc === "J") ? new Array(256) : null;
			function boxVal(cv) {
				if (boxCache) {
					if (isLong) {
						if (typeof cv === "bigint") {
							if (cv >= -128n && cv <= 127n) {
								var bi = Number(cv) + 128;
								var bc = boxCache[bi];
								if (bc && typeof bc._numValue === "bigint") { return bc; }
								return (boxCache[bi] = allocBox(cv));
							}
						} else if (typeof cv === "number" && cv >= -128 && cv <= 127 && (cv | 0) === cv) {
							var ni = (cv | 0) + 128;
							var nc = boxCache[ni];
							if (nc && typeof nc._numValue === "number") { return nc; }
							return (boxCache[ni] = allocBox(cv));
						}
					} else if (cv >= -128 && cv <= 127) {
						var idx = (cv | 0) + 128;
						return boxCache[idx] || (boxCache[idx] = allocBox(cv));
					}
				}
				return allocBox(cv);
			}
			var sm = {};
			sm["valueOf(" + primDesc + ")L" + clsName + ";"] = function (v) {
				return boxVal(coerceFn(v));
			};
			sm["valueOf(Ljava/lang/String;)L" + clsName + ";"] = function (s) {
				return boxVal(coerceFn(parseFn(s)));
			};
			sm["valueOf"] = function (v) {
				return boxVal(coerceFn(isJavaString(v) ? parseFn(v) : v));
			};
			sm["toString(" + primDesc + ")Ljava/lang/String;"] = function (v) {
				var cv = coerceFn(v);
				return typeof cv === "bigint" ? cv.toString() : String(cv);
			};
			sm["compare(" + primDesc + primDesc + ")I"] = cmpStaticFn;
			sm["compare"] = cmpStaticFn;
			if (isLong) {
				sm["hashCode(J)I"] = function (v) { var u = BigInt.asUintN(64, toBigInt64(v)); return Number((u ^ (u >> 32n)) & 0xffffffffn) | 0; };
			}
			if (staticsExtra && staticsExtra.methods) { Object.assign(sm, staticsExtra.methods); }
			ctx.regClass(clsName, {
				superName: "java/lang/Number",
				interfaces: ["java/lang/Comparable"],
				statics: (staticsExtra && staticsExtra.fields) || {},
				methods: m,
				staticMethods: sm
			});
			numProto = ctx.getProto(clsName);
			if (rt) {
				if (primDesc === "I") { rt._boxInt = function (v) { return boxVal(v | 0); }; }
				else if (primDesc === "J") { rt._boxLong = function (v) { return boxVal(coerceFn(v)); }; }
				else if (primDesc === "B") { rt._boxByte = function (v) { return boxVal((v << 24) >> 24); }; }
				else if (primDesc === "S") { rt._boxShort = function (v) { return boxVal((v << 16) >> 16); }; }
				else if (primDesc === "F") { rt._boxFloat = function (v) { return boxVal(Math.fround(v)); }; }
				else if (primDesc === "D") { rt._boxDouble = function (v) { return boxVal(Number(v)); }; }
			}
			return boxVal;
		}

		// Integer
		var boxIntCached = makeNumWrapper("java/lang/Integer", "I", function (s, r) { return parseJavaIntStrict(s, r, false, 32); }, toInt, {
			fields: { MAX_VALUE: 2147483647, MIN_VALUE: -2147483648, SIZE: 32, BYTES: 4, TYPE: ctx.getClassObj("I") },
			methods: {
				parseInt: function (s, r) { return parseJavaIntStrict(s, r, false, 32); },
				"parseInt(Ljava/lang/String;)I": function (s) { return parseJavaIntStrict(s, 10, false, 32); },
				"parseInt(Ljava/lang/String;I)I": function (s, r) { return parseJavaIntStrict(s, r, false, 32); },
				"parseUnsignedInt(Ljava/lang/String;)I": function (s) { return parseJavaIntStrict(s, 10, true, 32); },
				"parseUnsignedInt(Ljava/lang/String;I)I": function (s, r) { return parseJavaIntStrict(s, r, true, 32); },
				"valueOf(Ljava/lang/String;I)Ljava/lang/Integer;": function (s, r) { return boxIntCached(parseJavaIntStrict(s, r, false, 32)); },
				"toString(II)Ljava/lang/String;": function (n, r) { return toInt(n).toString(toInt(r)); },
				toHexString: function (n) { return (toInt(n) >>> 0).toString(16); },
				"toHexString(I)Ljava/lang/String;": function (n) { return (toInt(n) >>> 0).toString(16); },
				toBinaryString: function (n) { return (toInt(n) >>> 0).toString(2); },
				"toBinaryString(I)Ljava/lang/String;": function (n) { return (toInt(n) >>> 0).toString(2); },
				toOctalString: function (n) { return (toInt(n) >>> 0).toString(8); },
				"toOctalString(I)Ljava/lang/String;": function (n) { return (toInt(n) >>> 0).toString(8); },
				bitCount: function (n) { var v = toInt(n) >>> 0; v = v - ((v >>> 1) & 0x55555555); v = (v & 0x33333333) + ((v >>> 2) & 0x33333333); return (Math.imul((v + (v >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24); },
				"bitCount(I)I": function (n) { var v = toInt(n) >>> 0; v = v - ((v >>> 1) & 0x55555555); v = (v & 0x33333333) + ((v >>> 2) & 0x33333333); return (Math.imul((v + (v >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24); },
				numberOfLeadingZeros: function (n) { return Math.clz32(toInt(n)); },
				"numberOfLeadingZeros(I)I": function (n) { return Math.clz32(toInt(n)); },
				numberOfTrailingZeros: function (n) { var v = toInt(n); if (v === 0) { return 32; } return 31 - Math.clz32(v & -v); },
				"numberOfTrailingZeros(I)I": function (n) { var v = toInt(n); if (v === 0) { return 32; } return 31 - Math.clz32(v & -v); },
				highestOneBit: function (n) { var v = toInt(n); return v === 0 ? 0 : (0x80000000 >>> Math.clz32(v)) | 0; },
				"highestOneBit(I)I": function (n) { var v = toInt(n); return v === 0 ? 0 : (0x80000000 >>> Math.clz32(v)) | 0; },
				lowestOneBit: function (n) { var v = toInt(n); return (v & -v) | 0; },
				"lowestOneBit(I)I": function (n) { var v = toInt(n); return (v & -v) | 0; },
				rotateLeft: function (n, d) { var v = toInt(n), s = toInt(d) & 31; return ((v << s) | (v >>> (32 - s))) | 0; },
				"rotateLeft(II)I": function (n, d) { var v = toInt(n), s = toInt(d) & 31; return ((v << s) | (v >>> (32 - s))) | 0; },
				rotateRight: function (n, d) { var v = toInt(n), s = toInt(d) & 31; return ((v >>> s) | (v << (32 - s))) | 0; },
				"rotateRight(II)I": function (n, d) { var v = toInt(n), s = toInt(d) & 31; return ((v >>> s) | (v << (32 - s))) | 0; },
				reverseBytes: function (n) { var v = toInt(n); return (((v & 0xff) << 24) | ((v & 0xff00) << 8) | ((v >>> 8) & 0xff00) | ((v >>> 24) & 0xff)) | 0; },
				"reverseBytes(I)I": function (n) { var v = toInt(n); return (((v & 0xff) << 24) | ((v & 0xff00) << 8) | ((v >>> 8) & 0xff00) | ((v >>> 24) & 0xff)) | 0; },
				compareUnsigned: function (a, b) { var ua = toInt(a) >>> 0, ub = toInt(b) >>> 0; return ua < ub ? -1 : (ua > ub ? 1 : 0); },
				"compareUnsigned(II)I": function (a, b) { var ua = toInt(a) >>> 0, ub = toInt(b) >>> 0; return ua < ub ? -1 : (ua > ub ? 1 : 0); },
				signum: function (n) { var v = toInt(n); return v > 0 ? 1 : (v < 0 ? -1 : 0); },
				"signum(I)I": function (n) { var v = toInt(n); return v > 0 ? 1 : (v < 0 ? -1 : 0); },
				sum: function (a, b) { return (toInt(a) + toInt(b)) | 0; },
				"sum(II)I": function (a, b) { return (toInt(a) + toInt(b)) | 0; },
				max: function (a, b) { return Math.max(toInt(a), toInt(b)) | 0; },
				"max(II)I": function (a, b) { return Math.max(toInt(a), toInt(b)) | 0; },
				min: function (a, b) { return Math.min(toInt(a), toInt(b)) | 0; },
				"min(II)I": function (a, b) { return Math.min(toInt(a), toInt(b)) | 0; }
			}
		});
		ctx._boxInt = boxIntCached;

		// Long
		var longFields = { SIZE: 64, BYTES: 8, TYPE: ctx.getClassObj("J") };
		Object.defineProperty(longFields, "MAX_VALUE", { enumerable: true, get: function () { return ctx.longMode.useBigInt && typeof BigInt === "function" ? BigInt("9223372036854775807") : 9007199254740991; } });
		Object.defineProperty(longFields, "MIN_VALUE", { enumerable: true, get: function () { return ctx.longMode.useBigInt && typeof BigInt === "function" ? BigInt("-9223372036854775808") : -9007199254740991; } });
		function longNLZ(v) {
			var b = BigInt.asUintN(64, toBigInt64(v));
			if (b === 0n) { return 64; }
			var hi = Number(b >> 32n) >>> 0;
			if (hi !== 0) { return Math.clz32(hi); }
			return 32 + Math.clz32(Number(b & 0xffffffffn) >>> 0);
		}
		function longNTZ(v) {
			var b = BigInt.asUintN(64, toBigInt64(v));
			if (b === 0n) { return 64; }
			var lo = Number(b & 0xffffffffn) | 0;
			if (lo !== 0) { return 31 - Math.clz32(lo & -lo); }
			var hi = Number(b >> 32n) | 0;
			return 32 + (31 - Math.clz32(hi & -hi));
		}
		function longBitCount(v) {
			var b = BigInt.asUintN(64, toBigInt64(v));
			var lo = Number(b & 0xffffffffn) >>> 0;
			var hi = Number(b >> 32n) >>> 0;
			lo = lo - ((lo >>> 1) & 0x55555555); lo = (lo & 0x33333333) + ((lo >>> 2) & 0x33333333);
			hi = hi - ((hi >>> 1) & 0x55555555); hi = (hi & 0x33333333) + ((hi >>> 2) & 0x33333333);
			return (Math.imul((lo + (lo >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24) +
				(Math.imul((hi + (hi >>> 4)) & 0x0f0f0f0f, 0x01010101) >>> 24);
		}
		function longHighestOneBit(v) {
			var b = BigInt.asUintN(64, toBigInt64(v));
			if (b === 0n) { return makeLong(ctx, 0); }
			return makeLong(ctx, BigInt.asIntN(64, 1n << BigInt(63 - longNLZ(b))));
		}
		function longLowestOneBit(v) {
			var b = toBigInt64(v);
			return makeLong(ctx, BigInt.asIntN(64, b & -b));
		}
		function longRotateLeft(v, d) {
			var b = BigInt.asUintN(64, toBigInt64(v));
			var s = BigInt(toInt(d) & 63);
			if (s === 0n) { return makeLong(ctx, BigInt.asIntN(64, b)); }
			return makeLong(ctx, BigInt.asIntN(64, ((b << s) | (b >> (64n - s))) & 0xffffffffffffffffn));
		}
		function longRotateRight(v, d) {
			var b = BigInt.asUintN(64, toBigInt64(v));
			var s = BigInt(toInt(d) & 63);
			if (s === 0n) { return makeLong(ctx, BigInt.asIntN(64, b)); }
			return makeLong(ctx, BigInt.asIntN(64, ((b >> s) | (b << (64n - s))) & 0xffffffffffffffffn));
		}
		function longReverseBytes(v) {
			var b = BigInt.asUintN(64, toBigInt64(v));
			var out = 0n;
			for (var bi = 0; bi < 8; bi++) {
				out = (out << 8n) | (b & 0xffn);
				b >>= 8n;
			}
			return makeLong(ctx, BigInt.asIntN(64, out));
		}
		function longSignum(v) {
			var b = toBigInt64(v);
			return b > 0n ? 1 : (b < 0n ? -1 : 0);
		}
		function longCompareUnsigned(a, b) {
			var ua = BigInt.asUintN(64, toBigInt64(a));
			var ub = BigInt.asUintN(64, toBigInt64(b));
			return ua < ub ? -1 : (ua > ub ? 1 : 0);
		}
		var boxLongCached = makeNumWrapper("java/lang/Long", "J", function (s, r) {
			return parseJavaLongStrict(s, r, false);
		}, function (v) { observeLongArg(ctx, v); return makeLong(ctx, v); }, {
			fields: longFields,
			methods: {
				parseLong: function (s, r) { return parseJavaLongStrict(s, r, false); },
				"parseLong(Ljava/lang/String;)J": function (s) { return parseJavaLongStrict(s, 10, false); },
				"parseLong(Ljava/lang/String;I)J": function (s, r) { return parseJavaLongStrict(s, r, false); },
				parseUnsignedLong: function (s, r) { return parseJavaLongStrict(s, r, true); },
				"parseUnsignedLong(Ljava/lang/String;)J": function (s) { return parseJavaLongStrict(s, 10, true); },
				"parseUnsignedLong(Ljava/lang/String;I)J": function (s, r) { return parseJavaLongStrict(s, r, true); },
				"valueOf(Ljava/lang/String;I)Ljava/lang/Long;": function (s, r) { return boxLongCached(parseJavaLongStrict(s, r, false)); },
				toHexString: function (n) { return typeof n === "bigint" ? BigInt.asUintN(64, n).toString(16) : (Math.trunc(toNum(n)) >>> 0).toString(16); },
				"toHexString(J)Ljava/lang/String;": function (n) { return typeof n === "bigint" ? BigInt.asUintN(64, n).toString(16) : (Math.trunc(toNum(n)) >>> 0).toString(16); },
				toBinaryString: function (n) { return BigInt.asUintN(64, toBigInt64(n)).toString(2); },
				"toBinaryString(J)Ljava/lang/String;": function (n) { return BigInt.asUintN(64, toBigInt64(n)).toString(2); },
				toOctalString: function (n) { return BigInt.asUintN(64, toBigInt64(n)).toString(8); },
				"toOctalString(J)Ljava/lang/String;": function (n) { return BigInt.asUintN(64, toBigInt64(n)).toString(8); },
				toUnsignedString: function (n, r) { return BigInt.asUintN(64, toBigInt64(n)).toString(r ? toInt(r) : 10); },
				"toUnsignedString(J)Ljava/lang/String;": function (n) { return BigInt.asUintN(64, toBigInt64(n)).toString(10); },
				"toUnsignedString(JI)Ljava/lang/String;": function (n, r) { return BigInt.asUintN(64, toBigInt64(n)).toString(toInt(r)); },
				numberOfLeadingZeros: longNLZ,
				"numberOfLeadingZeros(J)I": longNLZ,
				numberOfTrailingZeros: longNTZ,
				"numberOfTrailingZeros(J)I": longNTZ,
				bitCount: longBitCount,
				"bitCount(J)I": longBitCount,
				highestOneBit: longHighestOneBit,
				"highestOneBit(J)J": longHighestOneBit,
				lowestOneBit: longLowestOneBit,
				"lowestOneBit(J)J": longLowestOneBit,
				rotateLeft: longRotateLeft,
				"rotateLeft(JI)J": longRotateLeft,
				rotateRight: longRotateRight,
				"rotateRight(JI)J": longRotateRight,
				reverseBytes: longReverseBytes,
				"reverseBytes(J)J": longReverseBytes,
				signum: longSignum,
				"signum(J)I": longSignum,
				compareUnsigned: longCompareUnsigned,
				"compareUnsigned(JJ)I": longCompareUnsigned,
				sum: function (a, b) { return makeLong(ctx, BigInt.asIntN(64, toBigInt64(a) + toBigInt64(b))); },
				"sum(JJ)J": function (a, b) { return makeLong(ctx, BigInt.asIntN(64, toBigInt64(a) + toBigInt64(b))); },
				max: function (a, b) { var ba = toBigInt64(a), bb = toBigInt64(b); return makeLong(ctx, ba >= bb ? ba : bb); },
				"max(JJ)J": function (a, b) { var ba = toBigInt64(a), bb = toBigInt64(b); return makeLong(ctx, ba >= bb ? ba : bb); },
				min: function (a, b) { var ba = toBigInt64(a), bb = toBigInt64(b); return makeLong(ctx, ba <= bb ? ba : bb); },
				"min(JJ)J": function (a, b) { var ba = toBigInt64(a), bb = toBigInt64(b); return makeLong(ctx, ba <= bb ? ba : bb); }
			}
		});

		// Float
		var f32Buf = new ArrayBuffer(4);
		var f32View = new Float32Array(f32Buf);
		var i32View = new Int32Array(f32Buf);
		makeNumWrapper("java/lang/Float", "F", function (s) { return Math.fround(parseJavaDoubleStrict(s)); }, function (v) { return Math.fround(toNum(v)); }, {
			fields: { MAX_VALUE: 3.4028235e38, MIN_VALUE: 1.4e-45, NaN: NaN, POSITIVE_INFINITY: Infinity, NEGATIVE_INFINITY: -Infinity, SIZE: 32, BYTES: 4, TYPE: ctx.getClassObj("F") },
			methods: {
				parseFloat: function (s) { return Math.fround(parseJavaDoubleStrict(s)); },
				"parseFloat(Ljava/lang/String;)F": function (s) { return Math.fround(parseJavaDoubleStrict(s)); },
				isNaN: function (v) { return isNaN(toNum(v)); },
				"isNaN(F)Z": function (v) { return isNaN(toNum(v)); },
				isInfinite: function (v) { var n = toNum(v); return n === Infinity || n === -Infinity; },
				"isInfinite(F)Z": function (v) { var n = toNum(v); return n === Infinity || n === -Infinity; },
				isFinite: function (v) { return isFinite(toNum(v)); },
				"isFinite(F)Z": function (v) { return isFinite(toNum(v)); },
				floatToIntBits: function (v) { f32View[0] = toNum(v); return i32View[0]; },
				"floatToIntBits(F)I": function (v) { f32View[0] = toNum(v); return i32View[0]; },
				floatToRawIntBits: function (v) { f32View[0] = toNum(v); return i32View[0]; },
				"floatToRawIntBits(F)I": function (v) { f32View[0] = toNum(v); return i32View[0]; },
				intBitsToFloat: function (i) { i32View[0] = toInt(i); return f32View[0]; },
				"intBitsToFloat(I)F": function (i) { i32View[0] = toInt(i); return f32View[0]; }
			}
		});

		// Double
		var f64Buf = new ArrayBuffer(8);
		var f64View = new Float64Array(f64Buf);
		var u32View = new Uint32Array(f64Buf);
		makeNumWrapper("java/lang/Double", "D", parseJavaDoubleStrict, toNum, {
			fields: { MAX_VALUE: Number.MAX_VALUE, MIN_VALUE: Number.MIN_VALUE, NaN: NaN, POSITIVE_INFINITY: Infinity, NEGATIVE_INFINITY: -Infinity, SIZE: 64, BYTES: 8, TYPE: ctx.getClassObj("D") },
			methods: {
				parseDouble: function (s) { return parseJavaDoubleStrict(s); },
				"parseDouble(Ljava/lang/String;)D": function (s) { return parseJavaDoubleStrict(s); },
				isNaN: function (v) { return isNaN(toNum(v)); },
				"isNaN(D)Z": function (v) { return isNaN(toNum(v)); },
				isInfinite: function (v) { var n = toNum(v); return n === Infinity || n === -Infinity; },
				"isInfinite(D)Z": function (v) { var n = toNum(v); return n === Infinity || n === -Infinity; },
				isFinite: function (v) { return isFinite(toNum(v)); },
				"isFinite(D)Z": function (v) { return isFinite(toNum(v)); },
				doubleToLongBits: function (v) {
					f64View[0] = toNum(v);
					if (ctx.longMode.useBigInt && typeof BigInt === "function") {
						return BigInt.asIntN(64, (BigInt(u32View[1]) << BigInt(32)) | BigInt(u32View[0]));
					}
					return (u32View[1] | 0) * 4294967296 + u32View[0];
				},
				"doubleToLongBits(D)J": function (v) { return ctx.nativeDefs["java/lang/Double"].staticMethods.doubleToLongBits(v); },
				doubleToRawLongBits: function (v) { return ctx.nativeDefs["java/lang/Double"].staticMethods.doubleToLongBits(v); },
				"doubleToRawLongBits(D)J": function (v) { return ctx.nativeDefs["java/lang/Double"].staticMethods.doubleToLongBits(v); },
				longBitsToDouble: function (bits) {
					if (typeof bits === "bigint") {
						u32View[0] = Number(bits & BigInt(0xffffffff));
						u32View[1] = Number((bits >> BigInt(32)) & BigInt(0xffffffff));
					} else {
						u32View[0] = bits >>> 0;
						u32View[1] = Math.floor(bits / 4294967296) >>> 0;
					}
					return f64View[0];
				},
				"longBitsToDouble(J)D": function (b) { return ctx.nativeDefs["java/lang/Double"].staticMethods.longBitsToDouble(b); }
			}
		});

		// Byte & Short
		makeNumWrapper("java/lang/Byte", "B", function (s, r) { return parseJavaIntStrict(s, r, false, 8); }, function (v) { return (toInt(v) << 24) >> 24; }, {
			fields: { MAX_VALUE: 127, MIN_VALUE: -128, SIZE: 8, BYTES: 1, TYPE: ctx.getClassObj("B") },
			methods: {
				parseByte: function (s, r) { return parseJavaIntStrict(s, r, false, 8); },
				"parseByte(Ljava/lang/String;)B": function (s) { return parseJavaIntStrict(s, 10, false, 8); },
				"parseByte(Ljava/lang/String;I)B": function (s, r) { return parseJavaIntStrict(s, r, false, 8); },
				toUnsignedInt: function (b) { return toInt(b) & 0xff; },
				"toUnsignedInt(B)I": function (b) { return toInt(b) & 0xff; }
			}
		});
		makeNumWrapper("java/lang/Short", "S", function (s, r) { return parseJavaIntStrict(s, r, false, 16); }, function (v) { return (toInt(v) << 16) >> 16; }, {
			fields: { MAX_VALUE: 32767, MIN_VALUE: -32768, SIZE: 16, BYTES: 2, TYPE: ctx.getClassObj("S") },
			methods: {
				parseShort: function (s, r) { return parseJavaIntStrict(s, r, false, 16); },
				"parseShort(Ljava/lang/String;)S": function (s) { return parseJavaIntStrict(s, 10, false, 16); },
				"parseShort(Ljava/lang/String;I)S": function (s, r) { return parseJavaIntStrict(s, r, false, 16); },
				toUnsignedInt: function (s) { return toInt(s) & 0xffff; },
				"toUnsignedInt(S)I": function (s) { return toInt(s) & 0xffff; }
			}
		});

		// Boolean
		function boolValOf(o) { return toBool(o && o._boolValue !== undefined ? o._boolValue : (o ? o.value : false)); }
		var boolTrue = null, boolFalse = null;
		var boolMethods = {
			"<init>": function (v) { var b = isJavaString(v) ? toJsStr(v).toLowerCase() === "true" : toBool(v); this._boolValue = b; this.value = b ? 1 : 0; },
			"<init>(Z)V": function (v) { var b = toBool(v); this._boolValue = b; this.value = b ? 1 : 0; },
			"<init>(Ljava/lang/String;)V": function (s) { var b = toJsStr(s).toLowerCase() === "true"; this._boolValue = b; this.value = b ? 1 : 0; },
			booleanValue: function () { return boolValOf(this); },
			"booleanValue()Z": function () { return boolValOf(this); },
			toString: function () { return boolValOf(this) ? "true" : "false"; },
			"toString()Ljava/lang/String;": function () { return boolValOf(this) ? "true" : "false"; },
			equals: function (o) { return !!(o && getClassNameOf(o) === "java/lang/Boolean" && boolValOf(o) === boolValOf(this)); },
			"equals(Ljava/lang/Object;)Z": function (o) { return !!(o && getClassNameOf(o) === "java/lang/Boolean" && boolValOf(o) === boolValOf(this)); },
			hashCode: function () { return boolValOf(this) ? 1231 : 1237; },
			"hashCode()I": function () { return boolValOf(this) ? 1231 : 1237; },
			compareTo: function (o) { var a = boolValOf(this), b = boolValOf(o); return a === b ? 0 : (a ? 1 : -1); },
			"compareTo(Ljava/lang/Boolean;)I": function (o) { var a = boolValOf(this), b = boolValOf(o); return a === b ? 0 : (a ? 1 : -1); }
		};
		var boolStatics = {
			parseBoolean: function (s) { return s !== null && s !== undefined && toJsStr(s).toLowerCase() === "true"; },
			"parseBoolean(Ljava/lang/String;)Z": function (s) { return s !== null && s !== undefined && toJsStr(s).toLowerCase() === "true"; },
			getBoolean: function (name) { var k = toJsStr(name); return k ? String(ctx.sysProps[k] || "").toLowerCase() === "true" : false; },
			"getBoolean(Ljava/lang/String;)Z": function (name) { var k = toJsStr(name); return k ? String(ctx.sysProps[k] || "").toLowerCase() === "true" : false; },
			"valueOf(Z)Ljava/lang/Boolean;": function (z) { return toBool(z) ? boolTrue : boolFalse; },
			"valueOf(Ljava/lang/String;)Ljava/lang/Boolean;": function (s) { return (s && toJsStr(s).toLowerCase() === "true") ? boolTrue : boolFalse; },
			valueOf: function (v) { return (isJavaString(v) ? toJsStr(v).toLowerCase() === "true" : toBool(v)) ? boolTrue : boolFalse; },
			"toString(Z)Ljava/lang/String;": function (z) { return toBool(z) ? "true" : "false"; },
			compare: function (a, b) { var x = toBool(a), y = toBool(b); return x === y ? 0 : (x ? 1 : -1); },
			"compare(ZZ)I": function (a, b) { var x = toBool(a), y = toBool(b); return x === y ? 0 : (x ? 1 : -1); },
			logicalAnd: function (a, b) { return toBool(a) && toBool(b); },
			logicalOr: function (a, b) { return toBool(a) || toBool(b); },
			logicalXor: function (a, b) { return toBool(a) !== toBool(b); }
		};
		var boolFieldMap = { TYPE: ctx.getClassObj("Z") };
		ctx.regClass("java/lang/Boolean", { interfaces: ["java/io/Serializable", "java/lang/Comparable"], statics: boolFieldMap, methods: boolMethods, staticMethods: boolStatics });
		boolTrue = ctx.makeObj("java/lang/Boolean", { _boolValue: true, value: 1 });
		boolFalse = ctx.makeObj("java/lang/Boolean", { _boolValue: false, value: 0 });
		ctx.setStaticField("java/lang/Boolean", "TRUE", boolTrue);
		ctx.setStaticField("java/lang/Boolean", "FALSE", boolFalse);

		// Character + Character$Subset + Character$UnicodeBlock
		function charValOf(o) { return toCharCode(o && o._charValue !== undefined ? o._charValue : (o ? o.value : 0)); }
		function isCharLetter(v) {
			if ((v >= 65 && v <= 90) || (v >= 97 && v <= 122)) { return true; }
			if (v < 128) { return false; }
			var ch = String.fromCharCode(v);
			return ch.toLowerCase() !== ch.toUpperCase();
		}
		function isCharWhitespace(v) {
			return v === 32 || (v >= 9 && v <= 13) || (v >= 28 && v <= 31) || v === 0x1680 || (v >= 0x2000 && v <= 0x200a && v !== 0x2007) || v === 0x2028 || v === 0x2029 || v === 0x205f || v === 0x3000;
		}
		function isCharISOControl(v) { return (v >= 0 && v <= 0x1f) || (v >= 0x7f && v <= 0x9f); }
		var charMethods = {
			"<init>": function (c) { var v = toCharCode(c); this._charValue = v; this.value = v; },
			"<init>(C)V": function (c) { var v = toCharCode(c); this._charValue = v; this.value = v; },
			charValue: function () { return charValOf(this); },
			"charValue()C": function () { return charValOf(this); },
			toString: function () { return String.fromCharCode(charValOf(this)); },
			"toString()Ljava/lang/String;": function () { return String.fromCharCode(charValOf(this)); },
			equals: function (o) { return !!(o && getClassNameOf(o) === "java/lang/Character" && charValOf(o) === charValOf(this)); },
			"equals(Ljava/lang/Object;)Z": function (o) { return !!(o && getClassNameOf(o) === "java/lang/Character" && charValOf(o) === charValOf(this)); },
			hashCode: function () { return charValOf(this); },
			"hashCode()I": function () { return charValOf(this); }
		};
		var charBoxCache = new Array(128);
		function boxCharCached(c) {
			var v = toCharCode(c);
			if (v >= 0 && v <= 127) {
				return charBoxCache[v] || (charBoxCache[v] = ctx.makeObj("java/lang/Character", { _charValue: v, value: v }));
			}
			return ctx.makeObj("java/lang/Character", { _charValue: v, value: v });
		}
		var charStatics = {
			valueOf: boxCharCached,
			"valueOf(C)Ljava/lang/Character;": boxCharCached,
			"toString(C)Ljava/lang/String;": function (c) { return String.fromCharCode(toCharCode(c)); },
			"toString(I)Ljava/lang/String;": function (cp) { return String.fromCodePoint(toInt(cp) & 0x1fffff); },
			isDigit: function (c) { var v = toCharCode(c); return v >= 48 && v <= 57; },
			"isDigit(C)Z": function (c) { var v = toCharCode(c); return v >= 48 && v <= 57; },
			"isDigit(I)Z": function (c) { var v = toInt(c); return v >= 48 && v <= 57; },
			isLetter: function (c) { return isCharLetter(toCharCode(c)); },
			"isLetter(C)Z": function (c) { return isCharLetter(toCharCode(c)); },
			"isLetter(I)Z": function (c) { return isCharLetter(toInt(c)); },
			isLetterOrDigit: function (c) { var v = toCharCode(c); return (v >= 48 && v <= 57) || isCharLetter(v); },
			"isLetterOrDigit(C)Z": function (c) { var v = toCharCode(c); return (v >= 48 && v <= 57) || isCharLetter(v); },
			"isLetterOrDigit(I)Z": function (c) { var v = toInt(c); return (v >= 48 && v <= 57) || isCharLetter(v); },
			isWhitespace: function (c) { return isCharWhitespace(toCharCode(c)); },
			"isWhitespace(C)Z": function (c) { return isCharWhitespace(toCharCode(c)); },
			"isWhitespace(I)Z": function (c) { return isCharWhitespace(toInt(c)); },
			isSpaceChar: function (c) { var v = toCharCode(c); return v === 32 || v === 0xa0 || v === 0x1680 || (v >= 0x2000 && v <= 0x200a) || v === 0x2028 || v === 0x2029 || v === 0x202f || v === 0x205f || v === 0x3000; },
			"isSpaceChar(C)Z": function (c) { var v = toCharCode(c); return v === 32 || v === 0xa0 || v === 0x1680 || (v >= 0x2000 && v <= 0x200a) || v === 0x2028 || v === 0x2029 || v === 0x202f || v === 0x205f || v === 0x3000; },
			isISOControl: function (c) { return isCharISOControl(toCharCode(c)); },
			"isISOControl(C)Z": function (c) { return isCharISOControl(toCharCode(c)); },
			"isISOControl(I)Z": function (c) { return isCharISOControl(toInt(c)); },
			isDefined: function (c) { var v = toCharCode(c); return v < 0xd800 || v > 0xdfff; },
			"isDefined(C)Z": function (c) { var v = toCharCode(c); return v < 0xd800 || v > 0xdfff; },
			isSurrogate: function (c) { var v = toCharCode(c); return v >= 0xd800 && v <= 0xdfff; },
			"isSurrogate(C)Z": function (c) { var v = toCharCode(c); return v >= 0xd800 && v <= 0xdfff; },
			isHighSurrogate: function (c) { var v = toCharCode(c); return v >= 0xd800 && v <= 0xdbff; },
			"isHighSurrogate(C)Z": function (c) { var v = toCharCode(c); return v >= 0xd800 && v <= 0xdbff; },
			isLowSurrogate: function (c) { var v = toCharCode(c); return v >= 0xdc00 && v <= 0xdfff; },
			"isLowSurrogate(C)Z": function (c) { var v = toCharCode(c); return v >= 0xdc00 && v <= 0xdfff; },
			isUpperCase: function (c) { var v = toCharCode(c); if (v < 128) { return v >= 65 && v <= 90; } var ch = String.fromCharCode(v); return ch !== ch.toLowerCase() && ch === ch.toUpperCase(); },
			"isUpperCase(C)Z": function (c) { var v = toCharCode(c); if (v < 128) { return v >= 65 && v <= 90; } var ch = String.fromCharCode(v); return ch !== ch.toLowerCase() && ch === ch.toUpperCase(); },
			isLowerCase: function (c) { var v = toCharCode(c); if (v < 128) { return v >= 97 && v <= 122; } var ch = String.fromCharCode(v); return ch !== ch.toUpperCase() && ch === ch.toLowerCase(); },
			"isLowerCase(C)Z": function (c) { var v = toCharCode(c); if (v < 128) { return v >= 97 && v <= 122; } var ch = String.fromCharCode(v); return ch !== ch.toUpperCase() && ch === ch.toLowerCase(); },
			toLowerCase: function (c) { var v = toCharCode(c); if (v < 128) { return (v >= 65 && v <= 90) ? (v + 32) : v; } return String.fromCharCode(v).toLowerCase().charCodeAt(0); },
			"toLowerCase(C)C": function (c) { var v = toCharCode(c); if (v < 128) { return (v >= 65 && v <= 90) ? (v + 32) : v; } return String.fromCharCode(v).toLowerCase().charCodeAt(0); },
			toUpperCase: function (c) { var v = toCharCode(c); if (v < 128) { return (v >= 97 && v <= 122) ? (v - 32) : v; } return String.fromCharCode(v).toUpperCase().charCodeAt(0); },
			"toUpperCase(C)C": function (c) { var v = toCharCode(c); if (v < 128) { return (v >= 97 && v <= 122) ? (v - 32) : v; } return String.fromCharCode(v).toUpperCase().charCodeAt(0); },
			compare: function (a, b) { return toCharCode(a) - toCharCode(b); },
			"compare(CC)I": function (a, b) { return toCharCode(a) - toCharCode(b); },
			digit: function (c, r) {
				var v = toCharCode(c), rad = toInt(r);
				if (rad < 2 || rad > 36) { return -1; }
				var d = -1;
				if (v >= 48 && v <= 57) { d = v - 48; }
				else if (v >= 65 && v <= 90) { d = v - 55; }
				else if (v >= 97 && v <= 122) { d = v - 87; }
				return d < rad ? d : -1;
			},
			"digit(CI)I": function (c, r) { return charStatics.digit(c, r); },
			"digit(II)I": function (c, r) { return charStatics.digit(c, r); },
			forDigit: function (d, r) {
				var dig = toInt(d), rad = toInt(r);
				if (dig < 0 || dig >= rad || rad < 2 || rad > 36) { return 0; }
				return dig < 10 ? (48 + dig) : (87 + dig);
			},
			"forDigit(II)C": function (d, r) { return charStatics.forDigit(d, r); }
		};
		ctx.regClass("java/lang/Character", {
			interfaces: ["java/io/Serializable", "java/lang/Comparable"],
			statics: { MIN_VALUE: 0, MAX_VALUE: 65535, SIZE: 16, BYTES: 2, MIN_RADIX: 2, MAX_RADIX: 36, TYPE: ctx.getClassObj("C") },
			methods: charMethods,
			staticMethods: charStatics
		});
		if (rt) { rt._boxChar = boxCharCached; }
		ctx.regClass("java/lang/Character$Subset", {
			methods: {
				"<init>": function (n) { this._name = toJsStr(n || ""); },
				toString: function () { return this._name || ""; },
				"toString()Ljava/lang/String;": function () { return this._name || ""; },
				equals: function (o) { return this === o; },
				"equals(Ljava/lang/Object;)Z": function (o) { return this === o; },
				hashCode: function () { return getIdentityHash(this); },
				"hashCode()I": function () { return getIdentityHash(this); }
			}
		});
		var ubRanges = [
			[0x0000, 0x007f, "BASIC_LATIN"],
			[0x0080, 0x00ff, "LATIN_1_SUPPLEMENT"],
			[0x0100, 0x017f, "LATIN_EXTENDED_A"],
			[0x0180, 0x024f, "LATIN_EXTENDED_B"],
			[0x0250, 0x02af, "IPA_EXTENSIONS"],
			[0x02b0, 0x02ff, "SPACING_MODIFIER_LETTERS"],
			[0x0300, 0x036f, "COMBINING_DIACRITICAL_MARKS"],
			[0x0370, 0x03ff, "GREEK"],
			[0x0400, 0x04ff, "CYRILLIC"],
			[0x0500, 0x052f, "CYRILLIC_SUPPLEMENTARY"],
			[0x0530, 0x058f, "ARMENIAN"],
			[0x0590, 0x05ff, "HEBREW"],
			[0x0600, 0x06ff, "ARABIC"],
			[0x0900, 0x097f, "DEVANAGARI"],
			[0x0e00, 0x0e7f, "THAI"],
			[0x1e00, 0x1eff, "LATIN_EXTENDED_ADDITIONAL"],
			[0x2000, 0x206f, "GENERAL_PUNCTUATION"],
			[0x2070, 0x209f, "SUPERSCRIPTS_AND_SUBSCRIPTS"],
			[0x20a0, 0x20cf, "CURRENCY_SYMBOLS"],
			[0x2100, 0x214f, "LETTERLIKE_SYMBOLS"],
			[0x2150, 0x218f, "NUMBER_FORMS"],
			[0x2190, 0x21ff, "ARROWS"],
			[0x2200, 0x22ff, "MATHEMATICAL_OPERATORS"],
			[0x2300, 0x23ff, "MISCELLANEOUS_TECHNICAL"],
			[0x2500, 0x257f, "BOX_DRAWING"],
			[0x2580, 0x259f, "BLOCK_ELEMENTS"],
			[0x25a0, 0x25ff, "GEOMETRIC_SHAPES"],
			[0x2600, 0x26ff, "MISCELLANEOUS_SYMBOLS"],
			[0x2700, 0x27bf, "DINGBATS"],
			[0x3000, 0x303f, "CJK_SYMBOLS_AND_PUNCTUATION"],
			[0x3040, 0x309f, "HIRAGANA"],
			[0x30a0, 0x30ff, "KATAKANA"],
			[0x4e00, 0x9fff, "CJK_UNIFIED_IDEOGRAPHS"],
			[0xac00, 0xd7af, "HANGUL_SYLLABLES"],
			[0xd800, 0xdb7f, "HIGH_SURROGATES"],
			[0xdb80, 0xdbff, "HIGH_PRIVATE_USE_SURROGATES"],
			[0xdc00, 0xdfff, "LOW_SURROGATES"],
			[0xe000, 0xf8ff, "PRIVATE_USE_AREA"],
			[0xfe00, 0xfe0f, "VARIATION_SELECTORS"],
			[0xff00, 0xffef, "HALFWIDTH_AND_FULLWIDTH_FORMS"],
			[0xfff0, 0xffff, "SPECIALS"]
		];
		var ubStatics = {};
		var ubByName = Object.create(null);
		var ubRangeStarts = new Int32Array(ubRanges.length);
		var ubRangeEnds = new Int32Array(ubRanges.length);
		var ubRangeObjs = new Array(ubRanges.length);
		function unicodeBlockOf(cp) {
			var v = toInt(cp);
			if (v < 0 || v > 0x10ffff) { return null; }
			if (v <= 0x007f) { return ubRangeObjs[0]; }
			if (v <= 0x00ff) { return ubRangeObjs[1]; }
			var lo = 2, hi = ubRangeStarts.length - 1;
			while (lo <= hi) {
				var mid = (lo + hi) >>> 1;
				if (v < ubRangeStarts[mid]) { hi = mid - 1; }
				else if (v > ubRangeEnds[mid]) { lo = mid + 1; }
				else { return ubRangeObjs[mid]; }
			}
			return null;
		}
		ctx.regClass("java/lang/Character$UnicodeBlock", {
			superName: "java/lang/Character$Subset",
			statics: ubStatics,
			staticMethods: {
				of: unicodeBlockOf,
				"of(C)Ljava/lang/Character$UnicodeBlock;": unicodeBlockOf,
				"of(I)Ljava/lang/Character$UnicodeBlock;": unicodeBlockOf,
				forName: function (n) {
					var key = toJsStr(n || "").trim().toUpperCase().replace(/[\s-]+/g, "_");
					return ubByName[key] || ubStatics.BASIC_LATIN;
				},
				"forName(Ljava/lang/String;)Ljava/lang/Character$UnicodeBlock;": function (n) {
					var key = toJsStr(n || "").trim().toUpperCase().replace(/[\s-]+/g, "_");
					return ubByName[key] || ubStatics.BASIC_LATIN;
				}
			}
		});
		for (var ubi = 0; ubi < ubRanges.length; ubi++) {
			var ubName = ubRanges[ubi][2];
			var ubObj = ctx.makeObj("java/lang/Character$UnicodeBlock", { _name: ubName });
			ubRangeStarts[ubi] = ubRanges[ubi][0];
			ubRangeEnds[ubi] = ubRanges[ubi][1];
			ubRangeObjs[ubi] = ubObj;
			ubStatics[ubName] = ubObj;
			ubByName[ubName] = ubObj;
			ctx.setStaticField("java/lang/Character$UnicodeBlock", ubName, ubObj);
		}
		ubStatics.SURROGATES_AREA = ubStatics.HIGH_SURROGATES;
		ctx.setStaticField("java/lang/Character$UnicodeBlock", "SURROGATES_AREA", ubStatics.HIGH_SURROGATES);

		var enumMethods = {};
		addOverloads(enumMethods, function (name, ord) { var s = toJsStr(name); this._enumName = s; this._name = s; this._ordinal = toInt(ord); }, ["<init>", "<init>(Ljava/lang/String;I)V"]);
		addOverloads(enumMethods, function () { return this._enumName || this._name || ""; }, ["name", "name()Ljava/lang/String;", "toString", "toString()Ljava/lang/String;"]);
		addOverloads(enumMethods, function () { return this._ordinal | 0; }, ["ordinal", "ordinal()I"]);
		addOverloads(enumMethods, function (other) { return (this._ordinal | 0) - (other ? (other._ordinal | 0) : 0); }, ["compareTo", "compareTo(Ljava/lang/Enum;)I", "compareTo(Ljava/lang/Object;)I"]);
		addOverloads(enumMethods, function () { return ctx.getClassObj(getClassNameOf(this)); }, ["getDeclaringClass", "getDeclaringClass()Ljava/lang/Class;"]);
		var enumStatics = {};
		addOverloads(enumStatics, function (enumCls, name) {
			var cn = enumCls && (enumCls._internalName || enumCls._name) ? (enumCls._internalName || enumCls._name) : toJsStr(enumCls);
			var target = toJsStr(name);
			var def = ctx.nativeDefs[cn];
			if (def && def.statics && def.statics[target]) { return def.statics[target]; }
			if (rt && rt.definedClasses && rt.definedClasses.has(cn)) {
				var dc = rt.definedClasses.get(cn);
				if (dc && dc.staticFields && dc.staticFields[target]) { return dc.staticFields[target]; }
			}
			if (rt && rt.classes) {
				var cObj = typeof rt.classes.get === "function" ? rt.classes.get(cn) : rt.classes[cn];
				if (cObj && cObj.statics && cObj.statics[target]) { return cObj.statics[target]; }
			}
			return null;
		}, ["valueOf", "valueOf(Ljava/lang/Class;Ljava/lang/String;)Ljava/lang/Enum;"]);
		ctx.regClass("java/lang/Enum", { interfaces: ["java/lang/Comparable", "java/io/Serializable"], methods: enumMethods, staticMethods: enumStatics });

		var recordMethods = {};
		addOverloads(recordMethods, function () {}, ["<init>", "<init>()V"]);
		addOverloads(recordMethods, function (other) {
			if (this === other) { return true; }
			if (!other || getClassNameOf(this) !== getClassNameOf(other)) { return false; }
			var keys = Object.keys(this);
			for (var i = 0; i < keys.length; i++) {
				var k = keys[i];
				if (k.charAt(0) === "_" || k.charAt(0) === "$") { continue; }
				if (!javaEquals(rt, this[k], other[k])) { return false; }
			}
			return true;
		}, ["equals", "equals(Ljava/lang/Object;)Z"]);
		addOverloads(recordMethods, function () {
			var h = 1, keys = Object.keys(this);
			for (var i = 0; i < keys.length; i++) {
				var k = keys[i];
				if (k.charAt(0) === "_" || k.charAt(0) === "$") { continue; }
				h = (Math.imul(h, 31) + javaHashCode(rt, this[k])) | 0;
			}
			return h;
		}, ["hashCode", "hashCode()I"]);
		addOverloads(recordMethods, function () {
			var simple = getClassNameOf(this).split("/").pop();
			var parts = [], keys = Object.keys(this);
			for (var i = 0; i < keys.length; i++) {
				var k = keys[i];
				if (k.charAt(0) === "_" || k.charAt(0) === "$") { continue; }
				parts.push(k + "=" + javaToString(rt, this[k]));
			}
			return simple + "[" + parts.join(", ") + "]";
		}, ["toString", "toString()Ljava/lang/String;"]);
		ctx.regClass("java/lang/Record", { methods: recordMethods });

		var throwableMethods = {};
		throwableMethods["<init>()V"] = function () { this.detailMessage = null; this._message = null; this.cause = null; this._cause = null; this._stack = (new Error()).stack || ""; };
		throwableMethods["<init>(Ljava/lang/String;)V"] = function (m) { var s = m === null || m === undefined ? null : toJsStr(m); this.detailMessage = s; this._message = s; this.cause = null; this._cause = null; this._stack = (new Error(s || "")).stack || ""; };
		throwableMethods["<init>(Ljava/lang/String;Ljava/lang/Throwable;)V"] = function (m, c) { var s = m === null || m === undefined ? null : toJsStr(m); this.detailMessage = s; this._message = s; this.cause = c || null; this._cause = c || null; this._stack = (new Error(s || "")).stack || ""; };
		throwableMethods["<init>(Ljava/lang/Throwable;)V"] = function (c) { var s = c ? javaToString(rt, c) : null; this.detailMessage = s; this._message = s; this.cause = c || null; this._cause = c || null; this._stack = (new Error(s || "")).stack || ""; };
		throwableMethods["<init>"] = function (a, b) {
			if (arguments.length === 0) { throwableMethods["<init>()V"].call(this); }
			else if (arguments.length === 1) {
				if (isJavaString(a)) { throwableMethods["<init>(Ljava/lang/String;)V"].call(this, a); }
				else { throwableMethods["<init>(Ljava/lang/Throwable;)V"].call(this, a); }
			} else { throwableMethods["<init>(Ljava/lang/String;Ljava/lang/Throwable;)V"].call(this, a, b); }
		};
		addOverloads(throwableMethods, function () { var m = this.detailMessage !== undefined ? this.detailMessage : this._message; return m != null ? m : null; }, ["getMessage", "getMessage()Ljava/lang/String;", "getLocalizedMessage", "getLocalizedMessage()Ljava/lang/String;"]);
		addOverloads(throwableMethods, function () { return this.cause || this._cause || null; }, ["getCause", "getCause()Ljava/lang/Throwable;"]);
		addOverloads(throwableMethods, function (c) { this.cause = c; this._cause = c; return this; }, ["initCause", "initCause(Ljava/lang/Throwable;)Ljava/lang/Throwable;"]);
		addOverloads(throwableMethods, function () { return this; }, ["fillInStackTrace", "fillInStackTrace()Ljava/lang/Throwable;"]);
		addOverloads(throwableMethods, function () {
			var cls = getClassNameOf(this).replace(/\//g, ".");
			var m = this.detailMessage !== undefined ? this.detailMessage : this._message;
			return m != null ? (cls + ": " + m) : cls;
		}, ["toString", "toString()Ljava/lang/String;"]);
		addOverloads(throwableMethods, function (stream) {
			var msg = throwableMethods.toString.call(this);
			if (stream && typeof stream.println === "function") { stream.println(msg); }
			else { console.error("[jvm] " + msg + (this._stack ? "\n" + this._stack : "")); }
		}, ["printStackTrace", "printStackTrace()V", "printStackTrace(Ljava/io/PrintStream;)V", "printStackTrace(Ljava/io/PrintWriter;)V"]);
		ctx.regClass("java/lang/Throwable", { interfaces: ["java/io/Serializable"], methods: throwableMethods });

		var exceptionSubclasses = [
			["java/lang/Exception", "java/lang/Throwable"],
			["java/lang/Error", "java/lang/Throwable"],
			["java/lang/RuntimeException", "java/lang/Exception"],
			["java/lang/NullPointerException", "java/lang/RuntimeException"],
			["java/lang/IllegalArgumentException", "java/lang/RuntimeException"],
			["java/lang/IllegalStateException", "java/lang/RuntimeException"],
			["java/lang/IndexOutOfBoundsException", "java/lang/RuntimeException"],
			["java/lang/ArrayIndexOutOfBoundsException", "java/lang/IndexOutOfBoundsException"],
			["java/lang/StringIndexOutOfBoundsException", "java/lang/IndexOutOfBoundsException"],
			["java/lang/ClassCastException", "java/lang/RuntimeException"],
			["java/lang/UnsupportedOperationException", "java/lang/RuntimeException"],
			["java/lang/NumberFormatException", "java/lang/IllegalArgumentException"],
			["java/lang/ArithmeticException", "java/lang/RuntimeException"],
			["java/util/NoSuchElementException", "java/lang/RuntimeException"],
			["java/util/ConcurrentModificationException", "java/lang/RuntimeException"],
			["java/lang/ReflectiveOperationException", "java/lang/Exception"],
			["java/lang/ClassNotFoundException", "java/lang/ReflectiveOperationException"],
			["java/lang/NoSuchMethodException", "java/lang/ReflectiveOperationException"],
			["java/lang/NoSuchFieldException", "java/lang/ReflectiveOperationException"],
			["java/lang/InterruptedException", "java/lang/Exception"],
			["java/lang/AssertionError", "java/lang/Error"],
			["java/lang/StackOverflowError", "java/lang/Error"],
			["java/lang/OutOfMemoryError", "java/lang/Error"],
			["java/io/IOException", "java/lang/Exception"],
			["java/io/FileNotFoundException", "java/io/IOException"],
			["java/io/UncheckedIOException", "java/lang/RuntimeException"],
			["java/nio/file/NoSuchFileException", "java/io/IOException"],
			["com/google/gson/JsonParseException", "java/lang/RuntimeException"],
			["com/google/gson/JsonSyntaxException", "com/google/gson/JsonParseException"],
			["com/mojang/brigadier/exceptions/CommandSyntaxException", "java/lang/Exception"]
		];
		for (var ei = 0; ei < exceptionSubclasses.length; ei++) {
			ctx.regClass(exceptionSubclasses[ei][0], { superName: exceptionSubclasses[ei][1], methods: {
				"<init>": throwableMethods["<init>"],
				"<init>()V": throwableMethods["<init>()V"],
				"<init>(Ljava/lang/String;)V": throwableMethods["<init>(Ljava/lang/String;)V"],
				"<init>(Ljava/lang/String;Ljava/lang/Throwable;)V": throwableMethods["<init>(Ljava/lang/String;Ljava/lang/Throwable;)V"],
				"<init>(Ljava/lang/Throwable;)V": throwableMethods["<init>(Ljava/lang/Throwable;)V"]
			} });
		}
	}

	function installJavaIoAndSystem(ctx) {
		var rt = ctx.rt;

		var charsetMethods = {};
		addOverloads(charsetMethods, function () { return this._charsetName || "UTF-8"; }, ["name", "name()Ljava/lang/String;", "displayName", "displayName()Ljava/lang/String;", "toString", "toString()Ljava/lang/String;"]);
		addOverloads(charsetMethods, function (o) { return !!(o && o._charsetName === this._charsetName); }, ["equals", "equals(Ljava/lang/Object;)Z"]);
		addOverloads(charsetMethods, function () { return javaStringHash(this._charsetName || "UTF-8"); }, ["hashCode", "hashCode()I"]);
		var charsetStatics = {};
		addOverloads(charsetStatics, function (n) { return ctx.makeObj("java/nio/charset/Charset", { _charsetName: toJsStr(n).toUpperCase() }); }, ["forName", "forName(Ljava/lang/String;)Ljava/nio/charset/Charset;"]);
		addOverloads(charsetStatics, function () { return stdUtf8; }, ["defaultCharset", "defaultCharset()Ljava/nio/charset/Charset;"]);
		ctx.regClass("java/nio/charset/Charset", { methods: charsetMethods, staticMethods: charsetStatics });
		var stdUtf8 = ctx.makeObj("java/nio/charset/Charset", { _charsetName: "UTF-8" });
		var stdLatin1 = ctx.makeObj("java/nio/charset/Charset", { _charsetName: "ISO-8859-1" });
		var stdAscii = ctx.makeObj("java/nio/charset/Charset", { _charsetName: "US-ASCII" });
		var stdUtf16 = ctx.makeObj("java/nio/charset/Charset", { _charsetName: "UTF-16" });
		ctx.regClass("java/nio/charset/StandardCharsets", {
			statics: { UTF_8: stdUtf8, ISO_8859_1: stdLatin1, US_ASCII: stdAscii, UTF_16: stdUtf16 }
		});

		ctx.regClass("java/io/InputStream", {
			interfaces: ["java/io/Closeable", "java/lang/AutoCloseable"],
			methods: {
				"<init>": NOOP_FN, "<init>()V": NOOP_FN,
				read: function () { return -1; }, "read()I": function () { return -1; },
				available: function () { return 0; }, "available()I": function () { return 0; },
				close: NOOP_FN, "close()V": NOOP_FN,
				readAllBytes: function () {
					var out = [], b;
					while ((b = this.read()) !== -1) { out.push((b << 24) >> 24); }
					return makeByteArray(rt, out);
				},
				"readAllBytes()[B": function () { return this.readAllBytes(); }
			}
		});
		ctx.regClass("java/io/OutputStream", {
			interfaces: ["java/io/Closeable", "java/io/Flushable", "java/lang/AutoCloseable"],
			methods: {
				"<init>": NOOP_FN, "<init>()V": NOOP_FN,
				write: NOOP_FN, "write(I)V": NOOP_FN,
				"write([B)V": function (arr) { var a = unwrapArray(arr) || []; for (var i = 0; i < a.length; i++) { this.write(a[i] & 0xff); } },
				"write([BII)V": function (arr, off, len) { var a = unwrapArray(arr) || [], o = toInt(off), n = toInt(len); for (var i = 0; i < n && (o + i) < a.length; i++) { this.write(a[o + i] & 0xff); } },
				flush: NOOP_FN, "flush()V": NOOP_FN,
				close: NOOP_FN, "close()V": NOOP_FN
			}
		});
		ctx.regClass("java/io/Reader", {
			interfaces: ["java/io/Closeable", "java/lang/AutoCloseable"],
			methods: {
				"<init>": NOOP_FN, "<init>()V": NOOP_FN,
				read: function (cbuf, off, len) {
					var s = this._text != null ? this._text : "";
					if (this._pos === undefined) { this._pos = 0; }
					if (arguments.length === 0) {
						if (this._pos >= s.length) { return -1; }
						return s.charCodeAt(this._pos++) & 0xffff;
					}
					var a = unwrapArray(cbuf);
					if (!a) { return -1; }
					var o = arguments.length >= 2 ? toInt(off) : 0;
					var n = arguments.length >= 3 ? toInt(len) : a.length - o;
					if (this._pos >= s.length) { return -1; }
					var count = 0;
					while (count < n && this._pos < s.length && (o + count) < a.length) {
						a[o + count] = s.charCodeAt(this._pos++) & 0xffff;
						count++;
					}
					return count > 0 ? count : -1;
				},
				"read()I": function () { return ctx.nativeDefs["java/io/Reader"].methods.read.call(this); },
				"read([C)I": function (c) { return ctx.nativeDefs["java/io/Reader"].methods.read.call(this, c); },
				"read([CII)I": function (c, o, l) { return ctx.nativeDefs["java/io/Reader"].methods.read.call(this, c, o, l); },
				ready: function () { return (this._pos | 0) < (this._text ? this._text.length : 0); },
				"ready()Z": function () { return (this._pos | 0) < (this._text ? this._text.length : 0); },
				close: NOOP_FN, "close()V": NOOP_FN
			}
		});
		ctx.regClass("java/io/Writer", {
			interfaces: ["java/io/Closeable", "java/io/Flushable", "java/lang/Appendable", "java/lang/AutoCloseable"],
			methods: {
				"<init>": function () { this._out = ""; }, "<init>()V": function () { this._out = ""; },
				write: function (a, b, c) {
					if (this._out === undefined) { this._out = ""; }
					if (typeof a === "number") { this._out += String.fromCharCode(a & 0xffff); }
					else if (isJavaString(a)) {
						var str = toJsStr(a);
						this._out += (arguments.length >= 3 ? str.substr(toInt(b), toInt(c)) : str);
					} else {
						var arr = unwrapArray(a) || [];
						var o = arguments.length >= 2 ? toInt(b) : 0;
						var n = arguments.length >= 3 ? toInt(c) : arr.length - o;
						for (var i = 0; i < n && (o + i) < arr.length; i++) { this._out += String.fromCharCode(arr[o + i] & 0xffff); }
					}
				},
				"write(I)V": function (c) { this.write(c); },
				"write(Ljava/lang/String;)V": function (s) { this.write(s); },
				"write(Ljava/lang/String;II)V": function (s, o, l) { this.write(s, o, l); },
				"write([C)V": function (c) { this.write(c); },
				"write([CII)V": function (c, o, l) { this.write(c, o, l); },
				append: function (s) { this.write(toJsStr(s)); return this; },
				"append(Ljava/lang/CharSequence;)Ljava/io/Writer;": function (s) { this.write(toJsStr(s)); return this; },
				"append(C)Ljava/io/Writer;": function (c) { this.write(toCharCode(c)); return this; },
				flush: function () { if (this._path) { VFS.writeString(this._path, this._out || "", !!this._append); } },
				"flush()V": function () { this.flush(); },
				close: function () { this.flush(); }, "close()V": function () { this.flush(); }
			}
		});

		var psMethods = {};
		psMethods["<init>"] = function (target) {
			this._lineBuf = "";
			this._target = target || null;
			this._sink = null;
		};
		psMethods["<init>(Ljava/io/OutputStream;)V"] = psMethods["<init>"];
		psMethods["<init>(Ljava/io/OutputStream;Z)V"] = psMethods["<init>"];
		function psEmit(self, text, newline) {
			var s = (self._lineBuf || "") + text;
			if (self._target && typeof self._target.write === "function") {
				var outBytes = VFS.encodeUtf8(text + (newline ? "\n" : ""));
				for (var i = 0; i < outBytes.length; i++) { self._target.write(outBytes[i]); }
				return;
			}
			if (newline) {
				self._lineBuf = "";
				if (self._sink === "err") { console.error(s); }
				else { console.log(s); }
			} else {
				var idx = s.lastIndexOf("\n");
				if (idx >= 0) {
					var chunk = s.slice(0, idx);
					self._lineBuf = s.slice(idx + 1);
					if (self._sink === "err") { console.error(chunk); }
					else { console.log(chunk); }
				} else {
					self._lineBuf = s;
				}
			}
		}
		psMethods["print(Ljava/lang/String;)V"] = function (s) { psEmit(this, s === null || s === undefined ? "null" : toJsStr(s), false); };
		psMethods["print(Ljava/lang/Object;)V"] = function (o) { psEmit(this, o === null || o === undefined ? "null" : javaToString(rt, o), false); };
		psMethods["print(Z)V"] = function (z) { psEmit(this, toBool(z) ? "true" : "false", false); };
		psMethods["print(C)V"] = function (c) { psEmit(this, String.fromCharCode(toCharCode(c)), false); };
		psMethods["print(I)V"] = function (n) { psEmit(this, String(toInt(n)), false); };
		psMethods["print(J)V"] = function (n) { psEmit(this, typeof n === "bigint" ? n.toString() : String(Math.trunc(toNum(n))), false); };
		psMethods["print(F)V"] = function (n) { psEmit(this, String(toNum(n)), false); };
		psMethods["print(D)V"] = function (n) { psEmit(this, String(toNum(n)), false); };
		psMethods["print"] = function (v) { psEmit(this, v === null || v === undefined ? "null" : javaToString(rt, v), false); };
		psMethods["println()V"] = function () { psEmit(this, "", true); };
		psMethods["println(Ljava/lang/String;)V"] = function (s) { psEmit(this, s === null || s === undefined ? "null" : toJsStr(s), true); };
		psMethods["println(Ljava/lang/Object;)V"] = function (o) { psEmit(this, o === null || o === undefined ? "null" : javaToString(rt, o), true); };
		psMethods["println(Z)V"] = function (z) { psEmit(this, toBool(z) ? "true" : "false", true); };
		psMethods["println(C)V"] = function (c) { psEmit(this, String.fromCharCode(toCharCode(c)), true); };
		psMethods["println(I)V"] = function (n) { psEmit(this, String(toInt(n)), true); };
		psMethods["println(J)V"] = function (n) { psEmit(this, typeof n === "bigint" ? n.toString() : String(Math.trunc(toNum(n))), true); };
		psMethods["println(F)V"] = function (n) { psEmit(this, String(toNum(n)), true); };
		psMethods["println(D)V"] = function (n) { psEmit(this, String(toNum(n)), true); };
		psMethods["println"] = function (v) { psEmit(this, arguments.length === 0 ? "" : (v === null || v === undefined ? "null" : javaToString(rt, v)), true); };
		addOverloads(psMethods, function (fmt, args) { psEmit(this, javaStringFormat(fmt, args), false); return this; },
			["printf", "printf(Ljava/lang/String;[Ljava/lang/Object;)Ljava/io/PrintStream;", "format", "format(Ljava/lang/String;[Ljava/lang/Object;)Ljava/io/PrintStream;"]);
		addOverloads(psMethods, function () { if (this._lineBuf) { psEmit(this, "", true); } }, ["flush", "flush()V", "close", "close()V"]);
		ctx.regClass("java/io/PrintStream", { superName: "java/io/OutputStream", methods: psMethods });
		ctx.regClass("java/io/PrintWriter", { superName: "java/io/Writer", methods: psMethods });

		var sysOut = ctx.makeObj("java/io/PrintStream", { _sink: "out", _lineBuf: "" });
		var sysErr = ctx.makeObj("java/io/PrintStream", { _sink: "err", _lineBuf: "" });
		var sysStatics = {};
		addOverloads(sysStatics, function () { return makeLong(ctx, Date.now()); }, ["currentTimeMillis", "currentTimeMillis()J"]);
		addOverloads(sysStatics, function () {
			var ms = (typeof performance !== "undefined" && typeof performance.now === "function") ? performance.now() : Date.now();
			return makeLong(ctx, Math.floor(ms * 1000000));
		}, ["nanoTime", "nanoTime()J"]);
		addOverloads(sysStatics, function (src, srcPos, dest, destPos, length) {
			var s = unwrapArray(src), d = unwrapArray(dest);
			var sp = toInt(srcPos), dp = toInt(destPos), len = toInt(length);
			if (!s || !d || len <= 0) { return; }
			if (ArrayBuffer.isView(s) && ArrayBuffer.isView(d) && s.constructor === d.constructor && sp >= 0 && dp >= 0 && sp + len <= s.length && dp + len <= d.length) {
				if (s === d) {
					d.copyWithin(dp, sp, sp + len);
				} else {
					d.set(s.subarray(sp, sp + len), dp);
				}
				return;
			}
			if (s === d && dp > sp && dp < sp + len) {
				for (var i = len - 1; i >= 0; i--) { d[dp + i] = s[sp + i]; }
			} else {
				for (var j = 0; j < len; j++) { d[dp + j] = s[sp + j]; }
			}
		}, ["arraycopy", "arraycopy(Ljava/lang/Object;ILjava/lang/Object;II)V"]);
		addOverloads(sysStatics, function (o) { return getIdentityHash(o); }, ["identityHashCode", "identityHashCode(Ljava/lang/Object;)I"]);
		addOverloads(sysStatics, function (key, defVal) {
			var k = toJsStr(key);
			if (Object.prototype.hasOwnProperty.call(ctx.sysProps, k)) { return ctx.sysProps[k]; }
			return arguments.length >= 2 && defVal !== undefined ? toJsStrOrNull(defVal) : null;
		}, ["getProperty", "getProperty(Ljava/lang/String;)Ljava/lang/String;", "getProperty(Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;"]);
		addOverloads(sysStatics, function (key, val) {
			var k = toJsStr(key), prev = ctx.sysProps[k] || null;
			ctx.sysProps[k] = toJsStr(val);
			return prev;
		}, ["setProperty", "setProperty(Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;"]);
		addOverloads(sysStatics, function () { return null; }, ["getenv", "getenv(Ljava/lang/String;)Ljava/lang/String;"]);
		addOverloads(sysStatics, function () { return "\n"; }, ["lineSeparator", "lineSeparator()Ljava/lang/String;"]);
		addOverloads(sysStatics, function () {}, ["gc", "gc()V"]);
		addOverloads(sysStatics, function (code) { console.warn("[jvm] System.exit(" + toInt(code) + ") ignored in browser"); }, ["exit", "exit(I)V"]);
		ctx.regClass("java/lang/System", {
			statics: { out: sysOut, err: sysErr },
			staticMethods: sysStatics
		});

		var fileMethods = {};
		fileMethods["<init>(Ljava/lang/String;)V"] = function (p) { this._path = VFS.normalize(toJsStr(p)); };
		fileMethods["<init>(Ljava/lang/String;Ljava/lang/String;)V"] = function (p, c) { this._path = VFS.normalize(toJsStr(p) + "/" + toJsStr(c)); };
		fileMethods["<init>(Ljava/io/File;Ljava/lang/String;)V"] = function (p, c) { this._path = VFS.normalize((p ? p._path : "") + "/" + toJsStr(c)); };
		fileMethods["<init>"] = function (a, b) {
			if (arguments.length >= 2 && b !== undefined) {
				var base = (a && typeof a === "object" && a._path) ? a._path : toJsStr(a);
				this._path = VFS.normalize(base + "/" + toJsStr(b));
			} else {
				this._path = VFS.normalize(toJsStr(a));
			}
		};
		addOverloads(fileMethods, function () { return this._path || "/"; }, ["getPath", "getPath()Ljava/lang/String;", "getAbsolutePath", "getAbsolutePath()Ljava/lang/String;", "getCanonicalPath", "getCanonicalPath()Ljava/lang/String;", "toString", "toString()Ljava/lang/String;"]);
		addOverloads(fileMethods, function () {
			var p = this._path || "/";
			var i = p.lastIndexOf("/");
			return i >= 0 ? p.slice(i + 1) : p;
		}, ["getName", "getName()Ljava/lang/String;"]);
		addOverloads(fileMethods, function () {
			var p = this._path || "/";
			if (p === "/") { return null; }
			var i = p.lastIndexOf("/");
			return i <= 0 ? "/" : p.slice(0, i);
		}, ["getParent", "getParent()Ljava/lang/String;"]);
		addOverloads(fileMethods, function () {
			var par = fileMethods.getParent.call(this);
			return par === null ? null : ctx.makeObj("java/io/File", { _path: par });
		}, ["getParentFile", "getParentFile()Ljava/io/File;"]);
		addOverloads(fileMethods, function () { return VFS.exists(this._path); }, ["exists", "exists()Z"]);
		addOverloads(fileMethods, function () { return VFS.isFile(this._path); }, ["isFile", "isFile()Z"]);
		addOverloads(fileMethods, function () { return VFS.isDirectory(this._path); }, ["isDirectory", "isDirectory()Z"]);
		addOverloads(fileMethods, function () { return VFS.mkdirs(this._path); }, ["mkdir", "mkdir()Z", "mkdirs", "mkdirs()Z"]);
		addOverloads(fileMethods, function () {
			if (VFS.exists(this._path)) { return false; }
			VFS.writeString(this._path, "", false);
			return true;
		}, ["createNewFile", "createNewFile()Z"]);
		addOverloads(fileMethods, function () { return VFS.deleteEntry(this._path); }, ["delete", "delete()Z"]);
		addOverloads(fileMethods, function () {
			var b = VFS.readBytes(this._path);
			return makeLong(ctx, b ? b.length : 0);
		}, ["length", "length()J"]);
		addOverloads(fileMethods, function () {
			if (!VFS.isDirectory(this._path)) { return null; }
			return makeObjectArray(rt, "Ljava/lang/String;", VFS.list(this._path));
		}, ["list", "list()[Ljava/lang/String;"]);
		addOverloads(fileMethods, function () {
			if (!VFS.isDirectory(this._path)) { return null; }
			var names = VFS.list(this._path), out = [];
			for (var i = 0; i < names.length; i++) {
				out.push(ctx.makeObj("java/io/File", { _path: VFS.normalize(this._path + "/" + names[i]) }));
			}
			return makeObjectArray(rt, "Ljava/io/File;", out);
		}, ["listFiles", "listFiles()[Ljava/io/File;"]);
		addOverloads(fileMethods, function () { return ctx.makeObj("java/nio/file/Path", { _path: this._path }); }, ["toPath", "toPath()Ljava/nio/file/Path;"]);
		addOverloads(fileMethods, function (o) { return !!(o && o._path === this._path); }, ["equals", "equals(Ljava/lang/Object;)Z"]);
		addOverloads(fileMethods, function () { return javaStringHash(this._path || ""); }, ["hashCode", "hashCode()I"]);
		ctx.regClass("java/io/File", {
			interfaces: ["java/io/Serializable", "java/lang/Comparable"],
			statics: { separator: "/", pathSeparator: ":", separatorChar: 47, pathSeparatorChar: 58 },
			methods: fileMethods
		});

		function pathOfArg(a) { return (a && typeof a === "object" && a._path) ? a._path : VFS.normalize(toJsStr(a)); }

		ctx.regClass("java/io/FileReader", {
			superName: "java/io/Reader",
			methods: {
				"<init>": function (f) { this._path = pathOfArg(f); this._text = VFS.readString(this._path) || ""; this._pos = 0; },
				"<init>(Ljava/lang/String;)V": function (p) { this._path = pathOfArg(p); this._text = VFS.readString(this._path) || ""; this._pos = 0; },
				"<init>(Ljava/io/File;)V": function (f) { this._path = pathOfArg(f); this._text = VFS.readString(this._path) || ""; this._pos = 0; },
				"<init>(Ljava/io/File;Ljava/nio/charset/Charset;)V": function (f) { this._path = pathOfArg(f); this._text = VFS.readString(this._path) || ""; this._pos = 0; }
			}
		});
		ctx.regClass("java/io/FileWriter", {
			superName: "java/io/Writer",
			methods: {
				"<init>": function (f, append) { this._path = pathOfArg(f); this._append = !!append; this._out = ""; },
				"<init>(Ljava/lang/String;)V": function (p) { this._path = pathOfArg(p); this._append = false; this._out = ""; },
				"<init>(Ljava/lang/String;Z)V": function (p, ap) { this._path = pathOfArg(p); this._append = toBool(ap); this._out = ""; },
				"<init>(Ljava/io/File;)V": function (f) { this._path = pathOfArg(f); this._append = false; this._out = ""; },
				"<init>(Ljava/io/File;Z)V": function (f, ap) { this._path = pathOfArg(f); this._append = toBool(ap); this._out = ""; }
			}
		});
		ctx.regClass("java/io/StringReader", {
			superName: "java/io/Reader",
			methods: {
				"<init>": function (s) { this._text = toJsStr(s); this._pos = 0; },
				"<init>(Ljava/lang/String;)V": function (s) { this._text = toJsStr(s); this._pos = 0; }
			}
		});
		ctx.regClass("java/io/StringWriter", {
			superName: "java/io/Writer",
			methods: {
				"<init>": function () { this._out = ""; },
				"<init>()V": function () { this._out = ""; },
				"<init>(I)V": function () { this._out = ""; },
				toString: function () { return this._out || ""; },
				"toString()Ljava/lang/String;": function () { return this._out || ""; }
			}
		});
		ctx.regClass("java/io/InputStreamReader", {
			superName: "java/io/Reader",
			methods: {
				"<init>": function (ins) {
					this._pos = 0;
					if (ins && ins._bytes) { this._text = VFS.decodeUtf8(ins._bytes); }
					else if (ins && typeof ins.readAllBytes === "function") {
						var b = unwrapArray(ins.readAllBytes()) || new Uint8Array(0);
						var u8 = new Uint8Array(b.length);
						for (var i = 0; i < b.length; i++) { u8[i] = b[i] & 0xff; }
						this._text = VFS.decodeUtf8(u8);
					} else { this._text = ""; }
				},
				"<init>(Ljava/io/InputStream;)V": function (ins) { ctx.nativeDefs["java/io/InputStreamReader"].methods["<init>"].call(this, ins); },
				"<init>(Ljava/io/InputStream;Ljava/nio/charset/Charset;)V": function (ins) { ctx.nativeDefs["java/io/InputStreamReader"].methods["<init>"].call(this, ins); },
				"<init>(Ljava/io/InputStream;Ljava/lang/String;)V": function (ins) { ctx.nativeDefs["java/io/InputStreamReader"].methods["<init>"].call(this, ins); }
			}
		});
		ctx.regClass("java/io/OutputStreamWriter", {
			superName: "java/io/Writer",
			methods: {
				"<init>": function (os) { this._os = os; this._out = ""; },
				"<init>(Ljava/io/OutputStream;)V": function (os) { this._os = os; this._out = ""; },
				"<init>(Ljava/io/OutputStream;Ljava/nio/charset/Charset;)V": function (os) { this._os = os; this._out = ""; },
				"<init>(Ljava/io/OutputStream;Ljava/lang/String;)V": function (os) { this._os = os; this._out = ""; },
				flush: function () {
					if (this._os && this._out) {
						var u8 = VFS.encodeUtf8(this._out);
						this._out = "";
						for (var i = 0; i < u8.length; i++) { this._os.write(u8[i]); }
						if (typeof this._os.flush === "function") { this._os.flush(); }
					}
				},
				"flush()V": function () { this.flush(); },
				close: function () { this.flush(); if (this._os && typeof this._os.close === "function") { this._os.close(); } },
				"close()V": function () { this.close(); }
			}
		});
		ctx.regClass("java/io/BufferedReader", {
			superName: "java/io/Reader",
			methods: {
				"<init>": function (r) {
					this._inner = r;
					this._text = r && typeof r._text === "string" ? r._text : "";
					this._pos = r && typeof r._pos === "number" ? r._pos : 0;
				},
				"<init>(Ljava/io/Reader;)V": function (r) { ctx.nativeDefs["java/io/BufferedReader"].methods["<init>"].call(this, r); },
				"<init>(Ljava/io/Reader;I)V": function (r) { ctx.nativeDefs["java/io/BufferedReader"].methods["<init>"].call(this, r); },
				readLine: function () {
					var s = this._text || "";
					var p = this._pos | 0;
					if (p >= s.length) { return null; }
					var nl = s.indexOf("\n", p);
					var line;
					if (nl < 0) {
						line = s.slice(p);
						this._pos = s.length;
					} else {
						line = s.slice(p, nl);
						this._pos = nl + 1;
					}
					if (line.endsWith("\r")) { line = line.slice(0, -1); }
					return line;
				},
				"readLine()Ljava/lang/String;": function () { return this.readLine(); },
				lines: function () {
					var arr = [], ln;
					while ((ln = this.readLine()) !== null) { arr.push(ln); }
					return ctx.makeObj("java/util/stream/Stream", { _arr: arr });
				},
				"lines()Ljava/util/stream/Stream;": function () { return this.lines(); },
				close: function () { if (this._inner && typeof this._inner.close === "function") { this._inner.close(); } },
				"close()V": function () { this.close(); }
			}
		});
		ctx.regClass("java/io/BufferedWriter", {
			superName: "java/io/Writer",
			methods: {
				"<init>": function (w) { this._inner = w; this._out = ""; this._path = w ? w._path : null; this._append = w ? w._append : false; },
				"<init>(Ljava/io/Writer;)V": function (w) { ctx.nativeDefs["java/io/BufferedWriter"].methods["<init>"].call(this, w); },
				"<init>(Ljava/io/Writer;I)V": function (w) { ctx.nativeDefs["java/io/BufferedWriter"].methods["<init>"].call(this, w); },
				newLine: function () { this.write("\n"); },
				"newLine()V": function () { this.write("\n"); },
				flush: function () {
					if (this._inner && typeof this._inner.write === "function" && this._out) {
						this._inner.write(this._out);
						this._out = "";
						if (typeof this._inner.flush === "function") { this._inner.flush(); }
					} else if (this._path && (this._out || !this._flushed)) {
						VFS.writeString(this._path, this._out || "", !!(this._append || this._flushed));
						this._out = "";
						this._flushed = true;
					}
				},
				"flush()V": function () { this.flush(); },
				close: function () { this.flush(); if (this._inner && typeof this._inner.close === "function") { this._inner.close(); } },
				"close()V": function () { this.close(); }
			}
		});
		ctx.regClass("java/io/ByteArrayInputStream", {
			superName: "java/io/InputStream",
			methods: {
				"<init>": function (buf, off, len) {
					var a = unwrapArray(buf) || new Uint8Array(0);
					var o = arguments.length >= 2 ? toInt(off) : 0;
					var n = arguments.length >= 3 ? toInt(len) : a.length - o;
					this._bytes = new Uint8Array(n);
					for (var i = 0; i < n && (o + i) < a.length; i++) { this._bytes[i] = a[o + i] & 0xff; }
					this._pos = 0;
				},
				"<init>([B)V": function (b) { ctx.nativeDefs["java/io/ByteArrayInputStream"].methods["<init>"].call(this, b); },
				"<init>([BII)V": function (b, o, l) { ctx.nativeDefs["java/io/ByteArrayInputStream"].methods["<init>"].call(this, b, o, l); },
				read: function (dst, off, len) {
					var b = this._bytes || new Uint8Array(0);
					if (arguments.length === 0) { return this._pos < b.length ? b[this._pos++] : -1; }
					var a = unwrapArray(dst);
					if (!a || this._pos >= b.length) { return -1; }
					var o = arguments.length >= 2 ? toInt(off) : 0;
					var n = arguments.length >= 3 ? toInt(len) : a.length - o;
					var count = 0;
					while (count < n && this._pos < b.length && (o + count) < a.length) {
						a[o + count] = (b[this._pos++] << 24) >> 24;
						count++;
					}
					return count > 0 ? count : -1;
				},
				"read()I": function () { return this.read(); },
				"read([B)I": function (d) { return this.read(d); },
				"read([BII)I": function (d, o, l) { return this.read(d, o, l); },
				available: function () { return Math.max(0, (this._bytes ? this._bytes.length : 0) - (this._pos | 0)); },
				"available()I": function () { return this.available(); }
			}
		});
		ctx.regClass("java/io/ByteArrayOutputStream", {
			superName: "java/io/OutputStream",
			methods: {
				"<init>": function () { this._chunks = []; },
				"<init>()V": function () { this._chunks = []; },
				"<init>(I)V": function () { this._chunks = []; },
				write: function (a, off, len) {
					if (!this._chunks) { this._chunks = []; }
					if (typeof a === "number") { this._chunks.push(a & 0xff); }
					else {
						var arr = unwrapArray(a) || [];
						var o = arguments.length >= 2 ? toInt(off) : 0;
						var n = arguments.length >= 3 ? toInt(len) : arr.length - o;
						for (var i = 0; i < n && (o + i) < arr.length; i++) { this._chunks.push(arr[o + i] & 0xff); }
					}
				},
				"write(I)V": function (b) { this.write(b); },
				"write([B)V": function (a) { this.write(a); },
				"write([BII)V": function (a, o, l) { this.write(a, o, l); },
				toByteArray: function () {
					var c = this._chunks || [], out = new Int8Array(c.length);
					for (var i = 0; i < c.length; i++) { out[i] = (c[i] << 24) >> 24; }
					return makeByteArray(rt, out);
				},
				"toByteArray()[B": function () { return this.toByteArray(); },
				size: function () { return (this._chunks || []).length; },
				"size()I": function () { return this.size(); },
				reset: function () { this._chunks = []; },
				"reset()V": function () { this._chunks = []; },
				toString: function () { return VFS.decodeUtf8(new Uint8Array(this._chunks || [])); },
				"toString()Ljava/lang/String;": function () { return this.toString(); },
				"toString(Ljava/nio/charset/Charset;)Ljava/lang/String;": function () { return this.toString(); }
			}
		});
		ctx.regClass("java/io/FileInputStream", {
			superName: "java/io/ByteArrayInputStream",
			methods: {
				"<init>": function (f) { this._path = pathOfArg(f); this._bytes = VFS.readBytes(this._path) || new Uint8Array(0); this._pos = 0; },
				"<init>(Ljava/lang/String;)V": function (f) { this._path = pathOfArg(f); this._bytes = VFS.readBytes(this._path) || new Uint8Array(0); this._pos = 0; },
				"<init>(Ljava/io/File;)V": function (f) { this._path = pathOfArg(f); this._bytes = VFS.readBytes(this._path) || new Uint8Array(0); this._pos = 0; }
			}
		});
		ctx.regClass("java/io/FileOutputStream", {
			superName: "java/io/ByteArrayOutputStream",
			methods: {
				"<init>": function (f, ap) { this._path = pathOfArg(f); this._append = toBool(ap); this._chunks = []; },
				"<init>(Ljava/lang/String;)V": function (f) { this._path = pathOfArg(f); this._append = false; this._chunks = []; },
				"<init>(Ljava/io/File;)V": function (f) { this._path = pathOfArg(f); this._append = false; this._chunks = []; },
				"<init>(Ljava/io/File;Z)V": function (f, ap) { this._path = pathOfArg(f); this._append = toBool(ap); this._chunks = []; },
				flush: function () {
					if (this._path && ((this._chunks && this._chunks.length > 0) || !this._flushed)) {
						VFS.writeBytes(this._path, new Uint8Array(this._chunks || []), !!(this._append || this._flushed));
						this._chunks = [];
						this._flushed = true;
					}
				},
				"flush()V": function () { this.flush(); },
				close: function () { this.flush(); }, "close()V": function () { this.flush(); }
			}
		});

		function makePathObj(p) { return ctx.makeObj("java/nio/file/Path", { _path: VFS.normalize(p) }); }
		function joinPathArgs(first, more) {
			var acc = toJsStr(first);
			if (more) {
				var arr = unwrapArray(more);
				if (arr && typeof arr.length === "number") {
					for (var i = 0; i < arr.length; i++) { acc += "/" + toJsStr(arr[i]); }
				} else if (typeof more === "string") {
					acc += "/" + more;
				}
			}
			return makePathObj(acc);
		}
		var pathMethods = {};
		var pathStatics = {};
		addOverloads(pathStatics, joinPathArgs, ["of", "of(Ljava/lang/String;[Ljava/lang/String;)Ljava/nio/file/Path;"]);
		addOverloads(pathMethods, function (other) {
			var s = (other && other._path) ? other._path : toJsStr(other);
			if (s.indexOf("/") === 0) { return makePathObj(s); }
			return makePathObj((this._path || "/") + "/" + s);
		}, ["resolve", "resolve(Ljava/lang/String;)Ljava/nio/file/Path;", "resolve(Ljava/nio/file/Path;)Ljava/nio/file/Path;"]);
		addOverloads(pathMethods, function (other) {
			var p = this._path || "/";
			var i = p.lastIndexOf("/");
			var base = i <= 0 ? "/" : p.slice(0, i);
			var s = (other && other._path) ? other._path : toJsStr(other);
			return makePathObj(base + "/" + s);
		}, ["resolveSibling", "resolveSibling(Ljava/lang/String;)Ljava/nio/file/Path;", "resolveSibling(Ljava/nio/file/Path;)Ljava/nio/file/Path;"]);
		addOverloads(pathMethods, function () {
			var p = this._path || "/";
			if (p === "/") { return null; }
			var i = p.lastIndexOf("/");
			return makePathObj(i <= 0 ? "/" : p.slice(0, i));
		}, ["getParent", "getParent()Ljava/nio/file/Path;"]);
		addOverloads(pathMethods, function () {
			var p = this._path || "/";
			var i = p.lastIndexOf("/");
			return makePathObj(i >= 0 ? p.slice(i + 1) : p);
		}, ["getFileName", "getFileName()Ljava/nio/file/Path;"]);
		addOverloads(pathMethods, function () { return makePathObj(this._path || "/"); },
			["normalize", "normalize()Ljava/nio/file/Path;", "toAbsolutePath", "toAbsolutePath()Ljava/nio/file/Path;"]);
		addOverloads(pathMethods, function () { return ctx.makeObj("java/io/File", { _path: this._path || "/" }); }, ["toFile", "toFile()Ljava/io/File;"]);
		addOverloads(pathMethods, function () {
			var fsDef = ctx.nativeDefs["java/nio/file/FileSystems"];
			if (fsDef && fsDef.staticMethods && typeof fsDef.staticMethods.getDefault === "function") {
				return fsDef.staticMethods.getDefault();
			}
			return ctx.makeObj("java/nio/file/FileSystem", {});
		}, ["getFileSystem", "getFileSystem()Ljava/nio/file/FileSystem;"]);
		addOverloads(pathMethods, function () { return ctx.makeObj("java/nio/file/WatchKey", { _path: this }); },
			["register", "register(Ljava/nio/file/WatchService;[Ljava/nio/file/WatchEvent$Kind;)Ljava/nio/file/WatchKey;",
			 "register(Ljava/nio/file/WatchService;[Ljava/nio/file/WatchEvent$Kind;[Ljava/nio/file/WatchEvent$Modifier;)Ljava/nio/file/WatchKey;"]);
		addOverloads(pathMethods, function () { return this._path || "/"; }, ["toString", "toString()Ljava/lang/String;"]);
		addOverloads(pathMethods, function (o) { return !!(o && o._path === this._path); }, ["equals", "equals(Ljava/lang/Object;)Z"]);
		addOverloads(pathMethods, function () { return javaStringHash(this._path || "/"); }, ["hashCode", "hashCode()I"]);
		ctx.regClass("java/nio/file/WatchEvent$Kind", { isInterface: true, methods: { name: function () { return this._name || "ENTRY_MODIFY"; } } });
		ctx.regClass("java/nio/file/StandardWatchEventKinds", {
			statics: {
				ENTRY_CREATE: ctx.makeObj("java/nio/file/WatchEvent$Kind", { _name: "ENTRY_CREATE" }),
				ENTRY_DELETE: ctx.makeObj("java/nio/file/WatchEvent$Kind", { _name: "ENTRY_DELETE" }),
				ENTRY_MODIFY: ctx.makeObj("java/nio/file/WatchEvent$Kind", { _name: "ENTRY_MODIFY" }),
				OVERFLOW: ctx.makeObj("java/nio/file/WatchEvent$Kind", { _name: "OVERFLOW" })
			}
		});
		ctx.regClass("java/nio/file/ClosedWatchServiceException", { superName: "java/lang/IllegalStateException", methods: { "<init>": NOOP_FN } });
		ctx.regClass("java/nio/file/WatchKey", {
			isInterface: true,
			methods: {
				isValid: function () { return true; },
				pollEvents: function () { return makeJavaList(ctx, []); },
				reset: function () { return false; },
				cancel: NOOP_FN,
				watchable: function () { return this._path || makePathObj("/"); }
			}
		});
		ctx.regClass("java/nio/file/WatchService", {
			isInterface: true,
			interfaces: ["java/io/Closeable", "java/lang/AutoCloseable"],
			methods: {
				close: NOOP_FN,
				poll: RET_NULL,
				take: function () { throw rt.makeException("java/lang/InterruptedException", "WatchService interrupted"); }
			}
		});
		ctx.regClass("java/nio/file/DirectoryStream", {
			isInterface: true,
			interfaces: ["java/lang/Iterable", "java/io/Closeable", "java/lang/AutoCloseable"],
			methods: {
				iterator: function () { return ctx.makeObj("java/util/Iterator", { _arr: this._arr || [], _idx: 0 }); },
				"iterator()Ljava/util/Iterator;": function () { return this.iterator(); },
				close: NOOP_FN
			}
		});
		ctx.regClass("java/nio/file/Path", { isInterface: true, methods: pathMethods, staticMethods: pathStatics });
		ctx.regClass("java/nio/file/Paths", {
			staticMethods: {
				get: joinPathArgs,
				"get(Ljava/lang/String;[Ljava/lang/String;)Ljava/nio/file/Path;": joinPathArgs
			}
		});

		var filesStatics = {};
		function pStr(p) { return (p && p._path) ? p._path : VFS.normalize(toJsStr(p)); }
		addOverloads(filesStatics, function (p) { return VFS.exists(pStr(p)); }, ["exists", "exists(Ljava/nio/file/Path;[Ljava/nio/file/LinkOption;)Z"]);
		addOverloads(filesStatics, function (p) { return !VFS.exists(pStr(p)); }, ["notExists", "notExists(Ljava/nio/file/Path;[Ljava/nio/file/LinkOption;)Z"]);
		addOverloads(filesStatics, function (p) { return VFS.isDirectory(pStr(p)); }, ["isDirectory", "isDirectory(Ljava/nio/file/Path;[Ljava/nio/file/LinkOption;)Z"]);
		addOverloads(filesStatics, function (p) { return VFS.isFile(pStr(p)); }, ["isRegularFile", "isRegularFile(Ljava/nio/file/Path;[Ljava/nio/file/LinkOption;)Z"]);
		addOverloads(filesStatics, function (p) { VFS.mkdirs(pStr(p)); return p && p._path ? p : makePathObj(pStr(p)); },
			["createDirectories", "createDirectories(Ljava/nio/file/Path;[Ljava/nio/file/attribute/FileAttribute;)Ljava/nio/file/Path;",
			 "createDirectory", "createDirectory(Ljava/nio/file/Path;[Ljava/nio/file/attribute/FileAttribute;)Ljava/nio/file/Path;"]);
		addOverloads(filesStatics, function (p) {
			var s = VFS.readString(pStr(p));
			return s === null ? "" : s;
		}, ["readString", "readString(Ljava/nio/file/Path;)Ljava/lang/String;", "readString(Ljava/nio/file/Path;Ljava/nio/charset/Charset;)Ljava/lang/String;"]);
		addOverloads(filesStatics, function (p, content) {
			VFS.writeString(pStr(p), toJsStr(content), false);
			return p && p._path ? p : makePathObj(pStr(p));
		}, ["writeString",
			"writeString(Ljava/nio/file/Path;Ljava/lang/CharSequence;[Ljava/nio/file/OpenOption;)Ljava/nio/file/Path;",
			"writeString(Ljava/nio/file/Path;Ljava/lang/CharSequence;Ljava/nio/charset/Charset;[Ljava/nio/file/OpenOption;)Ljava/nio/file/Path;"]);
		addOverloads(filesStatics, function (p) {
			var u8 = VFS.readBytes(pStr(p)) || new Uint8Array(0);
			var i8 = new Int8Array(u8.length);
			for (var i = 0; i < u8.length; i++) { i8[i] = (u8[i] << 24) >> 24; }
			return makeByteArray(rt, i8);
		}, ["readAllBytes", "readAllBytes(Ljava/nio/file/Path;)[B"]);
		addOverloads(filesStatics, function (p) {
			var s = VFS.readString(pStr(p));
			var lines = s === null ? [] : s.split(/\r?\n/);
			return ctx.makeObj("java/util/ArrayList", { _arr: lines });
		}, ["readAllLines", "readAllLines(Ljava/nio/file/Path;)Ljava/util/List;", "readAllLines(Ljava/nio/file/Path;Ljava/nio/charset/Charset;)Ljava/util/List;"]);
		addOverloads(filesStatics, function (p, bytes) {
			VFS.writeBytes(pStr(p), bytes, false);
			return p && p._path ? p : makePathObj(pStr(p));
		}, ["write", "write(Ljava/nio/file/Path;[B[Ljava/nio/file/OpenOption;)Ljava/nio/file/Path;"]);
		addOverloads(filesStatics, function (p) { return VFS.deleteEntry(pStr(p)); },
			["deleteIfExists", "deleteIfExists(Ljava/nio/file/Path;)Z", "delete", "delete(Ljava/nio/file/Path;)V"]);
		addOverloads(filesStatics, function (p) {
			var u8 = VFS.readBytes(pStr(p));
			return makeLong(ctx, u8 ? u8.length : 0);
		}, ["size", "size(Ljava/nio/file/Path;)J"]);
		addOverloads(filesStatics, function (p) {
			var text = VFS.readString(pStr(p)) || "";
			return ctx.makeObj("java/io/BufferedReader", { _text: text, _pos: 0 });
		}, ["newBufferedReader", "newBufferedReader(Ljava/nio/file/Path;)Ljava/io/BufferedReader;", "newBufferedReader(Ljava/nio/file/Path;Ljava/nio/charset/Charset;)Ljava/io/BufferedReader;"]);
		addOverloads(filesStatics, function (p) {
			return ctx.makeObj("java/io/BufferedWriter", { _path: pStr(p), _out: "", _append: false });
		}, ["newBufferedWriter", "newBufferedWriter(Ljava/nio/file/Path;[Ljava/nio/file/OpenOption;)Ljava/io/BufferedWriter;", "newBufferedWriter(Ljava/nio/file/Path;Ljava/nio/charset/Charset;[Ljava/nio/file/OpenOption;)Ljava/io/BufferedWriter;"]);
		addOverloads(filesStatics, function (p) {
			return ctx.makeObj("java/io/FileInputStream", { _path: pStr(p), _bytes: VFS.readBytes(pStr(p)) || new Uint8Array(0), _pos: 0 });
		}, ["newInputStream", "newInputStream(Ljava/nio/file/Path;[Ljava/nio/file/OpenOption;)Ljava/io/InputStream;"]);
		addOverloads(filesStatics, function (p) {
			return ctx.makeObj("java/io/FileOutputStream", { _path: pStr(p), _chunks: [], _append: false });
		}, ["newOutputStream", "newOutputStream(Ljava/nio/file/Path;[Ljava/nio/file/OpenOption;)Ljava/io/OutputStream;"]);
		ctx.regClass("java/nio/file/OpenOption", { isInterface: true });
		var stdOpenOpts = ["READ", "WRITE", "APPEND", "TRUNCATE_EXISTING", "CREATE", "CREATE_NEW", "DELETE_ON_CLOSE", "SPARSE", "SYNC", "DSYNC"];
		var stdOpenStatics = {};
		var stdOpenList = [];
		ctx.regClass("java/nio/file/StandardOpenOption", {
			superName: "java/lang/Enum",
			interfaces: ["java/nio/file/OpenOption"],
			statics: stdOpenStatics,
			staticMethods: {
				values: function () { return makeObjectArray(rt, "Ljava/nio/file/StandardOpenOption;", stdOpenList); },
				valueOf: function (n) { return stdOpenStatics[toJsStr(n)] || stdOpenStatics.READ; }
			}
		});
		for (var sooi = 0; sooi < stdOpenOpts.length; sooi++) {
			var sooo = ctx.makeObj("java/nio/file/StandardOpenOption", { _enumName: stdOpenOpts[sooi], _ordinal: sooi });
			stdOpenStatics[stdOpenOpts[sooi]] = sooo;
			ctx.setStaticField("java/nio/file/StandardOpenOption", stdOpenOpts[sooi], sooo);
			stdOpenList.push(sooo);
		}
		var linkOptStatics = {};
		ctx.regClass("java/nio/file/LinkOption", { superName: "java/lang/Enum", interfaces: ["java/nio/file/OpenOption"], statics: linkOptStatics });
		linkOptStatics.NOFOLLOW_LINKS = ctx.makeObj("java/nio/file/LinkOption", { _enumName: "NOFOLLOW_LINKS", _ordinal: 0 });
		ctx.setStaticField("java/nio/file/LinkOption", "NOFOLLOW_LINKS", linkOptStatics.NOFOLLOW_LINKS);
		var copyOptNames = ["REPLACE_EXISTING", "COPY_ATTRIBUTES", "ATOMIC_MOVE"];
		var copyOptStatics = {};
		ctx.regClass("java/nio/file/CopyOption", { isInterface: true });
		ctx.regClass("java/nio/file/StandardCopyOption", { superName: "java/lang/Enum", interfaces: ["java/nio/file/CopyOption"], statics: copyOptStatics });
		for (var copi = 0; copi < copyOptNames.length; copi++) {
			var copo = ctx.makeObj("java/nio/file/StandardCopyOption", { _enumName: copyOptNames[copi], _ordinal: copi });
			copyOptStatics[copyOptNames[copi]] = copo;
			ctx.setStaticField("java/nio/file/StandardCopyOption", copyOptNames[copi], copo);
		}
		addOverloads(filesStatics, function (p) {
			VFS.writeString(pStr(p), "", false);
			return p && p._path ? p : makePathObj(pStr(p));
		}, ["createFile", "createFile(Ljava/nio/file/Path;[Ljava/nio/file/attribute/FileAttribute;)Ljava/nio/file/Path;"]);
		addOverloads(filesStatics, function (src, dst) {
			var b = VFS.readBytes(pStr(src));
			if (b) { VFS.writeBytes(pStr(dst), b, false); }
			return dst && dst._path ? dst : makePathObj(pStr(dst));
		}, ["copy", "copy(Ljava/nio/file/Path;Ljava/nio/file/Path;[Ljava/nio/file/CopyOption;)Ljava/nio/file/Path;"]);
		addOverloads(filesStatics, function (src, dst) {
			var sp = pStr(src), dp = pStr(dst);
			var b = VFS.readBytes(sp);
			if (b) {
				VFS.writeBytes(dp, b, false);
				if (sp !== dp) { VFS.deleteEntry(sp); }
			}
			return dst && dst._path ? dst : makePathObj(dp);
		}, ["move", "move(Ljava/nio/file/Path;Ljava/nio/file/Path;[Ljava/nio/file/CopyOption;)Ljava/nio/file/Path;"]);
		addOverloads(filesStatics, function (p) {
			var names = VFS.list(pStr(p)), base = pStr(p), items = [];
			for (var i = 0; i < names.length; i++) { items.push(makePathObj(base + "/" + names[i])); }
			return ctx.makeObj("java/util/stream/Stream", { _arr: items });
		}, ["list", "list(Ljava/nio/file/Path;)Ljava/util/stream/Stream;", "walk", "walk(Ljava/nio/file/Path;[Ljava/nio/file/FileVisitOption;)Ljava/util/stream/Stream;"]);
		addOverloads(filesStatics, function (p) {
			var names = VFS.list(pStr(p)), base = pStr(p), items = [];
			for (var i = 0; i < names.length; i++) { items.push(makePathObj(base + "/" + names[i])); }
			return ctx.makeObj("java/nio/file/DirectoryStream", { _arr: items });
		}, ["newDirectoryStream", "newDirectoryStream(Ljava/nio/file/Path;)Ljava/nio/file/DirectoryStream;",
			"newDirectoryStream(Ljava/nio/file/Path;Ljava/lang/String;)Ljava/nio/file/DirectoryStream;",
			"newDirectoryStream(Ljava/nio/file/Path;Ljava/nio/file/DirectoryStream$Filter;)Ljava/nio/file/DirectoryStream;"]);
		ctx.regClass("java/nio/file/Files", { staticMethods: filesStatics });
	}

	function installJavaUtil(ctx) {
		var rt = ctx.rt;

		var objectsStatics = {};
		addOverloads(objectsStatics, function (a, b) { return javaEquals(rt, a, b); }, ["equals", "equals(Ljava/lang/Object;Ljava/lang/Object;)Z", "deepEquals", "deepEquals(Ljava/lang/Object;Ljava/lang/Object;)Z"]);
		addOverloads(objectsStatics, function (o) { return javaHashCode(rt, o); }, ["hashCode", "hashCode(Ljava/lang/Object;)I"]);
		addOverloads(objectsStatics, function (arr) {
			var a = unwrapArray(arr) || [], h = 1;
			for (var i = 0; i < a.length; i++) { h = (Math.imul(h, 31) + javaHashCode(rt, a[i])) | 0; }
			return h;
		}, ["hash", "hash([Ljava/lang/Object;)I"]);
		addOverloads(objectsStatics, function (o, defStr) {
			if (o === null || o === undefined) { return arguments.length >= 2 && defStr !== undefined ? toJsStr(defStr) : "null"; }
			return javaToString(rt, o);
		}, ["toString", "toString(Ljava/lang/Object;)Ljava/lang/String;", "toString(Ljava/lang/Object;Ljava/lang/String;)Ljava/lang/String;"]);
		function throwJavaNpe(msgStr) {
			if (rt && typeof rt.makeException === "function") {
				throw rt.makeException("java/lang/NullPointerException", msgStr || "");
			}
			var err = new Error(msgStr || "NullPointerException");
			err.__javaClass = "java/lang/NullPointerException";
			throw err;
		}
		addOverloads(objectsStatics, function (o, msg) {
			if (o === null || o === undefined) {
				var msgStr = "";
				if (msg !== null && msg !== undefined) {
					if (typeof msg === "object" && !isJavaString(msg)) {
						var supplied = invokeJavaCallback(rt, msg, "get", "()Ljava/lang/Object;", []);
						msgStr = supplied !== null && supplied !== undefined ? toJsStr(supplied) : "";
					} else {
						msgStr = toJsStr(msg);
					}
				}
				throwJavaNpe(msgStr);
			}
			return o;
		}, ["requireNonNull", "requireNonNull(Ljava/lang/Object;)Ljava/lang/Object;", "requireNonNull(Ljava/lang/Object;Ljava/lang/String;)Ljava/lang/Object;"]);
		addOverloads(objectsStatics, function (o, sup) {
			if (o === null || o === undefined) {
				var supplied = sup !== null && sup !== undefined ? invokeJavaCallback(rt, sup, "get", "()Ljava/lang/Object;", []) : null;
				throwJavaNpe(supplied !== null && supplied !== undefined ? toJsStr(supplied) : "");
			}
			return o;
		}, ["requireNonNull(Ljava/lang/Object;Ljava/util/function/Supplier;)Ljava/lang/Object;"]);
		addOverloads(objectsStatics, function (o, defVal) { return o !== null && o !== undefined ? o : defVal; }, ["requireNonNullElse", "requireNonNullElse(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;"]);
		addOverloads(objectsStatics, function (o, sup) { return o !== null && o !== undefined ? o : invokeJavaCallback(rt, sup, "get", "()Ljava/lang/Object;", []); }, ["requireNonNullElseGet", "requireNonNullElseGet(Ljava/lang/Object;Ljava/util/function/Supplier;)Ljava/lang/Object;"]);
		addOverloads(objectsStatics, function (o) { return o === null || o === undefined; }, ["isNull", "isNull(Ljava/lang/Object;)Z"]);
		addOverloads(objectsStatics, function (o) { return o !== null && o !== undefined; }, ["nonNull", "nonNull(Ljava/lang/Object;)Z"]);
		addOverloads(objectsStatics, function (a, b, cmp) {
			if (a === b) { return 0; }
			return toInt(invokeJavaCallback(rt, cmp, "compare", "(Ljava/lang/Object;Ljava/lang/Object;)I", [a, b]));
		}, ["compare", "compare(Ljava/lang/Object;Ljava/lang/Object;Ljava/util/Comparator;)I"]);
		addOverloads(objectsStatics, function (i) { return toInt(i); }, ["checkIndex", "checkIndex(II)I"]);
		ctx.regClass("java/util/Objects", { staticMethods: objectsStatics });

		function iterArr(it) { return it && (it._arr || it._items) ? (it._arr || it._items) : []; }
		var iterMethods = {
			hasNext: function () { return (this._idx | 0) < iterArr(this).length; },
			"hasNext()Z": function () { return (this._idx | 0) < iterArr(this).length; },
			next: function () { return iterArr(this)[this._idx++]; },
			"next()Ljava/lang/Object;": function () { return iterArr(this)[this._idx++]; },
			remove: function () { var a = this._arr || this._items; if (a && this._idx > 0) { a.splice(--this._idx, 1); } },
			"remove()V": function () { var a = this._arr || this._items; if (a && this._idx > 0) { a.splice(--this._idx, 1); } },
			forEachRemaining: function (consumer) {
				while (iterMethods.hasNext.call(this)) { invokeJavaCallback(rt, consumer, "accept", "(Ljava/lang/Object;)V", [iterMethods.next.call(this)]); }
			}
		};
		ctx.regClass("java/util/Iterator", { isInterface: true, methods: iterMethods });
		ctx.regClass("java/util/ListIterator", { isInterface: true, superName: "java/util/Iterator", methods: iterMethods });
		ctx.regClass("java/util/Collection", { isInterface: true, interfaces: ["java/lang/Iterable"] });
		ctx.regClass("java/util/Queue", { isInterface: true, interfaces: ["java/util/Collection"] });
		ctx.regClass("java/util/Deque", { isInterface: true, interfaces: ["java/util/Queue"] });
		ctx.regClass("java/util/Comparator", {
			isInterface: true,
			staticMethods: {
				naturalOrder: function () { return ctx.makeObj("java/util/Comparator", { compare: function (a, b) { return javaCompare(rt, a, b); } }); },
				reverseOrder: function () { return ctx.makeObj("java/util/Comparator", { compare: function (a, b) { return javaCompare(rt, b, a); } }); },
				comparing: function (keyExt) {
					return ctx.makeObj("java/util/Comparator", {
						compare: function (a, b) {
							return javaCompare(rt, invokeJavaCallback(rt, keyExt, "apply", "(Ljava/lang/Object;)Ljava/lang/Object;", [a]),
								invokeJavaCallback(rt, keyExt, "apply", "(Ljava/lang/Object;)Ljava/lang/Object;", [b]));
						}
					});
				},
				comparingInt: function (fn) {
					return ctx.makeObj("java/util/Comparator", {
						compare: function (a, b) {
							return toInt(invokeJavaCallback(rt, fn, "applyAsInt", "(Ljava/lang/Object;)I", [a])) -
								toInt(invokeJavaCallback(rt, fn, "applyAsInt", "(Ljava/lang/Object;)I", [b]));
						}
					});
				}
			}
		});

		function extractIterableItems(coll) {
			if (!coll) { return []; }
			if (coll._backingMap) {
				var ks = rt.invokeInterface(coll._backingMap, "java/util/Map", "keySet", "()Ljava/util/Set;", []);
				return extractIterableItems(ks);
			}
			if (Array.isArray(coll._items)) { return coll._items.slice(); }
			if (Array.isArray(coll._arr)) { return coll._arr.slice(); }
			if (Array.isArray(coll._entries)) { return coll._entries.slice(); }
			if (Array.isArray(coll)) { return coll.slice(); }
			var out = [];
			if (typeof coll.iterator === "function") {
				var it = coll.iterator();
				while (it && it.hasNext()) { out.push(it.next()); }
			}
			return out;
		}

		function makeListObj(arr, clsName) {
			var a = arr || [];
			return ctx.makeObj(clsName || "java/util/ArrayList", { _arr: a, _items: a });
		}

		function arrOf(self) {
			if (Array.isArray(self._items)) { self._arr = self._items; return self._items; }
			if (Array.isArray(self._arr)) { self._items = self._arr; return self._arr; }
			self._arr = [];
			self._items = self._arr;
			return self._arr;
		}
		var listMethods = {};
		listMethods["<init>()V"] = function () { this._arr = []; this._items = this._arr; };
		listMethods["<init>(I)V"] = function () { this._arr = []; this._items = this._arr; };
		listMethods["<init>(Ljava/util/Collection;)V"] = function (c) { this._arr = extractIterableItems(c); this._items = this._arr; };
		listMethods["<init>"] = function (a) {
			this._arr = (a && typeof a === "object") ? extractIterableItems(a) : [];
			this._items = this._arr;
		};
		addOverloads(listMethods, function () { return arrOf(this).length; }, ["size", "size()I"]);
		addOverloads(listMethods, function () { return arrOf(this).length === 0; }, ["isEmpty", "isEmpty()Z"]);
		addOverloads(listMethods, function (o) {
			var a = arrOf(this);
			for (var i = 0; i < a.length; i++) { if (javaEquals(rt, a[i], o)) { return true; } }
			return false;
		}, ["contains", "contains(Ljava/lang/Object;)Z"]);
		addOverloads(listMethods, function (c) {
			var items = extractIterableItems(c);
			for (var i = 0; i < items.length; i++) { if (!listMethods.contains.call(this, items[i])) { return false; } }
			return true;
		}, ["containsAll", "containsAll(Ljava/util/Collection;)Z"]);
		addOverloads(listMethods, function (o) {
			var a = arrOf(this);
			for (var i = 0; i < a.length; i++) { if (javaEquals(rt, a[i], o)) { return i; } }
			return -1;
		}, ["indexOf", "indexOf(Ljava/lang/Object;)I"]);
		addOverloads(listMethods, function (o) {
			var a = arrOf(this);
			for (var i = a.length - 1; i >= 0; i--) { if (javaEquals(rt, a[i], o)) { return i; } }
			return -1;
		}, ["lastIndexOf", "lastIndexOf(Ljava/lang/Object;)I"]);
		addOverloads(listMethods, function (idx) { return arrOf(this)[toInt(idx)]; }, ["get", "get(I)Ljava/lang/Object;"]);
		addOverloads(listMethods, function (idx, val) {
			var a = arrOf(this), i = toInt(idx), old = a[i];
			a[i] = val;
			return old;
		}, ["set", "set(ILjava/lang/Object;)Ljava/lang/Object;"]);
		listMethods["add(Ljava/lang/Object;)Z"] = function (e) { arrOf(this).push(e); return true; };
		listMethods["add(ILjava/lang/Object;)V"] = function (idx, e) { arrOf(this).splice(toInt(idx), 0, e); };
		listMethods["add"] = function (a, b) {
			if (arguments.length >= 2) { arrOf(this).splice(toInt(a), 0, b); return; }
			arrOf(this).push(a);
			return true;
		};
		listMethods["addAll(Ljava/util/Collection;)Z"] = function (c) {
			var items = extractIterableItems(c), a = arrOf(this);
			for (var i = 0; i < items.length; i++) { a.push(items[i]); }
			return items.length > 0;
		};
		listMethods["addAll(ILjava/util/Collection;)Z"] = function (idx, c) {
			var items = extractIterableItems(c), a = arrOf(this);
			Array.prototype.splice.apply(a, [toInt(idx), 0].concat(items));
			return items.length > 0;
		};
		listMethods["addAll"] = function (a, b) {
			if (arguments.length >= 2) { return listMethods["addAll(ILjava/util/Collection;)Z"].call(this, a, b); }
			return listMethods["addAll(Ljava/util/Collection;)Z"].call(this, a);
		};
		listMethods["remove(I)Ljava/lang/Object;"] = function (idx) {
			var a = arrOf(this), i = toInt(idx);
			return a.splice(i, 1)[0];
		};
		listMethods["remove(Ljava/lang/Object;)Z"] = function (o) {
			var a = arrOf(this);
			for (var i = 0; i < a.length; i++) {
				if (javaEquals(rt, a[i], o)) { a.splice(i, 1); return true; }
			}
			return false;
		};
		listMethods["remove"] = function (x) {
			if (typeof x === "number") { return listMethods["remove(I)Ljava/lang/Object;"].call(this, x); }
			return listMethods["remove(Ljava/lang/Object;)Z"].call(this, x);
		};
		addOverloads(listMethods, function (c) {
			var items = extractIterableItems(c), a = arrOf(this), changed = false;
			for (var i = a.length - 1; i >= 0; i--) {
				for (var j = 0; j < items.length; j++) {
					if (javaEquals(rt, a[i], items[j])) { a.splice(i, 1); changed = true; break; }
				}
			}
			return changed;
		}, ["removeAll", "removeAll(Ljava/util/Collection;)Z"]);
		addOverloads(listMethods, function (c) {
			var items = extractIterableItems(c), a = arrOf(this), changed = false;
			for (var i = a.length - 1; i >= 0; i--) {
				var keep = false;
				for (var j = 0; j < items.length; j++) {
					if (javaEquals(rt, a[i], items[j])) { keep = true; break; }
				}
				if (!keep) { a.splice(i, 1); changed = true; }
			}
			return changed;
		}, ["retainAll", "retainAll(Ljava/util/Collection;)Z"]);
		addOverloads(listMethods, function (pred) {
			var a = arrOf(this), n = a.length;
			if (n === 0) { return false; }
			var fn = compileFastCallbackInvoker(rt, pred, "test", "(Ljava/lang/Object;)Z", 1);
			var w = 0;
			for (var i = 0; i < n; i++) {
				var el = a[i];
				if (!toBool(fn(el))) {
					if (w !== i) { a[w] = el; }
					w++;
				}
			}
			if (w === n) { return false; }
			a.length = w;
			return true;
		}, ["removeIf", "removeIf(Ljava/util/function/Predicate;)Z"]);
		addOverloads(listMethods, function () { arrOf(this).length = 0; }, ["clear", "clear()V"]);
		addOverloads(listMethods, function () { return ctx.makeObj("java/util/Iterator", { _arr: arrOf(this), _idx: 0 }); },
			["iterator", "iterator()Ljava/util/Iterator;", "listIterator", "listIterator()Ljava/util/ListIterator;"]);
		addOverloads(listMethods, function (consumer) {
			var a = arrOf(this).slice(), n = a.length;
			if (n === 0) { return; }
			var fn = compileFastCallbackInvoker(rt, consumer, "accept", "(Ljava/lang/Object;)V", 1);
			for (var i = 0; i < n; i++) { fn(a[i]); }
		}, ["forEach", "forEach(Ljava/util/function/Consumer;)V"]);
		addOverloads(listMethods, function (cmp) {
			var a = arrOf(this);
			if (a.length <= 1) { return; }
			if (!cmp) { a.sort(function (x, y) { return javaCompare(rt, x, y); }); }
			else {
				var fn = compileFastCallbackInvoker(rt, cmp, "compare", "(Ljava/lang/Object;Ljava/lang/Object;)I", 2);
				a.sort(function (x, y) { return toInt(fn(x, y)); });
			}
		}, ["sort", "sort(Ljava/util/Comparator;)V"]);
		addOverloads(listMethods, function (op) {
			var a = arrOf(this), n = a.length;
			if (n === 0) { return; }
			var fn = compileFastCallbackInvoker(rt, op, "apply", "(Ljava/lang/Object;)Ljava/lang/Object;", 1);
			for (var i = 0; i < n; i++) { a[i] = fn(a[i]); }
		}, ["replaceAll", "replaceAll(Ljava/util/function/UnaryOperator;)V"]);
		addOverloads(listMethods, function (from, to) { return makeListObj(arrOf(this).slice(toInt(from), toInt(to))); }, ["subList", "subList(II)Ljava/util/List;"]);
		addOverloads(listMethods, function (target) {
			var a = arrOf(this);
			if (target) {
				if (typeof target === "object" && (target.__samMethodMap || typeof target.apply === "function" || target.__jsCallable)) {
					var genArr = invokeJavaCallback(rt, target, "apply", "(I)Ljava/lang/Object;", [a.length]);
					var gDst = unwrapArray(genArr);
					if (gDst) {
						for (var gi = 0; gi < a.length; gi++) { gDst[gi] = a[gi]; }
						return genArr;
					}
				}
				var dst = unwrapArray(target);
				if (dst && dst.length >= a.length) {
					for (var i = 0; i < a.length; i++) { dst[i] = a[i]; }
					if (dst.length > a.length) { dst[a.length] = null; }
					return target;
				}
				var tgtCls = (target && target.__cls) || (dst && dst.__cls) || "";
				if (tgtCls && tgtCls.charAt(0) === "[") {
					return makeObjectArray(rt, tgtCls.slice(1), a.slice());
				}
			}
			return makeObjectArray(rt, "Ljava/lang/Object;", a.slice());
		}, ["toArray", "toArray()[Ljava/lang/Object;", "toArray([Ljava/lang/Object;)[Ljava/lang/Object;", "toArray(Ljava/util/function/IntFunction;)[Ljava/lang/Object;"]);
		addOverloads(listMethods, function () { return ctx.makeObj("java/util/stream/Stream", { _arr: arrOf(this).slice() }); }, ["stream", "stream()Ljava/util/stream/Stream;"]);
		addOverloads(listMethods, function () {
			var a = arrOf(this), parts = [];
			for (var i = 0; i < a.length; i++) { parts.push(javaToString(rt, a[i])); }
			return "[" + parts.join(", ") + "]";
		}, ["toString", "toString()Ljava/lang/String;"]);
		addOverloads(listMethods, function (o) {
			if (this === o) { return true; }
			if (!o || !Array.isArray(o._arr)) { return false; }
			var a = arrOf(this), b = o._arr;
			if (a.length !== b.length) { return false; }
			for (var i = 0; i < a.length; i++) { if (!javaEquals(rt, a[i], b[i])) { return false; } }
			return true;
		}, ["equals", "equals(Ljava/lang/Object;)Z"]);
		addOverloads(listMethods, function () {
			var a = arrOf(this), h = 1;
			for (var i = 0; i < a.length; i++) { h = (Math.imul(h, 31) + javaHashCode(rt, a[i])) | 0; }
			return h;
		}, ["hashCode", "hashCode()I"]);
		// Java 21 SequencedCollection methods on List / ArrayList
		addOverloads(listMethods, function () { var a = arrOf(this); return a.length ? a[0] : null; }, ["getFirst", "getFirst()Ljava/lang/Object;"]);
		addOverloads(listMethods, function () { var a = arrOf(this); return a.length ? a[a.length - 1] : null; }, ["getLast", "getLast()Ljava/lang/Object;"]);
		addOverloads(listMethods, function (e) { arrOf(this).unshift(e); }, ["addFirst", "addFirst(Ljava/lang/Object;)V"]);
		addOverloads(listMethods, function (e) { arrOf(this).push(e); }, ["addLast", "addLast(Ljava/lang/Object;)V"]);
		addOverloads(listMethods, function () { var a = arrOf(this); return a.length ? a.shift() : null; }, ["removeFirst", "removeFirst()Ljava/lang/Object;"]);
		addOverloads(listMethods, function () { var a = arrOf(this); return a.length ? a.pop() : null; }, ["removeLast", "removeLast()Ljava/lang/Object;"]);
		addOverloads(listMethods, function () { return makeListObj(arrOf(this).slice().reverse()); }, ["reversed", "reversed()Ljava/util/List;", "reversed()Ljava/util/SequencedCollection;"]);

		var listStatics = {};
		function listOfFn() {
			if (arguments.length === 1 && (Array.isArray(arguments[0]) || (arguments[0] && Array.isArray(arguments[0].data)))) {
				return makeListObj(unwrapArray(arguments[0]).slice());
			}
			var out = [];
			for (var i = 0; i < arguments.length; i++) { out.push(arguments[i]); }
			return makeListObj(out);
		}
		listStatics["of"] = listOfFn;
		listStatics["of([Ljava/lang/Object;)Ljava/util/List;"] = function (arr) { return makeListObj((unwrapArray(arr) || []).slice()); };
		var objSig = "";
		for (var loi = 0; loi <= 10; loi++) {
			listStatics["of(" + objSig + ")Ljava/util/List;"] = listOfFn;
			objSig += "Ljava/lang/Object;";
		}
		addOverloads(listStatics, function (c) { return makeListObj(extractIterableItems(c)); }, ["copyOf", "copyOf(Ljava/util/Collection;)Ljava/util/List;"]);

		ctx.regClass("java/util/List", { isInterface: true, interfaces: ["java/util/Collection"], methods: listMethods, staticMethods: listStatics });
		ctx.regClass("java/util/AbstractCollection", { interfaces: ["java/util/Collection"], methods: listMethods });
		ctx.regClass("java/util/AbstractList", { superName: "java/util/AbstractCollection", interfaces: ["java/util/List"], methods: listMethods });
		ctx.regClass("java/util/ArrayList", { superName: "java/util/AbstractList", interfaces: ["java/util/List"], methods: listMethods });
		ctx.regClass("java/util/Vector", { superName: "java/util/AbstractList", interfaces: ["java/util/List"], methods: listMethods });

		var dequeExtras = {
			addFirst: function (e) { arrOf(this).unshift(e); }, "addFirst(Ljava/lang/Object;)V": function (e) { arrOf(this).unshift(e); },
			addLast: function (e) { arrOf(this).push(e); }, "addLast(Ljava/lang/Object;)V": function (e) { arrOf(this).push(e); },
			offerFirst: function (e) { arrOf(this).unshift(e); return true; }, "offerFirst(Ljava/lang/Object;)Z": function (e) { arrOf(this).unshift(e); return true; },
			offerLast: function (e) { arrOf(this).push(e); return true; }, "offerLast(Ljava/lang/Object;)Z": function (e) { arrOf(this).push(e); return true; },
			offer: function (e) { arrOf(this).push(e); return true; }, "offer(Ljava/lang/Object;)Z": function (e) { arrOf(this).push(e); return true; },
			getFirst: function () { return arrOf(this)[0]; }, "getFirst()Ljava/lang/Object;": function () { return arrOf(this)[0]; },
			getLast: function () { var a = arrOf(this); return a[a.length - 1]; }, "getLast()Ljava/lang/Object;": function () { var a = arrOf(this); return a[a.length - 1]; },
			peek: function () { var a = arrOf(this); return a.length ? a[0] : null; }, "peek()Ljava/lang/Object;": function () { var a = arrOf(this); return a.length ? a[0] : null; },
			peekFirst: function () { var a = arrOf(this); return a.length ? a[0] : null; }, "peekFirst()Ljava/lang/Object;": function () { var a = arrOf(this); return a.length ? a[0] : null; },
			peekLast: function () { var a = arrOf(this); return a.length ? a[a.length - 1] : null; }, "peekLast()Ljava/lang/Object;": function () { var a = arrOf(this); return a.length ? a[a.length - 1] : null; },
			poll: function () { var a = arrOf(this); return a.length ? a.shift() : null; }, "poll()Ljava/lang/Object;": function () { var a = arrOf(this); return a.length ? a.shift() : null; },
			pollFirst: function () { var a = arrOf(this); return a.length ? a.shift() : null; }, "pollFirst()Ljava/lang/Object;": function () { var a = arrOf(this); return a.length ? a.shift() : null; },
			pollLast: function () { var a = arrOf(this); return a.length ? a.pop() : null; }, "pollLast()Ljava/lang/Object;": function () { var a = arrOf(this); return a.length ? a.pop() : null; },
			removeFirst: function () { return arrOf(this).shift(); }, "removeFirst()Ljava/lang/Object;": function () { return arrOf(this).shift(); },
			removeLast: function () { return arrOf(this).pop(); }, "removeLast()Ljava/lang/Object;": function () { return arrOf(this).pop(); },
			push: function (e) { arrOf(this).unshift(e); }, "push(Ljava/lang/Object;)V": function (e) { arrOf(this).unshift(e); },
			pop: function () { return arrOf(this).shift(); }, "pop()Ljava/lang/Object;": function () { return arrOf(this).shift(); }
		};
		ctx.regClass("java/util/LinkedList", { superName: "java/util/ArrayList", interfaces: ["java/util/List", "java/util/Deque"], methods: dequeExtras });
		ctx.regClass("java/util/ArrayDeque", { superName: "java/util/AbstractCollection", interfaces: ["java/util/Deque"], methods: Object.assign({}, listMethods, dequeExtras) });

		var entryMethods = {
			getKey: function () { return this._key; }, "getKey()Ljava/lang/Object;": function () { return this._key; },
			getValue: function () { return this._backing ? entryVal(this._backing) : this._val; },
			"getValue()Ljava/lang/Object;": function () { return this._backing ? entryVal(this._backing) : this._val; },
			setValue: function (v) {
				var old = this._backing ? entryVal(this._backing) : this._val;
				this._val = v;
				if (this._backing) { setEntryVal(this._backing, v); }
				return old;
			},
			"setValue(Ljava/lang/Object;)Ljava/lang/Object;": function (v) {
				var old = this._backing ? entryVal(this._backing) : this._val;
				this._val = v;
				if (this._backing) { setEntryVal(this._backing, v); }
				return old;
			},
			toString: function () { var v = this._backing ? entryVal(this._backing) : this._val; return javaToString(rt, this._key) + "=" + javaToString(rt, v); },
			"toString()Ljava/lang/String;": function () { var v = this._backing ? entryVal(this._backing) : this._val; return javaToString(rt, this._key) + "=" + javaToString(rt, v); },
			equals: function (o) {
				if (!o) { return false; }
				var v1 = this._backing ? entryVal(this._backing) : this._val;
				var v2 = o._backing ? entryVal(o._backing) : o._val;
				return !!(javaEquals(rt, this._key, o._key) && javaEquals(rt, v1, v2));
			},
			hashCode: function () { var v = this._backing ? entryVal(this._backing) : this._val; return (javaHashCode(rt, this._key) ^ javaHashCode(rt, v)) | 0; }
		};
		ctx.regClass("java/util/Map$Entry", { isInterface: true, methods: entryMethods });
		function makeEntry(k, v, backing) { return ctx.makeObj("java/util/Map$Entry", { _key: k, _val: v, _backing: backing || null }); }

		function mapEntries(self) {
			if (!Array.isArray(self._entries)) { self._entries = []; }
			return self._entries;
		}
		function entryKey(e) { return Array.isArray(e) ? e[0] : e._key; }
		function entryVal(e) { return Array.isArray(e) ? e[1] : e._val; }
		function setEntryVal(e, v) { if (Array.isArray(e)) { e[1] = v; } else { e._val = v; } }
		function isIdentityMapObj(self) {
			return !!(self && (self._identity || self.__cls === "java/util/IdentityHashMap"));
		}
		function mapEnsureIdx(self) {
			var es = mapEntries(self);
			if (self._idx && self._idxCount === es.length) { return self._idx; }
			var isId = isIdentityMapObj(self);
			var idx = new Map();
			var buckets = isId ? null : new Map();
			for (var i = 0; i < es.length; i++) {
				var e = es[i];
				if (Array.isArray(e)) { e[2] = i; }
				var k = entryKey(e);
				if (isId || k === null || k === undefined || typeof k !== "object") {
					idx.set(k, e);
				} else {
					var h = javaHashCode(rt, k);
					var b = buckets.get(h);
					if (!b) { buckets.set(h, [e]); }
					else { b.push(e); }
				}
			}
			self._idx = idx;
			self._buckets = buckets;
			self._idxCount = es.length;
			return idx;
		}
		function mapFindEntry(self, key) {
			var es = mapEntries(self);
			var len = es.length;
			if (len === 0) { return null; }
			var isId = isIdentityMapObj(self);
			if (len <= 6 && !self._idx) {
				for (var i = 0; i < len; i++) {
					var ek = entryKey(es[i]);
					if (isId ? (ek === key) : javaEquals(rt, ek, key)) { return es[i]; }
				}
				return null;
			}
			var idx = mapEnsureIdx(self);
			if (isId || key === null || key === undefined || typeof key !== "object") {
				return idx.get(key) || null;
			}
			var b = self._buckets.get(javaHashCode(rt, key));
			if (!b) { return null; }
			for (var j = 0; j < b.length; j++) {
				if (javaEquals(rt, entryKey(b[j]), key)) { return b[j]; }
			}
			return null;
		}
		function mapInsertEntry(self, k, v) {
			var es = mapEntries(self);
			var pair = [k, v, es.length];
			es.push(pair);
			if (self._idx && self._idxCount === es.length - 1) {
				var isId = isIdentityMapObj(self);
				if (isId || k === null || k === undefined || typeof k !== "object") {
					self._idx.set(k, pair);
				} else {
					var h = javaHashCode(rt, k);
					var b = self._buckets.get(h);
					if (!b) { self._buckets.set(h, [pair]); }
					else { b.push(pair); }
				}
				self._idxCount = es.length;
			}
			return pair;
		}
		function isOrderedMapObj(self) {
			var c = self && self.__cls;
			return c === "java/util/LinkedHashMap" || c === "java/util/TreeMap" || c === "java/util/EnumMap";
		}
		function mapDeleteEntry(self, key, entry) {
			var es = mapEntries(self);
			var pos = (Array.isArray(entry) && entry.length >= 3 && es[entry[2]] === entry)
				? entry[2] : es.indexOf(entry);
			if (pos >= 0) {
				if (isOrderedMapObj(self)) {
					es.splice(pos, 1);
				} else {
					var last = es.length - 1;
					if (pos !== last) {
						var moved = es[last];
						es[pos] = moved;
						if (Array.isArray(moved)) { moved[2] = pos; }
					}
					es.pop();
				}
			}
			if (self._idx) {
				var isId = isIdentityMapObj(self);
				if (isId || key === null || key === undefined || typeof key !== "object") {
					self._idx.delete(key);
				} else if (self._buckets) {
					var h = javaHashCode(rt, key);
					var b = self._buckets.get(h);
					if (b) {
						var bi = b.indexOf(entry);
						if (bi >= 0) {
							var bLast = b.length - 1;
							if (bi !== bLast) { b[bi] = b[bLast]; }
							b.pop();
						}
						if (b.length === 0) { self._buckets.delete(h); }
					}
				}
				self._idxCount = es.length;
			}
		}
		function mapResetIdx(self) {
			self._idx = null;
			self._buckets = null;
			self._idxCount = -1;
		}
		ctx._mapFindEntry = mapFindEntry;
		ctx._mapDeleteEntry = mapDeleteEntry;
		var mapMethods = {};
		mapMethods["<init>()V"] = function () { this._entries = []; mapResetIdx(this); };
		mapMethods["<init>(I)V"] = function () { this._entries = []; mapResetIdx(this); };
		mapMethods["<init>(IF)V"] = function () { this._entries = []; mapResetIdx(this); };
		mapMethods["<init>(IFZ)V"] = function () { this._entries = []; mapResetIdx(this); };
		mapMethods["<init>(Ljava/util/Map;)V"] = function (m) {
			this._entries = [];
			mapResetIdx(this);
			if (m) { mapMethods.putAll.call(this, m); }
		};
		mapMethods["<init>"] = function (a) {
			this._entries = [];
			mapResetIdx(this);
			if (a && typeof a === "object" && (Array.isArray(a._entries) || typeof a.entrySet === "function")) {
				mapMethods.putAll.call(this, a);
			}
		};
		addOverloads(mapMethods, function () { return mapEntries(this).length; }, ["size", "size()I"]);
		addOverloads(mapMethods, function () { return mapEntries(this).length === 0; }, ["isEmpty", "isEmpty()Z"]);
		addOverloads(mapMethods, function (k) { return mapFindEntry(this, k) !== null; }, ["containsKey", "containsKey(Ljava/lang/Object;)Z"]);
		addOverloads(mapMethods, function (v) {
			var es = mapEntries(this);
			for (var i = 0; i < es.length; i++) { if (javaEquals(rt, entryVal(es[i]), v)) { return true; } }
			return false;
		}, ["containsValue", "containsValue(Ljava/lang/Object;)Z"]);
		addOverloads(mapMethods, function (k) {
			var e = mapFindEntry(this, k);
			return e !== null ? entryVal(e) : null;
		}, ["get", "get(Ljava/lang/Object;)Ljava/lang/Object;"]);
		addOverloads(mapMethods, function (k, defVal) {
			var e = mapFindEntry(this, k);
			return e !== null ? entryVal(e) : defVal;
		}, ["getOrDefault", "getOrDefault(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;"]);
		addOverloads(mapMethods, function (k, v) {
			var e = mapFindEntry(this, k);
			if (e !== null) { var old = entryVal(e); setEntryVal(e, v); return old; }
			mapInsertEntry(this, k, v);
			return null;
		}, ["put", "put(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;"]);
		addOverloads(mapMethods, function (k, v) {
			var e = mapFindEntry(this, k);
			if (e !== null && entryVal(e) !== null && entryVal(e) !== undefined) { return entryVal(e); }
			if (e !== null) { setEntryVal(e, v); return null; }
			mapInsertEntry(this, k, v);
			return null;
		}, ["putIfAbsent", "putIfAbsent(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;"]);
		addOverloads(mapMethods, function (other) {
			if (!other) { return; }
			if (Array.isArray(other._entries)) {
				for (var i = 0; i < other._entries.length; i++) {
					mapMethods.put.call(this, entryKey(other._entries[i]), entryVal(other._entries[i]));
				}
				return;
			}
			if (rt && typeof rt.invokeInterface === "function") {
				try {
					var es = rt.invokeInterface(other, "java/util/Map", "entrySet", "()Ljava/util/Set;", []);
					var items = extractIterableItems(es);
					for (var j = 0; j < items.length; j++) {
						var it = items[j];
						if (!it) { continue; }
						var k = it._key !== undefined ? it._key : rt.invokeInterface(it, "java/util/Map$Entry", "getKey", "()Ljava/lang/Object;", []);
						var v = it._val !== undefined ? it._val : rt.invokeInterface(it, "java/util/Map$Entry", "getValue", "()Ljava/lang/Object;", []);
						mapMethods.put.call(this, k, v);
					}
				} catch (ePutAll) {}
			}
		}, ["putAll", "putAll(Ljava/util/Map;)V"]);
		mapMethods["remove(Ljava/lang/Object;)Ljava/lang/Object;"] = function (k) {
			var e = mapFindEntry(this, k);
			if (e === null) { return null; }
			var old = entryVal(e);
			mapDeleteEntry(this, k, e);
			return old;
		};
		mapMethods["remove(Ljava/lang/Object;Ljava/lang/Object;)Z"] = function (k, v) {
			var e = mapFindEntry(this, k);
			if (e !== null && javaEquals(rt, entryVal(e), v)) { mapDeleteEntry(this, k, e); return true; }
			return false;
		};
		mapMethods["remove"] = function (k, v) {
			if (arguments.length >= 2) { return mapMethods["remove(Ljava/lang/Object;Ljava/lang/Object;)Z"].call(this, k, v); }
			return mapMethods["remove(Ljava/lang/Object;)Ljava/lang/Object;"].call(this, k);
		};
		mapMethods["replace(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;"] = function (k, v) {
			var e = mapFindEntry(this, k);
			if (e === null) { return null; }
			var old = entryVal(e); setEntryVal(e, v); return old;
		};
		mapMethods["replace(Ljava/lang/Object;Ljava/lang/Object;Ljava/lang/Object;)Z"] = function (k, oldV, newV) {
			var e = mapFindEntry(this, k);
			if (e !== null && javaEquals(rt, entryVal(e), oldV)) { setEntryVal(e, newV); return true; }
			return false;
		};
		mapMethods["replace"] = function (k, v1, v2) {
			if (arguments.length >= 3) { return mapMethods["replace(Ljava/lang/Object;Ljava/lang/Object;Ljava/lang/Object;)Z"].call(this, k, v1, v2); }
			return mapMethods["replace(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;"].call(this, k, v1);
		};
		addOverloads(mapMethods, function (biFn) {
			var es = mapEntries(this), n = es.length;
			if (n === 0) { return; }
			var fn = compileFastCallbackInvoker(rt, biFn, "apply", "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;", 2);
			for (var i = 0; i < n; i++) {
				setEntryVal(es[i], fn(entryKey(es[i]), entryVal(es[i])));
			}
		}, ["replaceAll", "replaceAll(Ljava/util/function/BiFunction;)V"]);
		addOverloads(mapMethods, function () { mapEntries(this).length = 0; mapResetIdx(this); }, ["clear", "clear()V"]);
		addOverloads(mapMethods, function () {
			var es = mapEntries(this), ks = [];
			for (var i = 0; i < es.length; i++) { ks.push(entryKey(es[i])); }
			return ctx.makeObj("java/util/LinkedHashSet", { _arr: ks, _items: ks });
		}, ["keySet", "keySet()Ljava/util/Set;"]);
		addOverloads(mapMethods, function () {
			var es = mapEntries(this), vs = [];
			for (var i = 0; i < es.length; i++) { vs.push(entryVal(es[i])); }
			return makeListObj(vs);
		}, ["values", "values()Ljava/util/Collection;"]);
		addOverloads(mapMethods, function () {
			var es = mapEntries(this), out = [];
			for (var i = 0; i < es.length; i++) { out.push(makeEntry(entryKey(es[i]), entryVal(es[i]), es[i])); }
			return ctx.makeObj("java/util/LinkedHashSet", { _arr: out, _items: out });
		}, ["entrySet", "entrySet()Ljava/util/Set;"]);
		addOverloads(mapMethods, function (biConsumer) {
			var es = mapEntries(this).slice(), n = es.length;
			if (n === 0) { return; }
			var fn = compileFastCallbackInvoker(rt, biConsumer, "accept", "(Ljava/lang/Object;Ljava/lang/Object;)V", 2);
			for (var i = 0; i < n; i++) {
				fn(entryKey(es[i]), entryVal(es[i]));
			}
		}, ["forEach", "forEach(Ljava/util/function/BiConsumer;)V"]);
		addOverloads(mapMethods, function (k, fn) {
			var e = mapFindEntry(this, k);
			if (e !== null && entryVal(e) !== null && entryVal(e) !== undefined) { return entryVal(e); }
			var nv = invokeJavaCallback(rt, fn, "apply", "(Ljava/lang/Object;)Ljava/lang/Object;", [k]);
			if (nv !== null && nv !== undefined) {
				var e2 = mapFindEntry(this, k);
				if (e2 !== null) { setEntryVal(e2, nv); } else { mapInsertEntry(this, k, nv); }
			}
			return nv;
		}, ["computeIfAbsent", "computeIfAbsent(Ljava/lang/Object;Ljava/util/function/Function;)Ljava/lang/Object;"]);
		addOverloads(mapMethods, function (k, fn) {
			var e = mapFindEntry(this, k);
			if (e === null || entryVal(e) === null || entryVal(e) === undefined) { return null; }
			var nv = invokeJavaCallback(rt, fn, "apply", "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;", [k, entryVal(e)]);
			if (nv === null || nv === undefined) { mapDeleteEntry(this, k, e); return null; }
			setEntryVal(e, nv);
			return nv;
		}, ["computeIfPresent", "computeIfPresent(Ljava/lang/Object;Ljava/util/function/BiFunction;)Ljava/lang/Object;"]);
		addOverloads(mapMethods, function (k, fn) {
			var e = mapFindEntry(this, k);
			var old = e !== null ? entryVal(e) : null;
			var nv = invokeJavaCallback(rt, fn, "apply", "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;", [k, old]);
			if (nv === null || nv === undefined) { if (e !== null) { mapDeleteEntry(this, k, e); } return null; }
			if (e !== null) { setEntryVal(e, nv); } else { mapInsertEntry(this, k, nv); }
			return nv;
		}, ["compute", "compute(Ljava/lang/Object;Ljava/util/function/BiFunction;)Ljava/lang/Object;"]);
		addOverloads(mapMethods, function (k, val, remapper) {
			var e = mapFindEntry(this, k);
			var old = e !== null ? entryVal(e) : null;
			var nv = (old === null || old === undefined) ? val : invokeJavaCallback(rt, remapper, "apply", "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;", [old, val]);
			if (nv === null || nv === undefined) { if (e !== null) { mapDeleteEntry(this, k, e); } return null; }
			if (e !== null) { setEntryVal(e, nv); } else { mapInsertEntry(this, k, nv); }
			return nv;
		}, ["merge", "merge(Ljava/lang/Object;Ljava/lang/Object;Ljava/util/function/BiFunction;)Ljava/lang/Object;"]);
		addOverloads(mapMethods, function () {
			var es = mapEntries(this), parts = [];
			for (var i = 0; i < es.length; i++) { parts.push(javaToString(rt, entryKey(es[i])) + "=" + javaToString(rt, entryVal(es[i]))); }
			return "{" + parts.join(", ") + "}";
		}, ["toString", "toString()Ljava/lang/String;"]);
		addOverloads(mapMethods, function (o) {
			if (this === o) { return true; }
			if (!o || !Array.isArray(o._entries)) { return false; }
			var es = mapEntries(this);
			if (es.length !== o._entries.length) { return false; }
			for (var i = 0; i < es.length; i++) {
				var oe = mapFindEntry(o, entryKey(es[i]));
				if (oe === null || !javaEquals(rt, entryVal(es[i]), entryVal(oe))) { return false; }
			}
			return true;
		}, ["equals", "equals(Ljava/lang/Object;)Z"]);
		addOverloads(mapMethods, function () {
			var es = mapEntries(this), h = 0;
			for (var i = 0; i < es.length; i++) { h = (h + (javaHashCode(rt, entryKey(es[i])) ^ javaHashCode(rt, entryVal(es[i])))) | 0; }
			return h;
		}, ["hashCode", "hashCode()I"]);

		var mapStatics = {};
		function mapOfFn() {
			var m = ctx.makeObj("java/util/LinkedHashMap", { _entries: [] });
			for (var i = 0; i + 1 < arguments.length; i += 2) {
				mapMethods.put.call(m, arguments[i], arguments[i + 1]);
			}
			return m;
		}
		mapStatics["of"] = mapOfFn;
		var mSig = "";
		for (var moi = 0; moi <= 10; moi++) {
			mapStatics["of(" + mSig + ")Ljava/util/Map;"] = mapOfFn;
			mSig += "Ljava/lang/Object;Ljava/lang/Object;";
		}
		addOverloads(mapStatics, function (entries) {
			var m = ctx.makeObj("java/util/LinkedHashMap", { _entries: [] });
			var arr = unwrapArray(entries) || [];
			for (var i = 0; i < arr.length; i++) {
				if (arr[i]) { mapMethods.put.call(m, arr[i]._key, arr[i]._val); }
			}
			return m;
		}, ["ofEntries", "ofEntries([Ljava/util/Map$Entry;)Ljava/util/Map;"]);
		addOverloads(mapStatics, function (k, v) { return makeEntry(k, v); }, ["entry", "entry(Ljava/lang/Object;Ljava/lang/Object;)Ljava/util/Map$Entry;"]);
		addOverloads(mapStatics, function (other) {
			var m = ctx.makeObj("java/util/LinkedHashMap", { _entries: [] });
			mapMethods.putAll.call(m, other);
			return m;
		}, ["copyOf", "copyOf(Ljava/util/Map;)Ljava/util/Map;"]);

		ctx.regClass("java/util/Map", { isInterface: true, methods: mapMethods, staticMethods: mapStatics });
		ctx.regClass("java/util/AbstractMap", { interfaces: ["java/util/Map"], methods: mapMethods });
		ctx.regClass("java/util/HashMap", { superName: "java/util/AbstractMap", interfaces: ["java/util/Map"], methods: mapMethods });
		ctx.regClass("java/util/LinkedHashMap", { superName: "java/util/HashMap", interfaces: ["java/util/Map"], methods: mapMethods });
		ctx.regClass("java/util/TreeMap", { superName: "java/util/AbstractMap", interfaces: ["java/util/Map"], methods: mapMethods });
		ctx.regClass("java/util/EnumMap", { superName: "java/util/AbstractMap", interfaces: ["java/util/Map"], methods: mapMethods });
		var idMapMethods = Object.assign({}, mapMethods);
		idMapMethods["<init>()V"] = function () { this._entries = []; this._identity = true; mapResetIdx(this); };
		idMapMethods["<init>(I)V"] = function () { this._entries = []; this._identity = true; mapResetIdx(this); };
		idMapMethods["<init>(Ljava/util/Map;)V"] = function (m) { this._entries = []; this._identity = true; mapResetIdx(this); if (m) { mapMethods.putAll.call(this, m); } };
		idMapMethods["<init>"] = function (a) { this._entries = []; this._identity = true; mapResetIdx(this); if (a && typeof a === "object" && (Array.isArray(a._entries) || typeof a.entrySet === "function")) { mapMethods.putAll.call(this, a); } };
		ctx.regClass("java/util/IdentityHashMap", { superName: "java/util/AbstractMap", interfaces: ["java/util/Map"], methods: idMapMethods });
		var weakMapMethods = Object.assign({}, mapMethods);
		function wmGet(self) {
			if (!self._wm && typeof WeakMap === "function") { self._wm = new WeakMap(); }
			return self._wm;
		}
		function isWeakKey(k) { return k !== null && k !== undefined && (typeof k === "object" || typeof k === "function"); }
		weakMapMethods["<init>()V"] = function () { this._entries = []; this._wm = typeof WeakMap === "function" ? new WeakMap() : null; mapResetIdx(this); };
		weakMapMethods["<init>(I)V"] = weakMapMethods["<init>()V"];
		weakMapMethods["<init>(IF)V"] = weakMapMethods["<init>()V"];
		weakMapMethods["<init>(Ljava/util/Map;)V"] = function (m) { weakMapMethods["<init>()V"].call(this); if (m) { weakMapMethods.putAll.call(this, m); } };
		weakMapMethods["<init>"] = function (a) { weakMapMethods["<init>()V"].call(this); if (a && typeof a === "object" && (Array.isArray(a._entries) || typeof a.entrySet === "function")) { weakMapMethods.putAll.call(this, a); } };
		addOverloads(weakMapMethods, function (k, v) {
			var wm = wmGet(this);
			if (wm && isWeakKey(k)) {
				var prev = wm.has(k) ? wm.get(k) : null;
				wm.set(k, v);
				return prev;
			}
			return mapMethods.put.call(this, k, v);
		}, ["put", "put(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;"]);
		addOverloads(weakMapMethods, function (k) {
			var wm = wmGet(this);
			if (wm && isWeakKey(k)) { return wm.has(k) ? wm.get(k) : null; }
			return mapMethods.get.call(this, k);
		}, ["get", "get(Ljava/lang/Object;)Ljava/lang/Object;"]);
		addOverloads(weakMapMethods, function (k, def) {
			var wm = wmGet(this);
			if (wm && isWeakKey(k)) { return wm.has(k) ? wm.get(k) : def; }
			return mapMethods.getOrDefault.call(this, k, def);
		}, ["getOrDefault", "getOrDefault(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;"]);
		addOverloads(weakMapMethods, function (k) {
			var wm = wmGet(this);
			if (wm && isWeakKey(k)) { return wm.has(k); }
			return mapMethods.containsKey.call(this, k);
		}, ["containsKey", "containsKey(Ljava/lang/Object;)Z"]);
		addOverloads(weakMapMethods, function (k, v) {
			var wm = wmGet(this);
			if (wm && isWeakKey(k)) {
				if (arguments.length >= 2) {
					if (wm.has(k) && javaEquals(rt, wm.get(k), v)) {
						wm.delete(k);
						return true;
					}
					return false;
				}
				var prev = wm.has(k) ? wm.get(k) : null;
				wm.delete(k);
				return prev;
			}
			return arguments.length >= 2 ? mapMethods["remove(Ljava/lang/Object;Ljava/lang/Object;)Z"].call(this, k, v) : mapMethods.remove.call(this, k);
		}, ["remove"]);
		weakMapMethods["remove(Ljava/lang/Object;)Ljava/lang/Object;"] = function (k) {
			var wm = wmGet(this);
			if (wm && isWeakKey(k)) {
				var prev = wm.has(k) ? wm.get(k) : null;
				wm.delete(k);
				return prev;
			}
			return mapMethods.remove.call(this, k);
		};
		weakMapMethods["remove(Ljava/lang/Object;Ljava/lang/Object;)Z"] = function (k, v) {
			var wm = wmGet(this);
			if (wm && isWeakKey(k)) {
				if (wm.has(k) && javaEquals(rt, wm.get(k), v)) {
					wm.delete(k);
					return true;
				}
				return false;
			}
			return mapMethods["remove(Ljava/lang/Object;Ljava/lang/Object;)Z"].call(this, k, v);
		};
		addOverloads(weakMapMethods, function (other) {
			if (!other) { return; }
			if (Array.isArray(other._entries)) {
				for (var i = 0; i < other._entries.length; i++) {
					weakMapMethods.put.call(this, other._entries[i][0], other._entries[i][1]);
				}
			} else if (typeof other.entrySet === "function") {
				var es = other.entrySet();
				var items = collectIterable(es);
				for (var j = 0; j < items.length; j++) {
					var e = items[j];
					if (e) { weakMapMethods.put.call(this, e._key !== undefined ? e._key : e.key, e._val !== undefined ? e._val : e.value); }
				}
			}
		}, ["putAll", "putAll(Ljava/util/Map;)V"]);
		addOverloads(weakMapMethods, function (k, v) {
			var wm = wmGet(this);
			if (wm && isWeakKey(k)) {
				if (wm.has(k)) {
					var ex = wm.get(k);
					if (ex !== null && ex !== undefined) { return ex; }
				}
				wm.set(k, v);
				return null;
			}
			return mapMethods.putIfAbsent.call(this, k, v);
		}, ["putIfAbsent", "putIfAbsent(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;"]);
		addOverloads(weakMapMethods, function (k, fn) {
			var wm = wmGet(this);
			if (wm && isWeakKey(k)) {
				if (wm.has(k)) {
					var ex = wm.get(k);
					if (ex !== null && ex !== undefined) { return ex; }
				}
				var nv = invokeJavaCallback(rt, fn, "apply", "(Ljava/lang/Object;)Ljava/lang/Object;", [k]);
				if (nv !== null && nv !== undefined) { wm.set(k, nv); }
				return nv;
			}
			return mapMethods.computeIfAbsent.call(this, k, fn);
		}, ["computeIfAbsent", "computeIfAbsent(Ljava/lang/Object;Ljava/util/function/Function;)Ljava/lang/Object;"]);
		addOverloads(weakMapMethods, function (k, fn) {
			var wm = wmGet(this);
			if (wm && isWeakKey(k)) {
				if (!wm.has(k)) { return null; }
				var oldV = wm.get(k);
				if (oldV === null || oldV === undefined) { return null; }
				var nv = invokeJavaCallback(rt, fn, "apply", "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;", [k, oldV]);
				if (nv !== null && nv !== undefined) { wm.set(k, nv); return nv; }
				wm.delete(k);
				return null;
			}
			return mapMethods.computeIfPresent.call(this, k, fn);
		}, ["computeIfPresent", "computeIfPresent(Ljava/lang/Object;Ljava/util/function/BiFunction;)Ljava/lang/Object;"]);
		addOverloads(weakMapMethods, function (k, fn) {
			var wm = wmGet(this);
			if (wm && isWeakKey(k)) {
				var oldV = wm.has(k) ? wm.get(k) : null;
				var nv = invokeJavaCallback(rt, fn, "apply", "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;", [k, oldV]);
				if (nv !== null && nv !== undefined) { wm.set(k, nv); return nv; }
				wm.delete(k);
				return null;
			}
			return mapMethods.compute.call(this, k, fn);
		}, ["compute", "compute(Ljava/lang/Object;Ljava/util/function/BiFunction;)Ljava/lang/Object;"]);
		addOverloads(weakMapMethods, function (k, val, fn) {
			var wm = wmGet(this);
			if (wm && isWeakKey(k)) {
				var oldV = wm.has(k) ? wm.get(k) : null;
				var nv = (oldV === null || oldV === undefined)
					? val
					: invokeJavaCallback(rt, fn, "apply", "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;", [oldV, val]);
				if (nv === null || nv === undefined) { wm.delete(k); return null; }
				wm.set(k, nv);
				return nv;
			}
			return mapMethods.merge.call(this, k, val, fn);
		}, ["merge", "merge(Ljava/lang/Object;Ljava/lang/Object;Ljava/util/function/BiFunction;)Ljava/lang/Object;"]);
		weakMapMethods["replace(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;"] = function (k, v) {
			var wm = wmGet(this);
			if (wm && isWeakKey(k)) {
				if (!wm.has(k)) { return null; }
				var prev = wm.get(k);
				wm.set(k, v);
				return prev;
			}
			return mapMethods["replace(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;"].call(this, k, v);
		};
		weakMapMethods["replace(Ljava/lang/Object;Ljava/lang/Object;Ljava/lang/Object;)Z"] = function (k, oldV, newV) {
			var wm = wmGet(this);
			if (wm && isWeakKey(k)) {
				if (wm.has(k) && javaEquals(rt, wm.get(k), oldV)) {
					wm.set(k, newV);
					return true;
				}
				return false;
			}
			return mapMethods["replace(Ljava/lang/Object;Ljava/lang/Object;Ljava/lang/Object;)Z"].call(this, k, oldV, newV);
		};
		weakMapMethods.replace = function (k, a, b) {
			return arguments.length >= 3
				? weakMapMethods["replace(Ljava/lang/Object;Ljava/lang/Object;Ljava/lang/Object;)Z"].call(this, k, a, b)
				: weakMapMethods["replace(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;"].call(this, k, a);
		};
		addOverloads(weakMapMethods, function () {
			if (typeof WeakMap === "function") { this._wm = new WeakMap(); }
			mapEntries(this).length = 0;
			mapResetIdx(this);
		}, ["clear", "clear()V"]);
		ctx.regClass("java/util/WeakHashMap", { superName: "java/util/AbstractMap", interfaces: ["java/util/Map"], methods: weakMapMethods });
		ctx.regClass("java/util/concurrent/ConcurrentMap", { isInterface: true, interfaces: ["java/util/Map"] });
		var chmStatics = {};
		addOverloads(chmStatics, function () {
			return ctx.makeObj("java/util/concurrent/ConcurrentHashMap$KeySetView", { _arr: [] });
		}, ["newKeySet", "newKeySet()Ljava/util/concurrent/ConcurrentHashMap$KeySetView;", "newKeySet(I)Ljava/util/concurrent/ConcurrentHashMap$KeySetView;"]);
		ctx.regClass("java/util/concurrent/ConcurrentHashMap", { superName: "java/util/HashMap", interfaces: ["java/util/concurrent/ConcurrentMap"], methods: mapMethods, staticMethods: chmStatics });

		function setEnsureIdx(self) {
			var a = arrOf(self);
			if (self._setIdx && self._setIdxCount === a.length) { return self._setIdx; }
			var idx = new Map();
			var buckets = new Map();
			for (var i = 0; i < a.length; i++) {
				var el = a[i];
				if (el === null || el === undefined || typeof el !== "object") { idx.set(el, i); }
				else {
					var h = javaHashCode(rt, el);
					var b = buckets.get(h);
					if (!b) { buckets.set(h, [[el, i]]); }
					else { b.push([el, i]); }
				}
			}
			self._setIdx = idx;
			self._setBuckets = buckets;
			self._setIdxCount = a.length;
			return idx;
		}
		function setHasEl(self, e) {
			var a = arrOf(self);
			if (a.length === 0) { return false; }
			if (a.length <= 6 && !self._setIdx) {
				for (var i = 0; i < a.length; i++) { if (javaEquals(rt, a[i], e)) { return true; } }
				return false;
			}
			var idx = setEnsureIdx(self);
			if (e === null || e === undefined || typeof e !== "object") { return idx.has(e); }
			var b = self._setBuckets.get(javaHashCode(rt, e));
			if (!b) { return false; }
			for (var j = 0; j < b.length; j++) { if (javaEquals(rt, b[j][0], e)) { return true; } }
			return false;
		}
		function setResetIdx(self) { self._setIdx = null; self._setBuckets = null; self._setIdxCount = -1; }
		var setMethods = Object.assign({}, listMethods);
		setMethods["<init>()V"] = function () { this._arr = []; this._items = this._arr; setResetIdx(this); };
		setMethods["<init>(I)V"] = function () { this._arr = []; this._items = this._arr; setResetIdx(this); };
		setMethods["<init>(IF)V"] = function () { this._arr = []; this._items = this._arr; setResetIdx(this); };
		setMethods["<init>(Ljava/util/Collection;)V"] = function (c) {
			this._arr = []; this._items = this._arr; setResetIdx(this);
			var items = extractIterableItems(c);
			for (var i = 0; i < items.length; i++) { setMethods["add(Ljava/lang/Object;)Z"].call(this, items[i]); }
		};
		setMethods["<init>"] = function (a) {
			this._arr = []; this._items = this._arr; setResetIdx(this);
			if (a && typeof a === "object") { setMethods["<init>(Ljava/util/Collection;)V"].call(this, a); }
		};
		setMethods["contains(Ljava/lang/Object;)Z"] = function (e) { return setHasEl(this, e); };
		setMethods["contains"] = setMethods["contains(Ljava/lang/Object;)Z"];
		setMethods["add(Ljava/lang/Object;)Z"] = function (e) {
			if (setHasEl(this, e)) { return false; }
			var a = arrOf(this);
			var pos = a.length;
			a.push(e);
			if (this._setIdx && this._setIdxCount === pos) {
				if (e === null || e === undefined || typeof e !== "object") { this._setIdx.set(e, pos); }
				else {
					var h = javaHashCode(rt, e);
					var b = this._setBuckets.get(h);
					if (!b) { this._setBuckets.set(h, [[e, pos]]); }
					else { b.push([e, pos]); }
				}
				this._setIdxCount = a.length;
			}
			return true;
		};
		setMethods["add"] = setMethods["add(Ljava/lang/Object;)Z"];
		setMethods["remove(Ljava/lang/Object;)Z"] = function (e) {
			var a = arrOf(this);
			var prevLen = a.length;
			if (prevLen === 0) { return false; }
			var pos = -1;
			var isPrim = (e === null || e === undefined || typeof e !== "object");
			var h = 0, b = null, bIdx = -1;
			if (prevLen <= 6 && !this._setIdx) {
				for (var si = 0; si < prevLen; si++) {
					if (javaEquals(rt, a[si], e)) { pos = si; break; }
				}
				if (pos < 0) { return false; }
			} else {
				var idx = setEnsureIdx(this);
				if (isPrim) {
					var p = idx.get(e);
					if (p === undefined) { return false; }
					if (p < prevLen && (a[p] === e || (e !== e && a[p] !== a[p]))) {
						pos = p;
					} else {
						for (var pi = 0; pi < prevLen; pi++) {
							if (a[pi] === e || (e !== e && a[pi] !== a[pi])) { pos = pi; break; }
						}
					}
				} else {
					h = javaHashCode(rt, e);
					b = this._setBuckets.get(h);
					if (!b) { return false; }
					for (var bi = 0; bi < b.length; bi++) {
						if (javaEquals(rt, b[bi][0], e)) {
							bIdx = bi;
							var bp = b[bi][1];
							if (bp < prevLen && javaEquals(rt, a[bp], e)) {
								pos = bp;
							} else {
								for (var oi = 0; oi < prevLen; oi++) {
									if (javaEquals(rt, a[oi], e)) { pos = oi; break; }
								}
							}
							break;
						}
					}
					if (bIdx < 0) { return false; }
				}
				if (pos < 0) { return false; }
			}
			var isUnordered = (this.__cls === "java/util/HashSet");
			var moved;
			var last = prevLen - 1;
			if (isUnordered) {
				if (pos !== last) {
					moved = a[last];
					a[pos] = moved;
				}
				a.pop();
			} else {
				a.splice(pos, 1);
			}
			if (this._setIdx && this._setIdxCount === prevLen) {
				if (isPrim) {
					this._setIdx.delete(e);
				} else if (b && bIdx >= 0) {
					if (b.length === 1) { this._setBuckets.delete(h); }
					else { b[bIdx] = b[b.length - 1]; b.pop(); }
				}
				if (isUnordered && pos !== last) {
					if (moved === null || moved === undefined || typeof moved !== "object") {
						this._setIdx.set(moved, pos);
					} else if (this._setBuckets) {
						var mb = this._setBuckets.get(javaHashCode(rt, moved));
						if (mb) {
							for (var mi = 0; mi < mb.length; mi++) {
								if (mb[mi][0] === moved) { mb[mi][1] = pos; break; }
							}
						}
					}
				}
				this._setIdxCount = a.length;
			} else {
				setResetIdx(this);
			}
			return true;
		};
		setMethods["remove"] = setMethods["remove(Ljava/lang/Object;)Z"];
		function buildCollectionLookup(items) {
			var primSet = null, objBuckets = null;
			for (var i = 0; i < items.length; i++) {
				var el = items[i];
				if (el === null || el === undefined || typeof el !== "object") {
					if (!primSet) { primSet = new Set(); }
					primSet.add(el);
				} else {
					if (!objBuckets) { objBuckets = new Map(); }
					var h = javaHashCode(rt, el);
					var b = objBuckets.get(h);
					if (!b) { objBuckets.set(h, [el]); }
					else { b.push(el); }
				}
			}
			return { primSet: primSet, objBuckets: objBuckets };
		}
		function collectionLookupHas(lk, el) {
			if (el === null || el === undefined || typeof el !== "object") {
				return !!(lk.primSet && lk.primSet.has(el));
			}
			if (!lk.objBuckets) { return false; }
			var b = lk.objBuckets.get(javaHashCode(rt, el));
			if (!b) { return false; }
			for (var j = 0; j < b.length; j++) {
				if (javaEquals(rt, b[j], el)) { return true; }
			}
			return false;
		}
		addOverloads(setMethods, function (c) {
			var items = extractIterableItems(c);
			for (var i = 0; i < items.length; i++) {
				if (!setHasEl(this, items[i])) { return false; }
			}
			return true;
		}, ["containsAll", "containsAll(Ljava/util/Collection;)Z"]);
		addOverloads(setMethods, function (pred) {
			var changed = listMethods["removeIf(Ljava/util/function/Predicate;)Z"].call(this, pred);
			if (changed) { setResetIdx(this); }
			return changed;
		}, ["removeIf", "removeIf(Ljava/util/function/Predicate;)Z"]);
		addOverloads(setMethods, function (c) {
			var a = arrOf(this), n = a.length;
			if (n === 0) { return false; }
			if (c === this) { a.length = 0; setResetIdx(this); return true; }
			var items = extractIterableItems(c), m = items.length;
			if (m === 0) { return false; }
			if (m <= 4 && n > 6) {
				var any = false;
				for (var ri = 0; ri < m; ri++) {
					if (setMethods["remove(Ljava/lang/Object;)Z"].call(this, items[ri])) { any = true; }
				}
				return any;
			}
			var lk = buildCollectionLookup(items);
			var writeIdx = 0;
			for (var i = 0; i < n; i++) {
				var el = a[i];
				if (!collectionLookupHas(lk, el)) {
					if (writeIdx !== i) { a[writeIdx] = el; }
					writeIdx++;
				}
			}
			if (writeIdx !== n) {
				a.length = writeIdx;
				setResetIdx(this);
				return true;
			}
			return false;
		}, ["removeAll", "removeAll(Ljava/util/Collection;)Z"]);
		addOverloads(setMethods, function (c) {
			var a = arrOf(this), n = a.length;
			if (n === 0 || c === this) { return false; }
			var items = extractIterableItems(c), m = items.length;
			if (m === 0) { a.length = 0; setResetIdx(this); return true; }
			var lk = buildCollectionLookup(items);
			var writeIdx = 0;
			for (var i = 0; i < n; i++) {
				var el = a[i];
				if (collectionLookupHas(lk, el)) {
					if (writeIdx !== i) { a[writeIdx] = el; }
					writeIdx++;
				}
			}
			if (writeIdx !== n) {
				a.length = writeIdx;
				setResetIdx(this);
				return true;
			}
			return false;
		}, ["retainAll", "retainAll(Ljava/util/Collection;)Z"]);
		setMethods["clear()V"] = function () { arrOf(this).length = 0; setResetIdx(this); };
		setMethods["clear"] = setMethods["clear()V"];
		setMethods["addAll(Ljava/util/Collection;)Z"] = function (c) {
			var items = extractIterableItems(c), changed = false;
			for (var i = 0; i < items.length; i++) { if (setMethods["add(Ljava/lang/Object;)Z"].call(this, items[i])) { changed = true; } }
			return changed;
		};
		setMethods["addAll"] = setMethods["addAll(Ljava/util/Collection;)Z"];

		var setStatics = {};
		function setOfFn() {
			var s = ctx.makeObj("java/util/LinkedHashSet", { _arr: [] });
			var items = (arguments.length === 1 && (Array.isArray(arguments[0]) || (arguments[0] && Array.isArray(arguments[0].data))))
				? unwrapArray(arguments[0]) : arguments;
			for (var i = 0; i < items.length; i++) { setMethods["add(Ljava/lang/Object;)Z"].call(s, items[i]); }
			return s;
		}
		setStatics["of"] = setOfFn;
		setStatics["of([Ljava/lang/Object;)Ljava/util/Set;"] = function (arr) {
			var s = ctx.makeObj("java/util/LinkedHashSet", { _arr: [] });
			var a = unwrapArray(arr) || [];
			for (var i = 0; i < a.length; i++) { setMethods["add(Ljava/lang/Object;)Z"].call(s, a[i]); }
			return s;
		};
		var sSig = "";
		for (var soi = 0; soi <= 10; soi++) {
			setStatics["of(" + sSig + ")Ljava/util/Set;"] = setOfFn;
			sSig += "Ljava/lang/Object;";
		}
		addOverloads(setStatics, function (c) {
			var s = ctx.makeObj("java/util/LinkedHashSet", { _arr: [] });
			setMethods["addAll(Ljava/util/Collection;)Z"].call(s, c);
			return s;
		}, ["copyOf", "copyOf(Ljava/util/Collection;)Ljava/util/Set;"]);

		ctx.regClass("java/util/Set", { isInterface: true, interfaces: ["java/util/Collection"], methods: setMethods, staticMethods: setStatics });
		ctx.regClass("java/util/HashSet", { superName: "java/util/AbstractCollection", interfaces: ["java/util/Set"], methods: setMethods });
		ctx.regClass("java/util/LinkedHashSet", { superName: "java/util/HashSet", interfaces: ["java/util/Set"], methods: setMethods });
		ctx.regClass("java/util/TreeSet", { superName: "java/util/HashSet", interfaces: ["java/util/Set"], methods: setMethods });
		ctx.regClass("java/util/concurrent/ConcurrentHashMap$KeySetView", { superName: "java/util/HashSet", interfaces: ["java/util/Set"], methods: setMethods });
		ctx.regClass("java/util/concurrent/CopyOnWriteArraySet", { superName: "java/util/HashSet", interfaces: ["java/util/Set"], methods: setMethods });

		var bitSetMethods = {};
		function bsBits(o) { return o._bits || (o._bits = []); }
		addOverloads(bitSetMethods, function () { this._bits = []; }, ["<init>", "<init>()V", "<init>(I)V"]);
		addOverloads(bitSetMethods, function (idx, val) {
			var b = bsBits(this), i = toInt(idx);
			if (i >= 0) { b[i] = arguments.length >= 2 ? toBool(val) : true; }
		}, ["set", "set(I)V", "set(IZ)V"]);
		addOverloads(bitSetMethods, function (idx) {
			var b = bsBits(this);
			if (arguments.length === 0) { b.length = 0; return; }
			var i = toInt(idx);
			if (i >= 0 && i < b.length) { b[i] = false; }
		}, ["clear", "clear()V", "clear(I)V"]);
		addOverloads(bitSetMethods, function (idx) { var i = toInt(idx); return i >= 0 && !!bsBits(this)[i]; }, ["get", "get(I)Z"]);
		addOverloads(bitSetMethods, function (idx) { var b = bsBits(this), i = toInt(idx); if (i >= 0) { b[i] = !b[i]; } }, ["flip", "flip(I)V"]);
		addOverloads(bitSetMethods, function () { var b = bsBits(this), c = 0; for (var i = 0; i < b.length; i++) { if (b[i]) { c++; } } return c; }, ["cardinality", "cardinality()I"]);
		addOverloads(bitSetMethods, function () { var b = bsBits(this); for (var i = 0; i < b.length; i++) { if (b[i]) { return false; } } return true; }, ["isEmpty", "isEmpty()Z"]);
		addOverloads(bitSetMethods, function () { var b = bsBits(this); for (var i = b.length - 1; i >= 0; i--) { if (b[i]) { return i + 1; } } return 0; }, ["length", "length()I"]);
		addOverloads(bitSetMethods, function () { return Math.max(64, bsBits(this).length); }, ["size", "size()I"]);
		ctx.regClass("java/util/BitSet", { methods: bitSetMethods });

		var pqMethods = Object.assign({}, listMethods);
		function pqCmp(q, x, y) {
			if (q._cmp) { return toInt(invokeJavaCallback(rt, q._cmp, "compare", "(Ljava/lang/Object;Ljava/lang/Object;)I", [x, y])); }
			return javaCompare(rt, x, y);
		}
		function pqSiftUp(q, a, k) {
			var x = a[k];
			while (k > 0) {
				var p = (k - 1) >>> 1;
				if (pqCmp(q, x, a[p]) >= 0) { break; }
				a[k] = a[p];
				k = p;
			}
			a[k] = x;
		}
		function pqSiftDown(q, a, k) {
			var n = a.length, half = n >>> 1, x = a[k];
			while (k < half) {
				var c = (k << 1) + 1;
				var right = c + 1;
				if (right < n && pqCmp(q, a[right], a[c]) < 0) { c = right; }
				if (pqCmp(q, x, a[c]) <= 0) { break; }
				a[k] = a[c];
				k = c;
			}
			a[k] = x;
		}
		function pqHeapify(q) {
			var a = arrOf(q);
			for (var i = (a.length >>> 1) - 1; i >= 0; i--) { pqSiftDown(q, a, i); }
		}
		pqMethods["<init>"] = function (a, b) {
			this._arr = [];
			this._cmp = null;
			if (arguments.length === 1) {
				if (a && typeof a === "object" && (a._arr || a._items || typeof a.iterator === "function")) {
					this._arr = extractIterableItems(a);
				} else if (a && typeof a === "object") {
					this._cmp = a;
				}
			} else if (arguments.length >= 2) {
				this._cmp = b || null;
			}
			pqHeapify(this);
		};
		pqMethods["<init>()V"] = function () { this._arr = []; this._cmp = null; };
		pqMethods["<init>(I)V"] = function () { this._arr = []; this._cmp = null; };
		pqMethods["<init>(Ljava/util/Comparator;)V"] = function (c) { this._arr = []; this._cmp = c || null; };
		pqMethods["<init>(ILjava/util/Comparator;)V"] = function (n, c) { this._arr = []; this._cmp = c || null; };
		pqMethods["<init>(Ljava/util/Collection;)V"] = function (c) { this._arr = extractIterableItems(c); this._cmp = null; pqHeapify(this); };
		addOverloads(pqMethods, function (e) { var a = arrOf(this); a.push(e); pqSiftUp(this, a, a.length - 1); return true; },
			["add", "add(Ljava/lang/Object;)Z", "offer", "offer(Ljava/lang/Object;)Z"]);
		addOverloads(pqMethods, function () {
			var a = arrOf(this);
			if (!a.length) { return null; }
			var top = a[0];
			var last = a.pop();
			if (a.length > 0) { a[0] = last; pqSiftDown(this, a, 0); }
			return top;
		}, ["poll", "poll()Ljava/lang/Object;"]);
		addOverloads(pqMethods, function () { var a = arrOf(this); return a.length ? a[0] : null; },
			["peek", "peek()Ljava/lang/Object;", "element", "element()Ljava/lang/Object;"]);
		ctx.regClass("java/util/PriorityQueue", { superName: "java/util/AbstractCollection", interfaces: ["java/util/Queue"], methods: pqMethods });

		var simpleEntryMethods = {
			"<init>": function (k, v) { this._key = k; this._val = v; },
			"<init>(Ljava/lang/Object;Ljava/lang/Object;)V": function (k, v) { this._key = k; this._val = v; },
			getKey: function () { return this._key; }, "getKey()Ljava/lang/Object;": function () { return this._key; },
			getValue: function () { return this._val; }, "getValue()Ljava/lang/Object;": function () { return this._val; },
			setValue: function (v) { var old = this._val; this._val = v; return old; },
			"setValue(Ljava/lang/Object;)Ljava/lang/Object;": function (v) { var old = this._val; this._val = v; return old; },
			equals: function (o) { return !!(o && javaEquals(rt, this._key, o._key) && javaEquals(rt, this._val, o._val)); },
			"equals(Ljava/lang/Object;)Z": function (o) { return this.equals(o); },
			hashCode: function () { return (javaHashCode(rt, this._key) ^ javaHashCode(rt, this._val)) | 0; },
			"hashCode()I": function () { return this.hashCode(); },
			toString: function () { return javaToString(rt, this._key) + "=" + javaToString(rt, this._val); }
		};
		ctx.regClass("java/util/AbstractMap$SimpleEntry", { interfaces: ["java/util/Map$Entry"], methods: simpleEntryMethods });
		ctx.regClass("java/util/AbstractMap$SimpleImmutableEntry", { interfaces: ["java/util/Map$Entry"], methods: simpleEntryMethods });

		ctx.regClass("java/time/Duration", {
			methods: {
				toMillis: function () { return makeLong(ctx, this._ms || 0); }, "toMillis()J": function () { return makeLong(ctx, this._ms || 0); },
				getSeconds: function () { return makeLong(ctx, Math.floor((this._ms || 0) / 1000)); },
				toSeconds: function () { return makeLong(ctx, Math.floor((this._ms || 0) / 1000)); }
			},
			staticMethods: {
				ofMillis: function (n) { return ctx.makeObj("java/time/Duration", { _ms: toNum(n) }); },
				ofSeconds: function (n) { return ctx.makeObj("java/time/Duration", { _ms: toNum(n) * 1000 }); },
				ofMinutes: function (n) { return ctx.makeObj("java/time/Duration", { _ms: toNum(n) * 60000 }); },
				ofHours: function (n) { return ctx.makeObj("java/time/Duration", { _ms: toNum(n) * 3600000 }); }
			}
		});
		ctx.regClass("java/net/URI", {
			methods: {
				"<init>": function (s) { this._uri = toJsStr(s || ""); },
				toString: function () { return this._uri || ""; }, "toString()Ljava/lang/String;": function () { return this._uri || ""; },
				getScheme: function () { var m = /^([a-zA-Z][a-zA-Z0-9+.-]*):/.exec(this._uri || ""); return m ? m[1] : null; },
				getHost: function () { var m = /^[^:]+:\/\/([^/:]+)/.exec(this._uri || ""); return m ? m[1] : null; },
				getPath: function () { return this._uri || ""; }
			},
			staticMethods: {
				create: function (s) { return ctx.makeObj("java/net/URI", { _uri: toJsStr(s || "") }); }
			}
		});
		ctx.regClass("java/text/DecimalFormat", {
			superName: "java/text/NumberFormat",
			methods: {
				"<init>": function (pat) { this._pat = pat ? toJsStr(pat) : "#.##"; },
				format: function (n) { return String(toNum(n)); },
				"format(D)Ljava/lang/String;": function (n) { return String(toNum(n)); },
				"format(J)Ljava/lang/String;": function (n) { return String(n); }
			}
		});

		var arraysStatics = {};
		addOverloads(arraysStatics, function (arr) { return makeListObj((unwrapArray(arr) || []).slice()); },
			["asList", "asList([Ljava/lang/Object;)Ljava/util/List;"]);
		addOverloads(arraysStatics, function (arr, newLen, newType) {
			var src = unwrapArray(arr) || [], n = Math.max(0, toInt(newLen));
			if (ArrayBuffer.isView(src)) {
				var ta = new src.constructor(n);
				if (n > 0 && src.length > 0) { ta.set(src.subarray(0, Math.min(src.length, n))); }
				if (arr && arr.__cls) { return makeTypedArray(rt, arr.__cls, ta); }
				if (src instanceof Int8Array) { return makeByteArray(rt, ta); }
				if (src instanceof Uint16Array) { return makeCharArray(rt, ta); }
				if (src instanceof Int32Array) { return makeTypedArray(rt, "[I", ta); }
				if (src instanceof Float32Array) { return makeTypedArray(rt, "[F", ta); }
				if (src instanceof Float64Array) { return makeTypedArray(rt, "[D", ta); }
				if (src instanceof Int16Array) { return makeTypedArray(rt, "[S", ta); }
				if (src instanceof Uint8Array) { return makeTypedArray(rt, "[Z", ta); }
				return makeTypedArray(rt, "[J", ta);
			}
			var out = new Array(n);
			for (var i = 0; i < n; i++) { out[i] = i < src.length ? src[i] : null; }
			var elemDesc = "Ljava/lang/Object;";
			if (newType && (newType._internalName || newType._name)) {
				var nt = String(newType._internalName || newType._name);
				if (nt.charAt(0) === "[") { elemDesc = nt.slice(1); }
			} else if (arr && arr.__cls && arr.__cls.charAt(0) === "[") {
				elemDesc = arr.__cls.slice(1);
			}
			return makeObjectArray(rt, elemDesc, out);
		}, ["copyOf", "copyOf([Ljava/lang/Object;I)[Ljava/lang/Object;", "copyOf([BI)[B", "copyOf([CI)[C", "copyOf([SI)[S", "copyOf([II)[I", "copyOf([JI)[J", "copyOf([FI)[F", "copyOf([DI)[D", "copyOf([ZI)[Z", "copyOf([Ljava/lang/Object;ILjava/lang/Class;)[Ljava/lang/Object;"]);
		addOverloads(arraysStatics, function (arr, from, to) {
			var src = unwrapArray(arr) || [], f = toInt(from), t = toInt(to), n = Math.max(0, t - f);
			if (ArrayBuffer.isView(src)) {
				var ta = new src.constructor(n);
				if (n > 0 && f >= 0 && f < src.length) {
					ta.set(src.subarray(f, Math.min(src.length, f + n)), 0);
				}
				if (arr && arr.__cls) { return makeTypedArray(rt, arr.__cls, ta); }
				if (src instanceof Int8Array) { return makeByteArray(rt, ta); }
				if (src instanceof Uint16Array) { return makeCharArray(rt, ta); }
				if (src instanceof Int32Array) { return makeTypedArray(rt, "[I", ta); }
				if (src instanceof Float32Array) { return makeTypedArray(rt, "[F", ta); }
				if (src instanceof Float64Array) { return makeTypedArray(rt, "[D", ta); }
				if (src instanceof Int16Array) { return makeTypedArray(rt, "[S", ta); }
				if (src instanceof Uint8Array) { return makeTypedArray(rt, "[Z", ta); }
				return makeTypedArray(rt, "[J", ta);
			}
			var out = new Array(n);
			for (var i = 0; i < n; i++) { out[i] = (f + i) < src.length ? src[f + i] : null; }
			var elemDesc = (arr && arr.__cls && arr.__cls.charAt(0) === "[") ? arr.__cls.slice(1) : "Ljava/lang/Object;";
			return makeObjectArray(rt, elemDesc, out);
		}, ["copyOfRange", "copyOfRange([Ljava/lang/Object;II)[Ljava/lang/Object;", "copyOfRange([BII)[B", "copyOfRange([CII)[C", "copyOfRange([SII)[S", "copyOfRange([III)[I", "copyOfRange([JII)[J", "copyOfRange([FII)[F", "copyOfRange([DII)[D", "copyOfRange([ZII)[Z"]);
		addOverloads(arraysStatics, function (arr, a, b, c) {
			var dst = unwrapArray(arr);
			if (!dst) { return; }
			var start = arguments.length >= 4 ? toInt(a) : 0;
			var end = arguments.length >= 4 ? toInt(b) : dst.length;
			var val = arguments.length >= 4 ? c : a;
			if (start < 0) { start = 0; }
			if (end > dst.length) { end = dst.length; }
			if (start < end) { dst.fill(val, start, end); }
		}, ["fill", "fill([Ljava/lang/Object;Ljava/lang/Object;)V", "fill([Ljava/lang/Object;IILjava/lang/Object;)V",
			"fill([II)V", "fill([IIII)V", "fill([BB)V", "fill([BIIB)V", "fill([CC)V", "fill([CIIC)V", "fill([DD)V", "fill([DIID)V", "fill([FF)V", "fill([FIIF)V", "fill([ZZ)V", "fill([ZIIZ)V", "fill([JJ)V", "fill([JIIJ)V", "fill([SS)V", "fill([SIIS)V"]);
		addOverloads(arraysStatics, function (arr, cmp) {
			var dst = unwrapArray(arr);
			if (!dst) { return; }
			if (ArrayBuffer.isView(dst)) { dst.sort(); return; }
			if (cmp && typeof cmp === "object" || typeof cmp === "function") {
				dst.sort(function (x, y) { return toInt(invokeJavaCallback(rt, cmp, "compare", "(Ljava/lang/Object;Ljava/lang/Object;)I", [x, y])); });
			} else {
				dst.sort(function (x, y) { return javaCompare(rt, x, y); });
			}
		}, ["sort", "sort([Ljava/lang/Object;)V", "sort([Ljava/lang/Object;Ljava/util/Comparator;)V", "sort([I)V", "sort([J)V", "sort([F)V", "sort([D)V", "sort([B)V", "sort([C)V"]);
		addOverloads(arraysStatics, function (a, b) {
			var x = unwrapArray(a), y = unwrapArray(b);
			if (x === y) { return true; }
			if (!x || !y || x.length !== y.length) { return false; }
			for (var i = 0; i < x.length; i++) { if (!javaEquals(rt, x[i], y[i])) { return false; } }
			return true;
		}, ["equals", "equals([Ljava/lang/Object;[Ljava/lang/Object;)Z", "equals([I[I)Z", "equals([B[B)Z", "equals([C[C)Z", "equals([D[D)Z", "equals([F[F)Z", "equals([Z[Z)Z"]);
		addOverloads(arraysStatics, function (arr) {
			var a = unwrapArray(arr);
			if (!a) { return "null"; }
			var parts = [];
			for (var i = 0; i < a.length; i++) { parts.push(javaToString(rt, a[i])); }
			return "[" + parts.join(", ") + "]";
		}, ["toString", "toString([Ljava/lang/Object;)Ljava/lang/String;", "toString([I)Ljava/lang/String;", "toString([B)Ljava/lang/String;", "toString([C)Ljava/lang/String;", "toString([D)Ljava/lang/String;", "toString([F)Ljava/lang/String;", "toString([Z)Ljava/lang/String;", "deepToString", "deepToString([Ljava/lang/Object;)Ljava/lang/String;"]);
		addOverloads(arraysStatics, function (arr) {
			var a = unwrapArray(arr) || [], out = [];
			for (var i = 0; i < a.length; i++) { out.push(a[i]); }
			return ctx.makeObj("java/util/stream/Stream", { _arr: out });
		}, ["stream", "stream([Ljava/lang/Object;)Ljava/util/stream/Stream;"]);
		addOverloads(arraysStatics, function (arr) {
			var a = unwrapArray(arr) || [], out = new Array(a.length);
			for (var i = 0; i < a.length; i++) { out[i] = a[i] | 0; }
			return ctx.makeObj("java/util/stream/IntStream", { _nums: out });
		}, ["stream([I)Ljava/util/stream/IntStream;"]);
		ctx.regClass("java/util/Arrays", { staticMethods: arraysStatics });

		var colStatics = {};
		addOverloads(colStatics, function () { return makeListObj([]); }, ["emptyList", "emptyList()Ljava/util/List;"]);
		addOverloads(colStatics, function () { return ctx.makeObj("java/util/HashMap", { _entries: [] }); }, ["emptyMap", "emptyMap()Ljava/util/Map;"]);
		addOverloads(colStatics, function () { return ctx.makeObj("java/util/HashSet", { _arr: [] }); }, ["emptySet", "emptySet()Ljava/util/Set;"]);
		addOverloads(colStatics, function () { return ctx.makeObj("java/util/Iterator", { _arr: [], _idx: 0 }); }, ["emptyIterator", "emptyIterator()Ljava/util/Iterator;"]);
		addOverloads(colStatics, function (e) { return makeListObj([e]); }, ["singletonList", "singletonList(Ljava/lang/Object;)Ljava/util/List;"]);
		addOverloads(colStatics, function (e) { return ctx.makeObj("java/util/HashSet", { _arr: [e] }); }, ["singleton", "singleton(Ljava/lang/Object;)Ljava/util/Set;"]);
		addOverloads(colStatics, function (k, v) { return ctx.makeObj("java/util/HashMap", { _entries: [makeEntry(k, v)] }); }, ["singletonMap", "singletonMap(Ljava/lang/Object;Ljava/lang/Object;)Ljava/util/Map;"]);
		addOverloads(colStatics, function (l) { return l; },
			["unmodifiableList", "unmodifiableList(Ljava/util/List;)Ljava/util/List;",
			 "unmodifiableMap", "unmodifiableMap(Ljava/util/Map;)Ljava/util/Map;",
			 "unmodifiableSet", "unmodifiableSet(Ljava/util/Set;)Ljava/util/Set;",
			 "unmodifiableCollection", "unmodifiableCollection(Ljava/util/Collection;)Ljava/util/Collection;",
			 "synchronizedList", "synchronizedList(Ljava/util/List;)Ljava/util/List;",
			 "synchronizedMap", "synchronizedMap(Ljava/util/Map;)Ljava/util/Map;",
			 "synchronizedSet", "synchronizedSet(Ljava/util/Set;)Ljava/util/Set;"]);
		addOverloads(colStatics, function (l, cmp) { listMethods.sort.call(l, cmp); }, ["sort", "sort(Ljava/util/List;)V", "sort(Ljava/util/List;Ljava/util/Comparator;)V"]);
		addOverloads(colStatics, function (l) { arrOf(l).reverse(); }, ["reverse", "reverse(Ljava/util/List;)V"]);
		addOverloads(colStatics, function (l) {
			var a = arrOf(l);
			for (var i = a.length - 1; i > 0; i--) {
				var j = Math.floor(Math.random() * (i + 1));
				var tmp = a[i]; a[i] = a[j]; a[j] = tmp;
			}
		}, ["shuffle", "shuffle(Ljava/util/List;)V", "shuffle(Ljava/util/List;Ljava/util/Random;)V"]);
		addOverloads(colStatics, function () { return ctx.nativeDefs["java/util/Comparator"].staticMethods.reverseOrder(); }, ["reverseOrder", "reverseOrder()Ljava/util/Comparator;"]);
		addOverloads(colStatics, function (c, elems) {
			var arr = unwrapArray(elems) || [], changed = false;
			for (var i = 0; i < arr.length; i++) { if (c.add(arr[i])) { changed = true; } }
			return changed;
		}, ["addAll", "addAll(Ljava/util/Collection;[Ljava/lang/Object;)Z"]);
		var setFromMapMethods = {};
		function sfmKeySet(self) {
			return rt.invokeInterface(self._backingMap, "java/util/Map", "keySet", "()Ljava/util/Set;", []);
		}
		addOverloads(setFromMapMethods, function (e) {
			var prev = rt.invokeInterface(this._backingMap, "java/util/Map", "put", "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;", [e, rt._boolTrue || true]);
			return prev === null || prev === undefined;
		}, ["add", "add(Ljava/lang/Object;)Z"]);
		addOverloads(setFromMapMethods, function (e) {
			return toBool(rt.invokeInterface(this._backingMap, "java/util/Map", "containsKey", "(Ljava/lang/Object;)Z", [e]));
		}, ["contains", "contains(Ljava/lang/Object;)Z"]);
		addOverloads(setFromMapMethods, function (e) {
			var prev = rt.invokeInterface(this._backingMap, "java/util/Map", "remove", "(Ljava/lang/Object;)Ljava/lang/Object;", [e]);
			return prev !== null && prev !== undefined;
		}, ["remove", "remove(Ljava/lang/Object;)Z"]);
		addOverloads(setFromMapMethods, function () {
			rt.invokeInterface(this._backingMap, "java/util/Map", "clear", "()V", []);
		}, ["clear", "clear()V"]);
		addOverloads(setFromMapMethods, function () {
			return toInt(rt.invokeInterface(this._backingMap, "java/util/Map", "size", "()I", []));
		}, ["size", "size()I"]);
		addOverloads(setFromMapMethods, function () {
			return toBool(rt.invokeInterface(this._backingMap, "java/util/Map", "isEmpty", "()Z", []));
		}, ["isEmpty", "isEmpty()Z"]);
		addOverloads(setFromMapMethods, function () {
			return rt.invokeInterface(sfmKeySet(this), "java/util/Set", "iterator", "()Ljava/util/Iterator;", []);
		}, ["iterator", "iterator()Ljava/util/Iterator;"]);
		addOverloads(setFromMapMethods, function (c) {
			var items = extractIterableItems(c), changed = false;
			for (var i = 0; i < items.length; i++) {
				if (setFromMapMethods["add(Ljava/lang/Object;)Z"].call(this, items[i])) { changed = true; }
			}
			return changed;
		}, ["addAll", "addAll(Ljava/util/Collection;)Z"]);
		addOverloads(setFromMapMethods, function (c) {
			var items = extractIterableItems(c);
			for (var i = 0; i < items.length; i++) {
				if (!setFromMapMethods["contains(Ljava/lang/Object;)Z"].call(this, items[i])) { return false; }
			}
			return true;
		}, ["containsAll", "containsAll(Ljava/util/Collection;)Z"]);
		addOverloads(setFromMapMethods, function (c) {
			var items = extractIterableItems(c), changed = false;
			for (var i = 0; i < items.length; i++) {
				if (setFromMapMethods["remove(Ljava/lang/Object;)Z"].call(this, items[i])) { changed = true; }
			}
			return changed;
		}, ["removeAll", "removeAll(Ljava/util/Collection;)Z"]);
		addOverloads(setFromMapMethods, function (c) {
			var items = extractIterableItems(this), keep = extractIterableItems(c), changed = false;
			for (var i = 0; i < items.length; i++) {
				var found = false;
				for (var j = 0; j < keep.length; j++) {
					if (javaEquals(rt, items[i], keep[j])) { found = true; break; }
				}
				if (!found && setFromMapMethods["remove(Ljava/lang/Object;)Z"].call(this, items[i])) { changed = true; }
			}
			return changed;
		}, ["retainAll", "retainAll(Ljava/util/Collection;)Z"]);
		addOverloads(setFromMapMethods, function (pred) {
			var items = extractIterableItems(this), changed = false;
			for (var i = 0; i < items.length; i++) {
				if (toBool(invokeJavaCallback(rt, pred, "test", "(Ljava/lang/Object;)Z", [items[i]]))) {
					if (setFromMapMethods["remove(Ljava/lang/Object;)Z"].call(this, items[i])) { changed = true; }
				}
			}
			return changed;
		}, ["removeIf", "removeIf(Ljava/util/function/Predicate;)Z"]);
		addOverloads(setFromMapMethods, function (cons) {
			var items = extractIterableItems(this);
			for (var i = 0; i < items.length; i++) {
				invokeJavaCallback(rt, cons, "accept", "(Ljava/lang/Object;)V", [items[i]]);
			}
		}, ["forEach", "forEach(Ljava/util/function/Consumer;)V"]);
		addOverloads(setFromMapMethods, function () {
			return ctx.makeObj("java/util/stream/Stream", { _arr: extractIterableItems(this) });
		}, ["stream", "stream()Ljava/util/stream/Stream;", "parallelStream", "parallelStream()Ljava/util/stream/Stream;"]);
		setFromMapMethods["toArray"] = function (a) {
			var ks = sfmKeySet(this);
			return arguments.length >= 1
				? rt.invokeInterface(ks, "java/util/Set", "toArray", "([Ljava/lang/Object;)[Ljava/lang/Object;", [a])
				: rt.invokeInterface(ks, "java/util/Set", "toArray", "()[Ljava/lang/Object;", []);
		};
		setFromMapMethods["toArray()[Ljava/lang/Object;"] = function () { return setFromMapMethods["toArray"].call(this); };
		setFromMapMethods["toArray([Ljava/lang/Object;)[Ljava/lang/Object;"] = function (a) { return setFromMapMethods["toArray"].call(this, a); };
		addOverloads(setFromMapMethods, function (o) {
			if (o === this) { return true; }
			return toBool(rt.invokeInterface(sfmKeySet(this), "java/util/Set", "equals", "(Ljava/lang/Object;)Z", [o]));
		}, ["equals", "equals(Ljava/lang/Object;)Z"]);
		addOverloads(setFromMapMethods, function () {
			return toInt(rt.invokeInterface(sfmKeySet(this), "java/util/Set", "hashCode", "()I", []));
		}, ["hashCode", "hashCode()I"]);
		addOverloads(setFromMapMethods, function () {
			return javaToString(rt, sfmKeySet(this));
		}, ["toString", "toString()Ljava/lang/String;"]);
		ctx.regClass("java/util/Collections$SetFromMap", { superName: "java/util/AbstractSet", interfaces: ["java/util/Set", "java/io/Serializable"], methods: setFromMapMethods });

		addOverloads(colStatics, function (m) {
			var backing = m || ctx.makeObj("java/util/HashMap", { _entries: [] });
			return ctx.makeObj("java/util/Collections$SetFromMap", { _backingMap: backing });
		}, ["newSetFromMap", "newSetFromMap(Ljava/util/Map;)Ljava/util/Set;"]);
		ctx.regClass("java/util/Collections", { staticMethods: colStatics });

		var optEmpty = null;
		function optVal(o) { return o._value !== undefined ? o._value : o._val; }
		var optMethods = {};
		addOverloads(optMethods, function () { var v = optVal(this); return v !== null && v !== undefined; }, ["isPresent", "isPresent()Z"]);
		addOverloads(optMethods, function () { var v = optVal(this); return v === null || v === undefined; }, ["isEmpty", "isEmpty()Z"]);
		addOverloads(optMethods, function () { return optVal(this); }, ["get", "get()Ljava/lang/Object;", "orElseThrow", "orElseThrow()Ljava/lang/Object;"]);
		addOverloads(optMethods, function (other) { var v = optVal(this); return v !== null && v !== undefined ? v : other; }, ["orElse", "orElse(Ljava/lang/Object;)Ljava/lang/Object;"]);
		addOverloads(optMethods, function (sup) { var v = optVal(this); return v !== null && v !== undefined ? v : invokeJavaCallback(rt, sup, "get", "()Ljava/lang/Object;", []); }, ["orElseGet", "orElseGet(Ljava/util/function/Supplier;)Ljava/lang/Object;"]);
		addOverloads(optMethods, function (fn) {
			var v = optVal(this);
			if (v === null || v === undefined) { return optEmpty; }
			var res = invokeJavaCallback(rt, fn, "apply", "(Ljava/lang/Object;)Ljava/lang/Object;", [v]);
			return res === null || res === undefined ? optEmpty : ctx.makeObj("java/util/Optional", { _value: res, _val: res });
		}, ["map", "map(Ljava/util/function/Function;)Ljava/util/Optional;"]);
		addOverloads(optMethods, function (fn) {
			var v = optVal(this);
			if (v === null || v === undefined) { return optEmpty; }
			return invokeJavaCallback(rt, fn, "apply", "(Ljava/lang/Object;)Ljava/lang/Object;", [v]) || optEmpty;
		}, ["flatMap", "flatMap(Ljava/util/function/Function;)Ljava/util/Optional;"]);
		addOverloads(optMethods, function (pred) {
			var v = optVal(this);
			if (v === null || v === undefined) { return optEmpty; }
			return toBool(invokeJavaCallback(rt, pred, "test", "(Ljava/lang/Object;)Z", [v])) ? this : optEmpty;
		}, ["filter", "filter(Ljava/util/function/Predicate;)Ljava/util/Optional;"]);
		addOverloads(optMethods, function (cons) {
			var v = optVal(this);
			if (v !== null && v !== undefined) { invokeJavaCallback(rt, cons, "accept", "(Ljava/lang/Object;)V", [v]); }
		}, ["ifPresent", "ifPresent(Ljava/util/function/Consumer;)V"]);
		addOverloads(optMethods, function (cons, emptyAct) {
			var v = optVal(this);
			if (v !== null && v !== undefined) { invokeJavaCallback(rt, cons, "accept", "(Ljava/lang/Object;)V", [v]); }
			else { invokeJavaCallback(rt, emptyAct, "run", "()V", []); }
		}, ["ifPresentOrElse", "ifPresentOrElse(Ljava/util/function/Consumer;Ljava/lang/Runnable;)V"]);
		addOverloads(optMethods, function () { var v = optVal(this); return v !== null && v !== undefined ? ("Optional[" + javaToString(rt, v) + "]") : "Optional.empty"; }, ["toString", "toString()Ljava/lang/String;"]);
		addOverloads(optMethods, function (o) { return !!(o && getClassNameOf(o) === "java/util/Optional" && javaEquals(rt, optVal(this), optVal(o))); }, ["equals", "equals(Ljava/lang/Object;)Z"]);
		addOverloads(optMethods, function () { return javaHashCode(rt, optVal(this)); }, ["hashCode", "hashCode()I"]);
		var optStatics = {};
		addOverloads(optStatics, function () { return optEmpty; }, ["empty", "empty()Ljava/util/Optional;"]);
		addOverloads(optStatics, function (v) { return ctx.makeObj("java/util/Optional", { _value: v, _val: v }); }, ["of", "of(Ljava/lang/Object;)Ljava/util/Optional;"]);
		addOverloads(optStatics, function (v) { return v === null || v === undefined ? optEmpty : ctx.makeObj("java/util/Optional", { _value: v, _val: v }); }, ["ofNullable", "ofNullable(Ljava/lang/Object;)Ljava/util/Optional;"]);
		ctx.regClass("java/util/Optional", { methods: optMethods, staticMethods: optStatics });
		optEmpty = ctx.makeObj("java/util/Optional", { _value: null, _val: null });

		var optIntEmpty = null;
		var optIntMethods = {
			isPresent: function () { return !!this._present; }, "isPresent()Z": function () { return !!this._present; },
			isEmpty: function () { return !this._present; }, "isEmpty()Z": function () { return !this._present; },
			getAsInt: function () { return this._val | 0; }, "getAsInt()I": function () { return this._val | 0; },
			orElse: function (d) { return this._present ? (this._val | 0) : (d | 0); },
			"orElse(I)I": function (d) { return this._present ? (this._val | 0) : (d | 0); }
		};
		var optIntStatics = {
			empty: function () { return optIntEmpty; }, "empty()Ljava/util/OptionalInt;": function () { return optIntEmpty; },
			of: function (v) { return ctx.makeObj("java/util/OptionalInt", { _present: true, _val: toInt(v) }); },
			"of(I)Ljava/util/OptionalInt;": function (v) { return ctx.makeObj("java/util/OptionalInt", { _present: true, _val: toInt(v) }); }
		};
		ctx.regClass("java/util/OptionalInt", { methods: optIntMethods, staticMethods: optIntStatics });
		optIntEmpty = ctx.makeObj("java/util/OptionalInt", { _present: false, _val: 0 });
		ctx._optIntOne = ctx.makeObj("java/util/OptionalInt", { _present: true, _val: 1 });

		var randMethods = {};
		randMethods["<init>()V"] = function () { this._seed = (Date.now() ^ ((Math.random() * 0x7fffffff) | 0)) >>> 0; };
		randMethods["<init>(J)V"] = function (s) { this._seed = toInt(s) >>> 0; };
		randMethods["<init>"] = function (s) { this._seed = arguments.length ? (toInt(s) >>> 0) : ((Date.now() ^ ((Math.random() * 0x7fffffff) | 0)) >>> 0); };
		function nextU32(self) {
			var t = ((self._seed === undefined ? (self._seed = 0x12345678) : self._seed) + 0x6D2B79F5) >>> 0;
			self._seed = t;
			t = Math.imul(t ^ (t >>> 15), t | 1);
			t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
			return (t ^ (t >>> 14)) >>> 0;
		}
		randMethods["setSeed(J)V"] = function (s) { this._seed = toInt(s) >>> 0; };
		randMethods["setSeed"] = randMethods["setSeed(J)V"];
		randMethods["nextInt()I"] = function () { return nextU32(this) | 0; };
		randMethods["nextInt(I)I"] = function (bound) { var b = Math.max(1, toInt(bound)); return (nextU32(this) % b) | 0; };
		randMethods["nextInt(II)I"] = function (lo, hi) { var a = toInt(lo), b = Math.max(a + 1, toInt(hi)); return (a + (nextU32(this) % (b - a))) | 0; };
		randMethods["nextInt"] = function (a, b) {
			if (arguments.length >= 2) { return randMethods["nextInt(II)I"].call(this, a, b); }
			if (arguments.length === 1) { return randMethods["nextInt(I)I"].call(this, a); }
			return randMethods["nextInt()I"].call(this);
		};
		addOverloads(randMethods, function () { return makeLong(ctx, nextU32(this) * 4294967296 + nextU32(this)); }, ["nextLong", "nextLong()J"]);
		addOverloads(randMethods, function () { return Math.fround(nextU32(this) / 4294967296); }, ["nextFloat", "nextFloat()F"]);
		addOverloads(randMethods, function () { return nextU32(this) / 4294967296; }, ["nextDouble", "nextDouble()D"]);
		addOverloads(randMethods, function () { return (nextU32(this) & 1) === 1; }, ["nextBoolean", "nextBoolean()Z"]);
		addOverloads(randMethods, function () {
			var u = Math.max(1e-12, nextU32(this) / 4294967296), v = nextU32(this) / 4294967296;
			return Math.sqrt(-2.0 * Math.log(u)) * Math.cos(2.0 * Math.PI * v);
		}, ["nextGaussian", "nextGaussian()D"]);
		addOverloads(randMethods, function (arr) {
			var a = unwrapArray(arr);
			if (!a) { return; }
			for (var i = 0; i < a.length; i++) { a[i] = ((nextU32(this) & 0xff) << 24) >> 24; }
		}, ["nextBytes", "nextBytes([B)V"]);
		ctx.regClass("java/util/Random", { interfaces: ["java/io/Serializable"], methods: randMethods });

		function hexPad(n, digits) { var s = (n >>> 0).toString(16); while (s.length < digits) { s = "0" + s; } return s; }
		function makeUuidFromParts(msbHi, msbLo, lsbHi, lsbLo) {
			var str = hexPad(msbHi, 8) + "-" + hexPad(msbLo >>> 16, 4) + "-" + hexPad(msbLo & 0xffff, 4) + "-" +
				hexPad(lsbHi >>> 16, 4) + "-" + hexPad(lsbHi & 0xffff, 4) + hexPad(lsbLo, 8);
			var msbBig = typeof BigInt === "function" ? BigInt.asIntN(64, (BigInt(msbHi >>> 0) << BigInt(32)) | BigInt(msbLo >>> 0)) : ((msbHi | 0) * 4294967296 + (msbLo >>> 0));
			var lsbBig = typeof BigInt === "function" ? BigInt.asIntN(64, (BigInt(lsbHi >>> 0) << BigInt(32)) | BigInt(lsbLo >>> 0)) : ((lsbHi | 0) * 4294967296 + (lsbLo >>> 0));
			return ctx.makeObj("java/util/UUID", {
				_msbHi: msbHi >>> 0, _msbLo: msbLo >>> 0, _lsbHi: lsbHi >>> 0, _lsbLo: lsbLo >>> 0,
				_msb: msbBig, _lsb: lsbBig, _str: str
			});
		}
		function parseUuidStr(raw) {
			var clean = toJsStr(raw).trim().replace(/-/g, "").toLowerCase();
			while (clean.length < 32) { clean = "0" + clean; }
			return makeUuidFromParts(
				parseInt(clean.slice(0, 8), 16) >>> 0,
				parseInt(clean.slice(8, 16), 16) >>> 0,
				parseInt(clean.slice(16, 24), 16) >>> 0,
				parseInt(clean.slice(24, 32), 16) >>> 0
			);
		}
		var uuidMethods = {};
		addOverloads(uuidMethods, function (msb, lsb) {
			if (typeof msb === "bigint") {
				this._msb = msb;
				this._msbHi = Number((msb >> BigInt(32)) & BigInt(0xffffffff)) >>> 0;
				this._msbLo = Number(msb & BigInt(0xffffffff)) >>> 0;
			} else {
				this._msbHi = Math.floor(toNum(msb) / 4294967296) >>> 0;
				this._msbLo = toNum(msb) >>> 0;
				this._msb = makeLong(ctx, msb);
			}
			if (typeof lsb === "bigint") {
				this._lsb = lsb;
				this._lsbHi = Number((lsb >> BigInt(32)) & BigInt(0xffffffff)) >>> 0;
				this._lsbLo = Number(lsb & BigInt(0xffffffff)) >>> 0;
			} else {
				this._lsbHi = Math.floor(toNum(lsb) / 4294967296) >>> 0;
				this._lsbLo = toNum(lsb) >>> 0;
				this._lsb = makeLong(ctx, lsb);
			}
			this._str = hexPad(this._msbHi, 8) + "-" + hexPad(this._msbLo >>> 16, 4) + "-" + hexPad(this._msbLo & 0xffff, 4) + "-" +
				hexPad(this._lsbHi >>> 16, 4) + "-" + hexPad(this._lsbHi & 0xffff, 4) + hexPad(this._lsbLo, 8);
		}, ["<init>", "<init>(JJ)V"]);
		addOverloads(uuidMethods, function () { return this._str || "00000000-0000-0000-0000-000000000000"; }, ["toString", "toString()Ljava/lang/String;"]);
		addOverloads(uuidMethods, function () {
			if (ctx.longMode.useBigInt && typeof BigInt === "function") {
				if (typeof this._msb === "bigint") { return this._msb; }
				return BigInt.asIntN(64, (BigInt(this._msbHi >>> 0) << BigInt(32)) | BigInt(this._msbLo >>> 0));
			}
			return makeLong(ctx, (this._msbHi | 0) * 4294967296 + (this._msbLo >>> 0));
		}, ["getMostSignificantBits", "getMostSignificantBits()J"]);
		addOverloads(uuidMethods, function () {
			if (ctx.longMode.useBigInt && typeof BigInt === "function") {
				if (typeof this._lsb === "bigint") { return this._lsb; }
				return BigInt.asIntN(64, (BigInt(this._lsbHi >>> 0) << BigInt(32)) | BigInt(this._lsbLo >>> 0));
			}
			return makeLong(ctx, (this._lsbHi | 0) * 4294967296 + (this._lsbLo >>> 0));
		}, ["getLeastSignificantBits", "getLeastSignificantBits()J"]);
		addOverloads(uuidMethods, function (o) { return !!(o && getClassNameOf(o) === "java/util/UUID" && o._str === this._str); }, ["equals", "equals(Ljava/lang/Object;)Z"]);
		addOverloads(uuidMethods, function () { return (this._msbHi ^ this._msbLo ^ this._lsbHi ^ this._lsbLo) | 0; }, ["hashCode", "hashCode()I"]);
		addOverloads(uuidMethods, function (o) { var a = this._str || "", b = o ? (o._str || "") : ""; return a < b ? -1 : (a > b ? 1 : 0); }, ["compareTo", "compareTo(Ljava/util/UUID;)I", "compareTo(Ljava/lang/Object;)I"]);
		var uuidStatics = {};
		addOverloads(uuidStatics, function () {
			var r = function () { return (Math.random() * 0x100000000) >>> 0; };
			var a = r(), b = (r() & 0xffff0fff) | 0x00004000, c = (r() & 0x3fffffff) | 0x80000000, d = r();
			return makeUuidFromParts(a, b, c, d);
		}, ["randomUUID", "randomUUID()Ljava/util/UUID;"]);
		addOverloads(uuidStatics, parseUuidStr, ["fromString", "fromString(Ljava/lang/String;)Ljava/util/UUID;"]);
		addOverloads(uuidStatics, function (bytes) {
			var a = unwrapArray(bytes) || [], h1 = 0x811c9dc5, h2 = 0x9e3779b9, h3 = 0x85ebca6b, h4 = 0xc2b2ae35;
			for (var i = 0; i < a.length; i++) {
				var v = a[i] & 0xff;
				h1 = Math.imul(h1 ^ v, 0x01000193) >>> 0;
				h2 = Math.imul(h2 ^ v, 0x85ebca6b) >>> 0;
				h3 = Math.imul(h3 ^ v, 0xc2b2ae35) >>> 0;
				h4 = Math.imul(h4 ^ v, 0x27d4eb2f) >>> 0;
			}
			return makeUuidFromParts(h1, (h2 & 0xffff0fff) | 0x3000, (h3 & 0x3fffffff) | 0x80000000, h4);
		}, ["nameUUIDFromBytes", "nameUUIDFromBytes([B)Ljava/util/UUID;"]);
		ctx.regClass("java/util/UUID", { interfaces: ["java/io/Serializable", "java/lang/Comparable"], methods: uuidMethods, staticMethods: uuidStatics });

		var locMethods = {
			"<init>": function (lang, country) { this._lang = toJsStr(lang || ""); this._country = toJsStr(country || ""); },
			getLanguage: function () { return this._lang || ""; }, "getLanguage()Ljava/lang/String;": function () { return this._lang || ""; },
			getCountry: function () { return this._country || ""; }, "getCountry()Ljava/lang/String;": function () { return this._country || ""; },
			toString: function () { return this._country ? (this._lang + "_" + this._country) : (this._lang || ""); },
			"toString()Ljava/lang/String;": function () { return this._country ? (this._lang + "_" + this._country) : (this._lang || ""); }
		};
		var locRoot = null, locUs = null, locEn = null;
		var locFields = {};
		ctx.regClass("java/util/Locale", {
			statics: locFields,
			methods: locMethods,
			staticMethods: {
				getDefault: function () { return locUs; }, "getDefault()Ljava/util/Locale;": function () { return locUs; },
				forLanguageTag: function (tag) { var p = toJsStr(tag).split(/[-_]/); return ctx.makeObj("java/util/Locale", { _lang: p[0] || "", _country: p[1] || "" }); },
				"forLanguageTag(Ljava/lang/String;)Ljava/util/Locale;": function (t) { var p = toJsStr(t).split(/[-_]/); return ctx.makeObj("java/util/Locale", { _lang: p[0] || "", _country: p[1] || "" }); },
				of: function (l, c) { return ctx.makeObj("java/util/Locale", { _lang: toJsStr(l || ""), _country: toJsStr(c || "") }); }
			}
		});
		locRoot = ctx.makeObj("java/util/Locale", { _lang: "", _country: "" });
		locUs = ctx.makeObj("java/util/Locale", { _lang: "en", _country: "US" });
		locEn = ctx.makeObj("java/util/Locale", { _lang: "en", _country: "" });
		ctx.setStaticField("java/util/Locale", "ROOT", locRoot);
		ctx.setStaticField("java/util/Locale", "US", locUs);
		ctx.setStaticField("java/util/Locale", "ENGLISH", locEn);
		ctx.setStaticField("java/util/Locale", "UK", ctx.makeObj("java/util/Locale", { _lang: "en", _country: "GB" }));

		var propsMethods = {};
		propsMethods["<init>()V"] = function () { this._entries = []; this._defaults = null; };
		propsMethods["<init>(Ljava/util/Properties;)V"] = function (d) { this._entries = []; this._defaults = d || null; };
		propsMethods["<init>"] = function (d) { this._entries = []; this._defaults = d || null; };
		addOverloads(propsMethods, function (src) {
			var text = "";
			if (src && typeof src._text === "string") { text = src._text; }
			else if (src && src._bytes) { text = VFS.decodeUtf8(src._bytes); }
			else if (src && typeof src.readLine === "function") {
				var lines = [], ln;
				while ((ln = src.readLine()) !== null) { lines.push(ln); }
				text = lines.join("\n");
			}
			var arr = text.split(/\r?\n/);
			for (var i = 0; i < arr.length; i++) {
				var line = arr[i].trim();
				if (!line || line.charAt(0) === "#" || line.charAt(0) === "!") { continue; }
				var eq = line.search(/[=:]/);
				if (eq >= 0) {
					mapMethods.put.call(this, line.slice(0, eq).trim(), line.slice(eq + 1).trim());
				}
			}
		}, ["load", "load(Ljava/io/Reader;)V", "load(Ljava/io/InputStream;)V"]);
		addOverloads(propsMethods, function (dst, comments) {
			var lines = [];
			if (comments) { lines.push("#" + toJsStr(comments)); }
			var es = mapEntries(this);
			for (var i = 0; i < es.length; i++) { lines.push(toJsStr(entryKey(es[i])) + "=" + toJsStr(entryVal(es[i]))); }
			var out = lines.join("\n") + "\n";
			if (dst && typeof dst.write === "function") {
				var dstCls = getClassNameOf(dst);
				if (dstCls === "java/io/FileOutputStream" || dstCls === "java/io/ByteArrayOutputStream") {
					var u8 = VFS.encodeUtf8(out);
					for (var j = 0; j < u8.length; j++) { dst.write(u8[j]); }
				} else {
					dst.write(out);
				}
				if (typeof dst.flush === "function") { dst.flush(); }
			}
		}, ["store", "store(Ljava/io/Writer;Ljava/lang/String;)V", "store(Ljava/io/OutputStream;Ljava/lang/String;)V"]);
		addOverloads(propsMethods, function (key, defVal) {
			var v = mapMethods.get.call(this, toJsStr(key));
			if (v !== null && v !== undefined) { return toJsStr(v); }
			if (this._defaults) {
				var dv = propsMethods.getProperty.call(this._defaults, key);
				if (dv !== null && dv !== undefined) { return dv; }
			}
			return arguments.length >= 2 && defVal !== undefined ? toJsStrOrNull(defVal) : null;
		}, ["getProperty", "getProperty(Ljava/lang/String;)Ljava/lang/String;", "getProperty(Ljava/lang/String;Ljava/lang/String;)Ljava/lang/String;"]);
		addOverloads(propsMethods, function (k, v) { return mapMethods.put.call(this, toJsStr(k), toJsStr(v)); },
			["setProperty", "setProperty(Ljava/lang/String;Ljava/lang/String;)Ljava/lang/Object;"]);
		addOverloads(propsMethods, function () { return mapMethods.keySet.call(this); }, ["stringPropertyNames", "stringPropertyNames()Ljava/util/Set;"]);
		ctx.regClass("java/util/Properties", { superName: "java/util/HashMap", methods: propsMethods });

		ctx.regClass("java/util/concurrent/atomic/AtomicBoolean", {
			methods: {
				"<init>": function (v) { this._val = toBool(v); }, "<init>()V": function () { this._val = false; }, "<init>(Z)V": function (v) { this._val = toBool(v); },
				get: function () { return !!this._val; }, "get()Z": function () { return !!this._val; },
				set: function (v) { this._val = toBool(v); }, "set(Z)V": function (v) { this._val = toBool(v); },
				lazySet: function (v) { this._val = toBool(v); }, "lazySet(Z)V": function (v) { this._val = toBool(v); },
				getAndSet: function (v) { var o = !!this._val; this._val = toBool(v); return o; }, "getAndSet(Z)Z": function (v) { var o = !!this._val; this._val = toBool(v); return o; },
				compareAndSet: function (exp, upd) { if (!!this._val === toBool(exp)) { this._val = toBool(upd); return true; } return false; },
				"compareAndSet(ZZ)Z": function (e, u) { return this.compareAndSet(e, u); },
				toString: function () { return this._val ? "true" : "false"; }, "toString()Ljava/lang/String;": function () { return this._val ? "true" : "false"; }
			}
		});
		ctx.regClass("java/util/concurrent/atomic/AtomicInteger", {
			superName: "java/lang/Number",
			methods: {
				"<init>": function (v) { this._val = toInt(v); this._numValue = this._val; }, "<init>()V": function () { this._val = 0; this._numValue = 0; }, "<init>(I)V": function (v) { this._val = toInt(v); this._numValue = this._val; },
				get: function () { return this._val | 0; }, "get()I": function () { return this._val | 0; },
				set: function (v) { this._val = toInt(v); this._numValue = this._val; }, "set(I)V": function (v) { this.set(v); },
				getAndSet: function (v) { var o = this._val | 0; this.set(v); return o; }, "getAndSet(I)I": function (v) { return this.getAndSet(v); },
				compareAndSet: function (e, u) { if ((this._val | 0) === toInt(e)) { this.set(u); return true; } return false; }, "compareAndSet(II)Z": function (e, u) { return this.compareAndSet(e, u); },
				incrementAndGet: function () { this.set((this._val | 0) + 1); return this._val; }, "incrementAndGet()I": function () { return this.incrementAndGet(); },
				getAndIncrement: function () { var o = this._val | 0; this.set(o + 1); return o; }, "getAndIncrement()I": function () { return this.getAndIncrement(); },
				decrementAndGet: function () { this.set((this._val | 0) - 1); return this._val; }, "decrementAndGet()I": function () { return this.decrementAndGet(); },
				getAndDecrement: function () { var o = this._val | 0; this.set(o - 1); return o; }, "getAndDecrement()I": function () { return this.getAndDecrement(); },
				addAndGet: function (d) { this.set((this._val | 0) + toInt(d)); return this._val; }, "addAndGet(I)I": function (d) { return this.addAndGet(d); },
				getAndAdd: function (d) { var o = this._val | 0; this.set(o + toInt(d)); return o; }, "getAndAdd(I)I": function (d) { return this.getAndAdd(d); },
				toString: function () { return String(this._val | 0); }, "toString()Ljava/lang/String;": function () { return String(this._val | 0); }
			}
		});
		ctx.regClass("java/util/concurrent/atomic/AtomicLong", {
			superName: "java/lang/Number",
			methods: {
				"<init>": function (v) { this._val = makeLong(ctx, v || 0); this._numValue = this._val; }, "<init>()V": function () { this._val = makeLong(ctx, 0); this._numValue = this._val; }, "<init>(J)V": function (v) { observeLongArg(ctx, v); this._val = makeLong(ctx, v); this._numValue = this._val; },
				get: function () { return this._val !== undefined ? this._val : makeLong(ctx, 0); }, "get()J": function () { return this.get(); },
				set: function (v) { observeLongArg(ctx, v); this._val = makeLong(ctx, v); this._numValue = this._val; }, "set(J)V": function (v) { this.set(v); },
				getAndSet: function (v) { var o = this.get(); this.set(v); return o; }, "getAndSet(J)J": function (v) { return this.getAndSet(v); },
				compareAndSet: function (e, u) { if (toNum(this.get()) === toNum(e)) { this.set(u); return true; } return false; }, "compareAndSet(JJ)Z": function (e, u) { return this.compareAndSet(e, u); },
				incrementAndGet: function () { var n = makeLong(ctx, toNum(this.get()) + 1); this.set(n); return n; }, "incrementAndGet()J": function () { return this.incrementAndGet(); },
				getAndIncrement: function () { var o = this.get(); this.set(makeLong(ctx, toNum(o) + 1)); return o; }, "getAndIncrement()J": function () { return this.getAndIncrement(); },
				decrementAndGet: function () { var n = makeLong(ctx, toNum(this.get()) - 1); this.set(n); return n; }, "decrementAndGet()J": function () { return this.decrementAndGet(); },
				getAndDecrement: function () { var o = this.get(); this.set(makeLong(ctx, toNum(o) - 1)); return o; }, "getAndDecrement()J": function () { return this.getAndDecrement(); },
				addAndGet: function (d) { var n = makeLong(ctx, toNum(this.get()) + toNum(d)); this.set(n); return n; }, "addAndGet(J)J": function (d) { return this.addAndGet(d); },
				getAndAdd: function (d) { var o = this.get(); this.set(makeLong(ctx, toNum(o) + toNum(d))); return o; }, "getAndAdd(J)J": function (d) { return this.getAndAdd(d); },
				toString: function () { return String(this.get()); }, "toString()Ljava/lang/String;": function () { return String(this.get()); }
			}
		});
		ctx.regClass("java/util/concurrent/atomic/AtomicReference", {
			methods: {
				"<init>": function (v) { this._val = v === undefined ? null : v; }, "<init>()V": function () { this._val = null; }, "<init>(Ljava/lang/Object;)V": function (v) { this._val = v; },
				get: function () { return this._val === undefined ? null : this._val; }, "get()Ljava/lang/Object;": function () { return this.get(); },
				set: function (v) { this._val = v; }, "set(Ljava/lang/Object;)V": function (v) { this._val = v; },
				getAndSet: function (v) { var o = this.get(); this._val = v; return o; }, "getAndSet(Ljava/lang/Object;)Ljava/lang/Object;": function (v) { return this.getAndSet(v); },
				compareAndSet: function (e, u) { if (this._val === e) { this._val = u; return true; } return false; }, "compareAndSet(Ljava/lang/Object;Ljava/lang/Object;)Z": function (e, u) { return this.compareAndSet(e, u); },
				toString: function () { return javaToString(rt, this.get()); }, "toString()Ljava/lang/String;": function () { return this.toString(); }
			}
		});

		var streamMethods = {};
		function sArr(self) { return Array.isArray(self._arr) ? self._arr : []; }
		addOverloads(streamMethods, function (pred) {
			var a = sArr(this), n = a.length, out = [];
			if (n > 0) {
				var fn = compileFastCallbackInvoker(rt, pred, "test", "(Ljava/lang/Object;)Z", 1);
				for (var i = 0; i < n; i++) {
					if (toBool(fn(a[i]))) { out.push(a[i]); }
				}
			}
			return ctx.makeObj("java/util/stream/Stream", { _arr: out });
		}, ["filter", "filter(Ljava/util/function/Predicate;)Ljava/util/stream/Stream;"]);
		addOverloads(streamMethods, function (fn) {
			var a = sArr(this), n = a.length, out = new Array(n);
			if (n > 0) {
				var call = compileFastCallbackInvoker(rt, fn, "apply", "(Ljava/lang/Object;)Ljava/lang/Object;", 1);
				for (var i = 0; i < n; i++) { out[i] = call(a[i]); }
			}
			return ctx.makeObj("java/util/stream/Stream", { _arr: out });
		}, ["map", "map(Ljava/util/function/Function;)Ljava/util/stream/Stream;"]);
		addOverloads(streamMethods, function (fn) {
			var a = sArr(this), n = a.length, out = [];
			if (n > 0) {
				var call = compileFastCallbackInvoker(rt, fn, "apply", "(Ljava/lang/Object;)Ljava/lang/Object;", 1);
				for (var i = 0; i < n; i++) {
					var sub = call(a[i]);
					if (sub && Array.isArray(sub._arr)) { for (var j = 0; j < sub._arr.length; j++) { out.push(sub._arr[j]); } }
				}
			}
			return ctx.makeObj("java/util/stream/Stream", { _arr: out });
		}, ["flatMap", "flatMap(Ljava/util/function/Function;)Ljava/util/stream/Stream;"]);
		addOverloads(streamMethods, function () {
			var a = sArr(this), n = a.length;
			if (n <= 1) { return ctx.makeObj("java/util/stream/Stream", { _arr: a.slice() }); }
			var out = [];
			if (n <= 8) {
				for (var i = 0; i < n; i++) {
					var dup = false;
					for (var j = 0; j < out.length; j++) { if (javaEquals(rt, out[j], a[i])) { dup = true; break; } }
					if (!dup) { out.push(a[i]); }
				}
			} else {
				var seenPrim = new Set();
				var seenObj = new Map();
				for (var k = 0; k < n; k++) {
					var el = a[k];
					if (el === null || el === undefined || typeof el !== "object") {
						if (!seenPrim.has(el)) { seenPrim.add(el); out.push(el); }
					} else {
						var h = javaHashCode(rt, el);
						var b = seenObj.get(h);
						if (!b) { seenObj.set(h, [el]); out.push(el); }
						else {
							var found = false;
							for (var bi = 0; bi < b.length; bi++) {
								if (javaEquals(rt, b[bi], el)) { found = true; break; }
							}
							if (!found) { b.push(el); out.push(el); }
						}
					}
				}
			}
			return ctx.makeObj("java/util/stream/Stream", { _arr: out });
		}, ["distinct", "distinct()Ljava/util/stream/Stream;"]);
		addOverloads(streamMethods, function (cmp) {
			var out = sArr(this).slice();
			if (out.length > 1) {
				if (cmp) {
					var fn = compileFastCallbackInvoker(rt, cmp, "compare", "(Ljava/lang/Object;Ljava/lang/Object;)I", 2);
					out.sort(function (x, y) { return toInt(fn(x, y)); });
				} else {
					out.sort(function (x, y) { return javaCompare(rt, x, y); });
				}
			}
			return ctx.makeObj("java/util/stream/Stream", { _arr: out });
		}, ["sorted", "sorted()Ljava/util/stream/Stream;", "sorted(Ljava/util/Comparator;)Ljava/util/stream/Stream;"]);
		addOverloads(streamMethods, function (n) { return ctx.makeObj("java/util/stream/Stream", { _arr: sArr(this).slice(0, Math.max(0, toNum(n))) }); }, ["limit", "limit(J)Ljava/util/stream/Stream;"]);
		addOverloads(streamMethods, function (n) { return ctx.makeObj("java/util/stream/Stream", { _arr: sArr(this).slice(Math.max(0, toNum(n))) }); }, ["skip", "skip(J)Ljava/util/stream/Stream;"]);
		addOverloads(streamMethods, function (cons) {
			var a = sArr(this), n = a.length;
			if (n > 0) {
				var fn = compileFastCallbackInvoker(rt, cons, "accept", "(Ljava/lang/Object;)V", 1);
				for (var i = 0; i < n; i++) { fn(a[i]); }
			}
			return this;
		}, ["peek", "peek(Ljava/util/function/Consumer;)Ljava/util/stream/Stream;"]);
		addOverloads(streamMethods, function (cons) {
			var a = sArr(this), n = a.length;
			if (n > 0) {
				var fn = compileFastCallbackInvoker(rt, cons, "accept", "(Ljava/lang/Object;)V", 1);
				for (var i = 0; i < n; i++) { fn(a[i]); }
			}
		}, ["forEach", "forEach(Ljava/util/function/Consumer;)V", "forEachOrdered", "forEachOrdered(Ljava/util/function/Consumer;)V"]);
		addOverloads(streamMethods, function () { return makeListObj(sArr(this).slice()); }, ["toList", "toList()Ljava/util/List;"]);
		addOverloads(streamMethods, function (generator) {
			var a = sArr(this);
			if (generator) {
				var outArr = invokeJavaCallback(rt, generator, "apply", "(I)Ljava/lang/Object;", [a.length]);
				var dst = unwrapArray(outArr);
				if (dst) {
					for (var i = 0; i < a.length; i++) { dst[i] = a[i]; }
					return outArr;
				}
			}
			return makeObjectArray(rt, "Ljava/lang/Object;", a.slice());
		}, ["toArray", "toArray()[Ljava/lang/Object;", "toArray(Ljava/util/function/IntFunction;)[Ljava/lang/Object;"]);
		addOverloads(streamMethods, function (collector) {
			var a = sArr(this);
			if (collector && typeof collector._collect === "function") { return collector._collect(a); }
			return makeListObj(a.slice());
		}, ["collect", "collect(Ljava/util/stream/Collector;)Ljava/lang/Object;"]);
		addOverloads(streamMethods, function (pred) {
			var a = sArr(this), n = a.length;
			if (n === 0) { return false; }
			var fn = compileFastCallbackInvoker(rt, pred, "test", "(Ljava/lang/Object;)Z", 1);
			for (var i = 0; i < n; i++) { if (toBool(fn(a[i]))) { return true; } }
			return false;
		}, ["anyMatch", "anyMatch(Ljava/util/function/Predicate;)Z"]);
		addOverloads(streamMethods, function (pred) {
			var a = sArr(this), n = a.length;
			if (n === 0) { return true; }
			var fn = compileFastCallbackInvoker(rt, pred, "test", "(Ljava/lang/Object;)Z", 1);
			for (var i = 0; i < n; i++) { if (!toBool(fn(a[i]))) { return false; } }
			return true;
		}, ["allMatch", "allMatch(Ljava/util/function/Predicate;)Z"]);
		addOverloads(streamMethods, function (pred) {
			var a = sArr(this), n = a.length;
			if (n === 0) { return true; }
			var fn = compileFastCallbackInvoker(rt, pred, "test", "(Ljava/lang/Object;)Z", 1);
			for (var i = 0; i < n; i++) { if (toBool(fn(a[i]))) { return false; } }
			return true;
		}, ["noneMatch", "noneMatch(Ljava/util/function/Predicate;)Z"]);
		addOverloads(streamMethods, function () { return makeLong(ctx, sArr(this).length); }, ["count", "count()J"]);
		addOverloads(streamMethods, function () {
			var a = sArr(this);
			return a.length ? ctx.makeObj("java/util/Optional", { _val: a[0] }) : optEmpty;
		}, ["findFirst", "findFirst()Ljava/util/Optional;", "findAny", "findAny()Ljava/util/Optional;"]);
		addOverloads(streamMethods, function () { return ctx.makeObj("java/util/Iterator", { _arr: sArr(this).slice(), _idx: 0 }); }, ["iterator", "iterator()Ljava/util/Iterator;"]);
		addOverloads(streamMethods, function () {}, ["close", "close()V"]);
		var streamStatics = {
			empty: function () { return ctx.makeObj("java/util/stream/Stream", { _arr: [] }); },
			"empty()Ljava/util/stream/Stream;": function () { return ctx.makeObj("java/util/stream/Stream", { _arr: [] }); },
			of: function (x) {
				var a = (Array.isArray(x) || (x && Array.isArray(x.data))) ? unwrapArray(x).slice() : [x];
				return ctx.makeObj("java/util/stream/Stream", { _arr: a });
			},
			"of(Ljava/lang/Object;)Ljava/util/stream/Stream;": function (x) { return ctx.makeObj("java/util/stream/Stream", { _arr: [x] }); },
			"of([Ljava/lang/Object;)Ljava/util/stream/Stream;": function (x) { return ctx.makeObj("java/util/stream/Stream", { _arr: (unwrapArray(x) || []).slice() }); },
			concat: function (s1, s2) { return ctx.makeObj("java/util/stream/Stream", { _arr: sArr(s1).concat(sArr(s2)) }); },
			"concat(Ljava/util/stream/Stream;Ljava/util/stream/Stream;)Ljava/util/stream/Stream;": function (s1, s2) { return ctx.makeObj("java/util/stream/Stream", { _arr: sArr(s1).concat(sArr(s2)) }); }
		};
		ctx.regClass("java/util/stream/Stream", { isInterface: true, interfaces: ["java/lang/AutoCloseable"], methods: streamMethods, staticMethods: streamStatics });
		ctx.regClass("java/util/stream/Collector", { isInterface: true });
		var collectorsStatics = {};
		addOverloads(collectorsStatics, function () {
			return ctx.makeObj("java/util/stream/Collector", { _collect: function (a) { return makeListObj(a.slice()); } });
		}, ["toList", "toList()Ljava/util/stream/Collector;", "toUnmodifiableList", "toUnmodifiableList()Ljava/util/stream/Collector;"]);
		addOverloads(collectorsStatics, function () {
			return ctx.makeObj("java/util/stream/Collector", {
				_collect: function (a) {
					var s = ctx.makeObj("java/util/LinkedHashSet", { _arr: [] });
					for (var i = 0; i < a.length; i++) { setMethods["add(Ljava/lang/Object;)Z"].call(s, a[i]); }
					return s;
				}
			});
		}, ["toSet", "toSet()Ljava/util/stream/Collector;", "toUnmodifiableSet", "toUnmodifiableSet()Ljava/util/stream/Collector;"]);
		addOverloads(collectorsStatics, function (delim, prefix, suffix) {
			var d = arguments.length >= 1 && delim !== undefined ? toJsStr(delim) : "";
			var pre = arguments.length >= 2 && prefix !== undefined ? toJsStr(prefix) : "";
			var suf = arguments.length >= 3 && suffix !== undefined ? toJsStr(suffix) : "";
			return ctx.makeObj("java/util/stream/Collector", {
				_collect: function (a) {
					var parts = [];
					for (var i = 0; i < a.length; i++) { parts.push(toJsStr(a[i])); }
					return pre + parts.join(d) + suf;
				}
			});
		}, ["joining", "joining()Ljava/util/stream/Collector;", "joining(Ljava/lang/CharSequence;)Ljava/util/stream/Collector;",
			"joining(Ljava/lang/CharSequence;Ljava/lang/CharSequence;Ljava/lang/CharSequence;)Ljava/util/stream/Collector;"]);
		addOverloads(collectorsStatics, function (kFn, vFn) {
			var kCall = compileFastCallbackInvoker(rt, kFn, "apply", "(Ljava/lang/Object;)Ljava/lang/Object;", 1);
			var vCall = compileFastCallbackInvoker(rt, vFn, "apply", "(Ljava/lang/Object;)Ljava/lang/Object;", 1);
			return ctx.makeObj("java/util/stream/Collector", {
				_collect: function (a) {
					var m = ctx.makeObj("java/util/LinkedHashMap", { _entries: [] });
					for (var i = 0; i < a.length; i++) {
						mapMethods.put.call(m, kCall(a[i]), vCall(a[i]));
					}
					return m;
				}
			});
		}, ["toMap", "toMap(Ljava/util/function/Function;Ljava/util/function/Function;)Ljava/util/stream/Collector;"]);
		ctx.regClass("java/util/stream/Collectors", { staticMethods: collectorsStatics });

		function makeIntStream(nums) {
			return ctx.makeObj("java/util/stream/IntStream", { _nums: nums });
		}
		var intStreamMethods = {};
		addOverloads(intStreamMethods, function () {
			var nums = this._nums || [], n = nums.length, out = new Array(n);
			for (var i = 0; i < n; i++) { out[i] = ctx._boxInt(nums[i] | 0); }
			return ctx.makeObj("java/util/stream/Stream", { _arr: out });
		}, ["boxed", "boxed()Ljava/util/stream/Stream;"]);
		addOverloads(intStreamMethods, function (fn) {
			var nums = this._nums || [], n = nums.length, out = new Array(n);
			if (n > 0) {
				var call = compileFastCallbackInvoker(rt, fn, "apply", "(I)Ljava/lang/Object;", 1);
				for (var i = 0; i < n; i++) { out[i] = call(nums[i] | 0); }
			}
			return ctx.makeObj("java/util/stream/Stream", { _arr: out });
		}, ["mapToObj", "mapToObj(Ljava/util/function/IntFunction;)Ljava/util/stream/Stream;"]);
		addOverloads(intStreamMethods, function (pred) {
			var nums = this._nums || [], n = nums.length, out = [];
			if (n > 0) {
				var call = compileFastCallbackInvoker(rt, pred, "test", "(I)Z", 1);
				for (var i = 0; i < n; i++) { var v = nums[i] | 0; if (toBool(call(v))) { out.push(v); } }
			}
			return makeIntStream(out);
		}, ["filter", "filter(Ljava/util/function/IntPredicate;)Ljava/util/stream/IntStream;"]);
		addOverloads(intStreamMethods, function (fn) {
			var nums = this._nums || [], n = nums.length, out = new Array(n);
			if (n > 0) {
				var call = compileFastCallbackInvoker(rt, fn, "applyAsInt", "(I)I", 1);
				for (var i = 0; i < n; i++) { out[i] = toInt(call(nums[i] | 0)); }
			}
			return makeIntStream(out);
		}, ["map", "map(Ljava/util/function/IntUnaryOperator;)Ljava/util/stream/IntStream;"]);
		addOverloads(intStreamMethods, function (cons) {
			var nums = this._nums || [], n = nums.length;
			if (n > 0) {
				var call = compileFastCallbackInvoker(rt, cons, "accept", "(I)V", 1);
				for (var i = 0; i < n; i++) { call(nums[i] | 0); }
			}
		}, ["forEach", "forEach(Ljava/util/function/IntConsumer;)V", "forEachOrdered", "forEachOrdered(Ljava/util/function/IntConsumer;)V"]);
		addOverloads(intStreamMethods, function () {
			var nums = this._nums || [], arr = new Int32Array(nums.length);
			for (var i = 0; i < nums.length; i++) { arr[i] = nums[i] | 0; }
			return makeTypedArray(rt, "[I", arr);
		}, ["toArray", "toArray()[I"]);
		addOverloads(intStreamMethods, function () { var nums = this._nums || [], s = 0; for (var i = 0; i < nums.length; i++) { s = (s + (nums[i] | 0)) | 0; } return s; }, ["sum", "sum()I"]);
		addOverloads(intStreamMethods, function () { return makeLong(ctx, (this._nums || []).length); }, ["count", "count()J"]);
		addOverloads(intStreamMethods, function () {}, ["close", "close()V"]);
		var intStreamStatics = {
			empty: function () { return makeIntStream([]); },
			"empty()Ljava/util/stream/IntStream;": function () { return makeIntStream([]); },
			range: function (s, e) {
				var a = toInt(s), b = toInt(e), out = [];
				for (var i = a; i < b; i++) { out.push(i); }
				return makeIntStream(out);
			},
			"range(II)Ljava/util/stream/IntStream;": function (s, e) { return intStreamStatics.range(s, e); },
			rangeClosed: function (s, e) {
				var a = toInt(s), b = toInt(e), out = [];
				for (var i = a; i <= b; i++) { out.push(i); }
				return makeIntStream(out);
			},
			"rangeClosed(II)Ljava/util/stream/IntStream;": function (s, e) { return intStreamStatics.rangeClosed(s, e); },
			of: function (x) {
				if (Array.isArray(x) || ArrayBuffer.isView(x) || (x && x.data)) {
					var u = unwrapArray(x) || [], out = new Array(u.length);
					for (var i = 0; i < u.length; i++) { out[i] = toInt(u[i]); }
					return makeIntStream(out);
				}
				return makeIntStream([toInt(x)]);
			},
			"of(I)Ljava/util/stream/IntStream;": function (x) { return makeIntStream([toInt(x)]); },
			"of([I)Ljava/util/stream/IntStream;": function (x) {
				var u = unwrapArray(x) || [], out = new Array(u.length);
				for (var i = 0; i < u.length; i++) { out[i] = toInt(u[i]); }
				return makeIntStream(out);
			}
		};
		ctx.regClass("java/util/stream/IntStream", { isInterface: true, interfaces: ["java/lang/AutoCloseable"], methods: intStreamMethods, staticMethods: intStreamStatics });
		ctx.regClass("org/apache/commons/lang3/stream/IntStreams", {
			staticMethods: {
				range: function (n) { return intStreamStatics.range(0, toInt(n)); },
				"range(I)Ljava/util/stream/IntStream;": function (n) { return intStreamStatics.range(0, toInt(n)); },
				rangeClosed: function (n) { return intStreamStatics.rangeClosed(0, toInt(n)); },
				"rangeClosed(I)Ljava/util/stream/IntStream;": function (n) { return intStreamStatics.rangeClosed(0, toInt(n)); }
			}
		});

		var _regexCache = new Map();
		function buildJsRegex(rawPat, flagsInt, globalMode) {
			var pat = String(rawPat || "");
			var f = toInt(flagsInt);
			var cacheKey = pat + "\0" + f + "\0" + (globalMode ? 1 : 0);
			var cached = _regexCache.get(cacheKey);
			if (cached) {
				cached.lastIndex = 0;
				return cached;
			}
			var p = pat;
			if (f & 16) { p = p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"); }
			var jsFlags = globalMode ? "g" : "";
			if (f & 2) { jsFlags += "i"; }
			if (f & 8) { jsFlags += "m"; }
			if (f & 32) { jsFlags += "s"; }
			if (f & 64) { jsFlags += "u"; }
			// Strip unsupported Java inline flag prefixes like (?i), (?m), (?s), (?u)
			p = p.replace(/^\(\?([imsu]+)\)/, function (_, fl) {
				for (var fi = 0; fi < fl.length; fi++) {
					if (jsFlags.indexOf(fl[fi]) < 0) { jsFlags += fl[fi]; }
				}
				return "";
			});
			var re;
			try { re = new RegExp(p, jsFlags); }
			catch (e) { re = new RegExp(p.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), globalMode ? "g" : ""); }
			if (_regexCache.size > 256) { _regexCache.clear(); }
			_regexCache.set(cacheKey, re);
			return re;
		}
		var matcherMethods = {};
		addOverloads(matcherMethods, function () {
			var s = String(this._input || "");
			var re = buildJsRegex(this._pattern, this._flags, false);
			var m = re.exec(s);
			if (m && m.index === 0 && m[0].length === s.length) {
				this._match = m; this._lastIdx = s.length; return true;
			}
			this._match = null; return false;
		}, ["matches", "matches()Z"]);
		addOverloads(matcherMethods, function (startIdx) {
			var s = String(this._input || "");
			var re = buildJsRegex(this._pattern, this._flags, true);
			re.lastIndex = arguments.length >= 1 ? Math.max(0, toInt(startIdx)) : (this._lastIdx | 0);
			var m = re.exec(s);
			if (m) {
				this._match = m;
				this._lastIdx = m.index + Math.max(1, m[0].length);
				return true;
			}
			this._match = null;
			return false;
		}, ["find", "find()Z", "find(I)Z"]);
		addOverloads(matcherMethods, function () {
			var s = String(this._input || "");
			var re = buildJsRegex(this._pattern, this._flags, false);
			var m = re.exec(s);
			if (m && m.index === 0) { this._match = m; this._lastIdx = m[0].length; return true; }
			this._match = null; return false;
		}, ["lookingAt", "lookingAt()Z"]);
		addOverloads(matcherMethods, function (g) {
			if (!this._match) { return null; }
			if (arguments.length === 0) { return this._match[0] !== undefined ? this._match[0] : null; }
			if (typeof g === "string") { return (this._match.groups && this._match.groups[g] !== undefined) ? this._match.groups[g] : null; }
			var idx = toInt(g);
			return (idx >= 0 && idx < this._match.length && this._match[idx] !== undefined) ? this._match[idx] : null;
		}, ["group", "group()Ljava/lang/String;", "group(I)Ljava/lang/String;", "group(Ljava/lang/String;)Ljava/lang/String;"]);
		addOverloads(matcherMethods, function () { return this._match ? Math.max(0, this._match.length - 1) : 0; }, ["groupCount", "groupCount()I"]);
		addOverloads(matcherMethods, function () { return this._match ? (this._match.index | 0) : -1; }, ["start", "start()I", "start(I)I"]);
		addOverloads(matcherMethods, function () { return this._match ? ((this._match.index + this._match[0].length) | 0) : -1; }, ["end", "end()I", "end(I)I"]);
		addOverloads(matcherMethods, function (rep) {
			var re = buildJsRegex(this._pattern, this._flags, true);
			return String(this._input || "").replace(re, toJsStr(rep));
		}, ["replaceAll", "replaceAll(Ljava/lang/String;)Ljava/lang/String;"]);
		addOverloads(matcherMethods, function (rep) {
			var re = buildJsRegex(this._pattern, this._flags, false);
			return String(this._input || "").replace(re, toJsStr(rep));
		}, ["replaceFirst", "replaceFirst(Ljava/lang/String;)Ljava/lang/String;"]);
		addOverloads(matcherMethods, function (inp) {
			if (arguments.length >= 1) { this._input = toJsStr(inp); }
			this._lastIdx = 0; this._match = null; return this;
		}, ["reset", "reset()Ljava/util/regex/Matcher;", "reset(Ljava/lang/CharSequence;)Ljava/util/regex/Matcher;"]);
		ctx.regClass("java/util/regex/Matcher", { methods: matcherMethods });

		var patternMethods = {};
		addOverloads(patternMethods, function (cs) {
			return ctx.makeObj("java/util/regex/Matcher", { _pattern: this._pattern || "", _flags: this._flags | 0, _input: toJsStr(cs), _lastIdx: 0, _match: null });
		}, ["matcher", "matcher(Ljava/lang/CharSequence;)Ljava/util/regex/Matcher;"]);
		addOverloads(patternMethods, function () { return this._pattern || ""; }, ["pattern", "pattern()Ljava/lang/String;", "toString", "toString()Ljava/lang/String;"]);
		addOverloads(patternMethods, function () { return this._flags | 0; }, ["flags", "flags()I"]);
		addOverloads(patternMethods, function (cs, limit) {
			var s = toJsStr(cs), re = buildJsRegex(this._pattern, this._flags, false);
			var lim = arguments.length >= 2 ? toInt(limit) : 0;
			var parts = lim > 0 ? s.split(re, lim) : s.split(re);
			if (lim === 0) { while (parts.length > 0 && parts[parts.length - 1] === "") { parts.pop(); } }
			return makeObjectArray(rt, "Ljava/lang/String;", parts);
		}, ["split", "split(Ljava/lang/CharSequence;)[Ljava/lang/String;", "split(Ljava/lang/CharSequence;I)[Ljava/lang/String;"]);
		addOverloads(patternMethods, function () {
			var pat = this._pattern || "", fl = this._flags | 0;
			var fn = function (s) {
				if (s === null || s === undefined) { return 0; }
				return buildJsRegex(pat, fl, false).test(toJsStr(s)) ? 1 : 0;
			};
			return { __cls: "java/util/function/Predicate", __interfaces: ["java/util/function/Predicate"], test: fn, "test(Ljava/lang/Object;)Z": fn, __jsCallable: fn };
		}, ["asPredicate", "asPredicate()Ljava/util/function/Predicate;"]);
		addOverloads(patternMethods, function () {
			var pat = this._pattern || "", fl = this._flags | 0;
			var fn = function (s) {
				if (s === null || s === undefined) { return 0; }
				var str = toJsStr(s), m = buildJsRegex(pat, fl, false).exec(str);
				return (m && m.index === 0 && m[0].length === str.length) ? 1 : 0;
			};
			return { __cls: "java/util/function/Predicate", __interfaces: ["java/util/function/Predicate"], test: fn, "test(Ljava/lang/Object;)Z": fn, __jsCallable: fn };
		}, ["asMatchPredicate", "asMatchPredicate()Ljava/util/function/Predicate;"]);
		var patternStatics = {};
		addOverloads(patternStatics, function (regex, flags) {
			return ctx.makeObj("java/util/regex/Pattern", { _pattern: toJsStr(regex), _flags: arguments.length >= 2 ? toInt(flags) : 0 });
		}, ["compile", "compile(Ljava/lang/String;)Ljava/util/regex/Pattern;", "compile(Ljava/lang/String;I)Ljava/util/regex/Pattern;"]);
		addOverloads(patternStatics, function (regex, cs) {
			var s = toJsStr(cs), m = buildJsRegex(toJsStr(regex), 0, false).exec(s);
			return !!(m && m.index === 0 && m[0].length === s.length);
		}, ["matches", "matches(Ljava/lang/String;Ljava/lang/CharSequence;)Z"]);
		addOverloads(patternStatics, function (s) {
			return toJsStr(s).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		}, ["quote", "quote(Ljava/lang/String;)Ljava/lang/String;"]);
		ctx.regClass("java/util/regex/Pattern", {
			statics: { UNIX_LINES: 1, CASE_INSENSITIVE: 2, COMMENTS: 4, MULTILINE: 8, LITERAL: 16, DOTALL: 32, UNICODE_CASE: 64, CANON_EQ: 128, UNICODE_CHARACTER_CLASS: 256 },
			methods: patternMethods,
			staticMethods: patternStatics
		});

		ctx.regClass("java/nio/file/FileSystem", {
			methods: {
				getSeparator: function () { return "/"; }, "getSeparator()Ljava/lang/String;": function () { return "/"; },
				isOpen: function () { return true; }, "isOpen()Z": RET_TRUE,
				isReadOnly: function () { return false; }, "isReadOnly()Z": RET_FALSE,
				getPath: function (first, more) {
					var p = toJsStr(first || "/");
					var arr = unwrapArray(more);
					if (arr && arr.length) { for (var i = 0; i < arr.length; i++) { p = p + "/" + toJsStr(arr[i]); } }
					return ctx.makeObj("java/nio/file/Path", { _path: p.replace(/\/+/g, "/") });
				},
				"getPath(Ljava/lang/String;[Ljava/lang/String;)Ljava/nio/file/Path;": function (f, m) { return this.getPath(f, m); },
				newWatchService: function () { return ctx.makeObj("java/nio/file/WatchService", {}); },
				"newWatchService()Ljava/nio/file/WatchService;": function () { return ctx.makeObj("java/nio/file/WatchService", {}); },
				close: NOOP_FN, "close()V": NOOP_FN
			}
		});
		var defaultFs = ctx.makeObj("java/nio/file/FileSystem", {});
		ctx.regClass("java/nio/file/FileSystems", {
			staticMethods: {
				getDefault: function () { return defaultFs; },
				"getDefault()Ljava/nio/file/FileSystem;": function () { return defaultFs; },
				newFileSystem: function () { return defaultFs; }
			}
		});

		// java/util/EnumSet (needed by NightConfig in TerraBlender/GlitchCore/BiomesOPlenty and many mods)
		function makeEnumSet(items, elemCls) {
			var s = ctx.makeObj("java/util/EnumSet", { _arr: [], _elemCls: elemCls || null });
			var setDef = ctx.nativeDefs["java/util/HashSet"];
			if (items && items.length) {
				for (var i = 0; i < items.length; i++) {
					if (items[i] !== null && items[i] !== undefined) {
						if (setDef && setDef.methods && setDef.methods.add) { setDef.methods.add.call(s, items[i]); }
						else { s._arr.push(items[i]); }
					}
				}
			}
			return s;
		}
		var enumSetStatics = {
			noneOf: function (cls) { return makeEnumSet([], cls); },
			allOf: function (cls) {
				var cn = cls && (cls._internalName || cls._name);
				var def = cn ? ctx.nativeDefs[cn] : null;
				if (def && def.staticMethods && typeof def.staticMethods.values === "function") {
					return makeEnumSet(unwrapArray(def.staticMethods.values()) || [], cls);
				}
				if (cn && rt && typeof rt.invokeStatic === "function") {
					try { return makeEnumSet(unwrapArray(rt.invokeStatic(cn, "values", "()[L" + cn + ";", [])) || [], cls); } catch (e) {}
				}
				return makeEnumSet([], cls);
			},
			of: function () {
				var items = [];
				for (var i = 0; i < arguments.length; i++) {
					var a = arguments[i];
					if (Array.isArray(a) || (a && a.__cls && String(a.__cls).charAt(0) === "[")) {
						var u = unwrapArray(a) || [];
						for (var j = 0; j < u.length; j++) { items.push(u[j]); }
					} else { items.push(a); }
				}
				return makeEnumSet(items, null);
			},
			copyOf: function (c) { return makeEnumSet(extractIterableItems(c), c && c._elemCls); },
			complementOf: function (s) { return makeEnumSet([], s && s._elemCls); },
			range: function (from, to) { return makeEnumSet([from, to], null); }
		};
		ctx.regClass("java/util/EnumSet", {
			superName: "java/util/LinkedHashSet",
			interfaces: ["java/util/Set", "java/lang/Cloneable", "java/io/Serializable"],
			staticMethods: enumSetStatics
		});

		// java/util/concurrent: TimeUnit, Executors, ExecutorService, ScheduledExecutorService, ThreadPoolExecutor, LinkedBlockingQueue, CountDownLatch, CompletableFuture
		var tuSpecs = [
			["NANOSECONDS", 1e-6], ["MICROSECONDS", 1e-3], ["MILLISECONDS", 1],
			["SECONDS", 1000], ["MINUTES", 60000], ["HOURS", 3600000], ["DAYS", 86400000]
		];
		var tuStatics = {};
		var tuList = [];
		ctx.regClass("java/util/concurrent/TimeUnit", {
			superName: "java/lang/Enum",
			statics: tuStatics,
			methods: {
				toMillis: function (d) { return makeLong(ctx, Math.trunc(toNum(d) * (this._ms || 1))); },
				toSeconds: function (d) { return makeLong(ctx, Math.trunc(toNum(d) * (this._ms || 1) / 1000)); },
				toNanos: function (d) { return makeLong(ctx, Math.trunc(toNum(d) * (this._ms || 1) * 1e6)); },
				toMicros: function (d) { return makeLong(ctx, Math.trunc(toNum(d) * (this._ms || 1) * 1e3)); },
				convert: function (d, u) { return makeLong(ctx, Math.trunc(toNum(d) * ((u && u._ms) || 1) / (this._ms || 1))); },
				sleep: NOOP_FN
			},
			staticMethods: {
				values: function () { return makeObjectArray(rt, "Ljava/util/concurrent/TimeUnit;", tuList); },
				valueOf: function (n) { return tuStatics[toJsStr(n)] || tuStatics.MILLISECONDS; }
			}
		});
		for (var tui = 0; tui < tuSpecs.length; tui++) {
			var tuo = ctx.makeObj("java/util/concurrent/TimeUnit", { _enumName: tuSpecs[tui][0], _ordinal: tui, _ms: tuSpecs[tui][1] });
			tuStatics[tuSpecs[tui][0]] = tuo;
			ctx.setStaticField("java/util/concurrent/TimeUnit", tuSpecs[tui][0], tuo);
			tuList.push(tuo);
		}
		var cfMethods = {
			"<init>": function () { this._val = null; this._done = false; },
			complete: function (v) { this._val = v; this._done = true; return true; },
			completeExceptionally: function (e) { this._err = e; this._done = true; return true; },
			isDone: function () { return true; },
			isCancelled: function () { return false; },
			isCompletedExceptionally: function () { return !!this._err; },
			cancel: function () { return false; },
			get: function () { return this._val !== undefined ? this._val : null; },
			join: function () { return this._val !== undefined ? this._val : null; },
			getNow: function (d) { return this._done ? this._val : d; },
			thenApply: function (fn) { var v = fn ? invokeJavaCallback(rt, fn, "apply", "(Ljava/lang/Object;)Ljava/lang/Object;", [this._val]) : null; return ctx.makeObj("java/util/concurrent/CompletableFuture", { _val: v, _done: true }); },
			thenApplyAsync: function (fn) { return cfMethods.thenApply.call(this, fn); },
			thenAccept: function (fn) { if (fn) { invokeJavaCallback(rt, fn, "accept", "(Ljava/lang/Object;)V", [this._val]); } return ctx.makeObj("java/util/concurrent/CompletableFuture", { _val: null, _done: true }); },
			thenAcceptAsync: function (fn) { return cfMethods.thenAccept.call(this, fn); },
			thenRun: function (r) { if (r) { invokeJavaCallback(rt, r, "run", "()V", []); } return ctx.makeObj("java/util/concurrent/CompletableFuture", { _val: null, _done: true }); },
			thenRunAsync: function (r) { return cfMethods.thenRun.call(this, r); },
			thenCompose: function (fn) { var f = fn ? invokeJavaCallback(rt, fn, "apply", "(Ljava/lang/Object;)Ljava/lang/Object;", [this._val]) : null; return f || ctx.makeObj("java/util/concurrent/CompletableFuture", { _val: null, _done: true }); },
			thenComposeAsync: function (fn) { return cfMethods.thenCompose.call(this, fn); },
			thenCombine: function (other, fn) { var v = fn ? invokeJavaCallback(rt, fn, "apply", "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;", [this._val, other && other._val]) : null; return ctx.makeObj("java/util/concurrent/CompletableFuture", { _val: v, _done: true }); },
			whenComplete: function (fn) { if (fn) { invokeJavaCallback(rt, fn, "accept", "(Ljava/lang/Object;Ljava/lang/Object;)V", [this._val, this._err || null]); } return this; },
			exceptionally: RET_THIS,
			handle: function (fn) { var v = fn ? invokeJavaCallback(rt, fn, "apply", "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;", [this._val, this._err || null]) : null; return ctx.makeObj("java/util/concurrent/CompletableFuture", { _val: v, _done: true }); }
		};
		ctx.regClass("java/util/concurrent/Future", { isInterface: true, methods: { get: cfMethods.get, isDone: cfMethods.isDone, isCancelled: cfMethods.isCancelled, cancel: cfMethods.cancel } });
		ctx.regClass("java/util/concurrent/ScheduledFuture", { isInterface: true, interfaces: ["java/util/concurrent/Future"] });
		ctx.regClass("java/util/concurrent/CompletionStage", { isInterface: true, methods: cfMethods });
		ctx.regClass("java/util/concurrent/CompletableFuture", {
			interfaces: ["java/util/concurrent/Future", "java/util/concurrent/CompletionStage"],
			methods: cfMethods,
			staticMethods: {
				completedFuture: function (v) { return ctx.makeObj("java/util/concurrent/CompletableFuture", { _val: v, _done: true }); },
				failedFuture: function (e) { return ctx.makeObj("java/util/concurrent/CompletableFuture", { _err: e, _done: true }); },
				supplyAsync: function (sup) {
					var v = null;
					try { v = sup ? invokeJavaCallback(rt, sup, "get", "()Ljava/lang/Object;", []) : null; } catch (e) {}
					return ctx.makeObj("java/util/concurrent/CompletableFuture", { _val: v, _done: true });
				},
				runAsync: function (r) {
					try { if (r) { invokeJavaCallback(rt, r, "run", "()V", []); } } catch (e) {}
					return ctx.makeObj("java/util/concurrent/CompletableFuture", { _val: null, _done: true });
				},
				allOf: function () { return ctx.makeObj("java/util/concurrent/CompletableFuture", { _val: null, _done: true }); },
				anyOf: function () { return ctx.makeObj("java/util/concurrent/CompletableFuture", { _val: null, _done: true }); },
				delayedExecutor: function (_delay, _unit, baseExec) {
					return baseExec || ctx.makeObj("java/util/concurrent/ThreadPoolExecutor", {});
				},
				"delayedExecutor(JLjava/util/concurrent/TimeUnit;)Ljava/util/concurrent/Executor;": function () {
					return ctx.makeObj("java/util/concurrent/ThreadPoolExecutor", {});
				},
				"delayedExecutor(JLjava/util/concurrent/TimeUnit;Ljava/util/concurrent/Executor;)Ljava/util/concurrent/Executor;": function (_d, _u, baseExec) {
					return baseExec || ctx.makeObj("java/util/concurrent/ThreadPoolExecutor", {});
				}
			}
		});
		var execMethods = {
			execute: function (r) { if (r) { try { invokeJavaCallback(rt, r, "run", "()V", []); } catch (e) {} } },
			"execute(Ljava/lang/Runnable;)V": function (r) { execMethods.execute.call(this, r); },
			submit: function (task, res) {
				var out = res !== undefined ? res : null;
				if (task) {
					try {
						var rVal = invokeJavaCallback(rt, task, ["call", "run"], null, []);
						if (res === undefined && rVal !== undefined) { out = rVal; }
					} catch (e) {}
				}
				return ctx.makeObj("java/util/concurrent/CompletableFuture", { _val: out, _done: true });
			},
			schedule: function () { return ctx.makeObj("java/util/concurrent/CompletableFuture", { _val: null, _done: true }); },
			scheduleAtFixedRate: function () { return ctx.makeObj("java/util/concurrent/CompletableFuture", { _val: null, _done: true }); },
			scheduleWithFixedDelay: function () { return ctx.makeObj("java/util/concurrent/CompletableFuture", { _val: null, _done: true }); },
			shutdown: function () { this._shut = true; },
			shutdownNow: function () { this._shut = true; return ctx.makeObj("java/util/ArrayList", { _arr: [] }); },
			isShutdown: function () { return !!this._shut; },
			isTerminated: function () { return !!this._shut; },
			awaitTermination: function () { return true; }
		};
		ctx.regClass("java/util/concurrent/ExecutorService", { isInterface: true, interfaces: ["java/util/concurrent/Executor"], methods: execMethods });
		ctx.regClass("java/util/concurrent/ScheduledExecutorService", { isInterface: true, interfaces: ["java/util/concurrent/ExecutorService", "java/util/concurrent/Executor"], methods: execMethods });
		ctx.regClass("java/util/concurrent/ThreadPoolExecutor", { interfaces: ["java/util/concurrent/ExecutorService", "java/util/concurrent/Executor"], methods: Object.assign({ "<init>": NOOP_FN }, execMethods) });
		ctx.regClass("java/util/concurrent/Executors", {
			staticMethods: {
				newSingleThreadExecutor: function () { return ctx.makeObj("java/util/concurrent/ThreadPoolExecutor", {}); },
				newFixedThreadPool: function () { return ctx.makeObj("java/util/concurrent/ThreadPoolExecutor", {}); },
				newCachedThreadPool: function () { return ctx.makeObj("java/util/concurrent/ThreadPoolExecutor", {}); },
				newScheduledThreadPool: function () { return ctx.makeObj("java/util/concurrent/ThreadPoolExecutor", {}); },
				newSingleThreadScheduledExecutor: function () { return ctx.makeObj("java/util/concurrent/ThreadPoolExecutor", {}); },
				newVirtualThreadPerTaskExecutor: function () { return ctx.makeObj("java/util/concurrent/ThreadPoolExecutor", {}); },
				defaultThreadFactory: function () { return ctx.makeObj("java/util/concurrent/ThreadFactory", {}); }
			}
		});
		ctx.regClass("java/util/concurrent/LinkedBlockingQueue", { superName: "java/util/ArrayDeque" });
		ctx.regClass("java/util/concurrent/CountDownLatch", {
			methods: {
				"<init>": function (c) { this._count = Math.max(0, toInt(c)); },
				countDown: function () { if (this._count > 0) { this._count--; } },
				await: function () { return true; },
				getCount: function () { return makeLong(ctx, this._count | 0); }
			}
		});
		// java/lang/ref/Reference, WeakReference, SoftReference, PhantomReference are owned by translator.js
		ctx.regClass("java/lang/management/MemoryUsage", {
			methods: {
				getInit: function () { return makeLong(ctx, 64 * 1024 * 1024); },
				getUsed: function () { return makeLong(ctx, 128 * 1024 * 1024); },
				getCommitted: function () { return makeLong(ctx, 256 * 1024 * 1024); },
				getMax: function () { return makeLong(ctx, 1024 * 1024 * 1024); }
			}
		});
		var memUsageObj = ctx.makeObj("java/lang/management/MemoryUsage", {});
		ctx.regClass("java/lang/management/RuntimeMXBean", {
			isInterface: true,
			methods: {
				getVmName: function () { return "minecraft-web JVM"; },
				getVmVersion: function () { return "25.0"; },
				getVmVendor: function () { return "webcraft"; },
				getInputArguments: function () { return ctx.makeObj("java/util/ArrayList", { _arr: [] }); },
				getUptime: function () { return makeLong(ctx, Math.floor(Date.now() % 10000000)); }
			}
		});
		var rtBeanObj = ctx.makeObj("java/lang/management/RuntimeMXBean", {});
		ctx.regClass("java/lang/management/MemoryMXBean", {
			isInterface: true,
			methods: {
				getHeapMemoryUsage: function () { return memUsageObj; },
				getNonHeapMemoryUsage: function () { return memUsageObj; }
			}
		});
		var memBeanObj = ctx.makeObj("java/lang/management/MemoryMXBean", {});
		ctx.regClass("java/lang/management/OperatingSystemMXBean", {
			isInterface: true,
			methods: {
				getName: function () { return "Browser"; },
				getArch: function () { return "wasm"; },
				getVersion: function () { return "1.0"; },
				getAvailableProcessors: function () { return 4; },
				getSystemLoadAverage: function () { return 0.0; }
			}
		});
		var osBeanObj = ctx.makeObj("java/lang/management/OperatingSystemMXBean", {});
		ctx.regClass("java/lang/management/ManagementFactory", {
			staticMethods: {
				getRuntimeMXBean: function () { return rtBeanObj; },
				getMemoryMXBean: function () { return memBeanObj; },
				getOperatingSystemMXBean: function () { return osBeanObj; },
				getGarbageCollectorMXBeans: function () { return ctx.makeObj("java/util/ArrayList", { _arr: [] }); }
			}
		});
	}

	function installGsonAndLoggers(ctx) {
		var rt = ctx.rt;

		function jsToJsonElement(val) {
			if (val === null || val === undefined) { return jsonNullSingleton; }
			var vc = val && typeof val === "object" ? getClassNameOf(val) : "";
			if (vc === "com/google/gson/JsonObject" || vc === "com/google/gson/JsonArray" ||
				vc === "com/google/gson/JsonPrimitive" || vc === "com/google/gson/JsonNull") {
				return val;
			}
			if (typeof val === "boolean" || typeof val === "number" || typeof val === "string") {
				return ctx.makeObj("com/google/gson/JsonPrimitive", { _val: val });
			}
			if (Array.isArray(val)) {
				var arr = [];
				for (var i = 0; i < val.length; i++) { arr.push(jsToJsonElement(val[i])); }
				return ctx.makeObj("com/google/gson/JsonArray", { _arr: arr });
			}
			var map = Object.create(null);
			var keys = Object.keys(val);
			for (var k = 0; k < keys.length; k++) { map[keys[k]] = jsToJsonElement(val[keys[k]]); }
			return ctx.makeObj("com/google/gson/JsonObject", { _props: map });
		}

		function jsonElementToJs(el) {
			var ec = el && typeof el === "object" ? getClassNameOf(el) : "";
			if (el === null || el === undefined || ec === "com/google/gson/JsonNull") { return null; }
			if (ec === "com/google/gson/JsonPrimitive") { return el._val; }
			if (ec === "com/google/gson/JsonArray") {
				var out = [], a = el._arr || [];
				for (var i = 0; i < a.length; i++) { out.push(jsonElementToJs(a[i])); }
				return out;
			}
			if (ec === "com/google/gson/JsonObject") {
				var obj = {}, props = el._props || {};
				var keys = Object.keys(props);
				for (var k = 0; k < keys.length; k++) { obj[keys[k]] = jsonElementToJs(props[keys[k]]); }
				return obj;
			}
			return el;
		}

		function javaObjToJsData(val, serializeNulls, seen) {
			if (val === null || val === undefined) { return null; }
			if (typeof val === "boolean" || typeof val === "string") { return val; }
			if (typeof val === "number") { return isFinite(val) ? val : null; }
			if (typeof val === "bigint") { return Number(val); }
			if (typeof val !== "object") { return null; }
			var cls = getClassNameOf(val);
			if (cls === "java/lang/String") { return toJsStr(val); }
			if (cls === "java/lang/Boolean") { return toBool(val); }
			if (cls === "java/lang/Integer" || cls === "java/lang/Long" || cls === "java/lang/Float" ||
				cls === "java/lang/Double" || cls === "java/lang/Byte" || cls === "java/lang/Short") {
				return toNum(val);
			}
			if (cls === "java/lang/Character") { return String.fromCharCode(toCharCode(val)); }
			if (cls === "com/google/gson/JsonObject" || cls === "com/google/gson/JsonArray" ||
				cls === "com/google/gson/JsonPrimitive" || cls === "com/google/gson/JsonNull") {
				return jsonElementToJs(val);
			}
			if (typeof val._enumName === "string") { return val._enumName; }
			if (seen.indexOf(val) >= 0) { return null; }
			seen.push(val);
			try {
				if (Array.isArray(val) || ArrayBuffer.isView(val) || (val.data && Array.isArray(val.data))) {
					var arr = unwrapArray(val), outA = [];
					for (var ai = 0; ai < arr.length; ai++) { outA.push(javaObjToJsData(arr[ai], serializeNulls, seen)); }
					return outA;
				}
				if (Array.isArray(val._items) || Array.isArray(val._arr)) {
					var listA = Array.isArray(val._items) ? val._items : val._arr;
					var outL = [];
					for (var li = 0; li < listA.length; li++) { outL.push(javaObjToJsData(listA[li], serializeNulls, seen)); }
					return outL;
				}
				if (val._map && typeof val._map.forEach === "function") {
					var outJm = {};
					val._map.forEach(function (ev, ek) {
						var mv = javaObjToJsData(ev, serializeNulls, seen);
						if (mv !== null || serializeNulls) {
							outJm[javaToString(rt, ek)] = mv;
						}
					});
					return outJm;
				}
				if (Array.isArray(val._entries)) {
					var outM = {};
					for (var mi = 0; mi < val._entries.length; mi++) {
						var eItem = val._entries[mi];
						var ek = Array.isArray(eItem) ? eItem[0] : eItem._key;
						var ev = Array.isArray(eItem) ? eItem[1] : eItem._val;
						var mv = javaObjToJsData(ev, serializeNulls, seen);
						if (mv !== null || serializeNulls) {
							outM[javaToString(rt, ek)] = mv;
						}
					}
					return outM;
				}
				if (cls === "java/util/UUID") { return val._str || ""; }
				if (cls === "net/minecraft/resources/Identifier" || cls === "net/minecraft/resources/ResourceLocation") {
					return (val._ns || "minecraft") + ":" + (val._path || "");
				}
				// Translated Java POJO: inspect own enumerable fields and optional __fields / $fields / fields bags
				var res = {};
				var bags = [val];
				if (val.__fields && typeof val.__fields === "object") { bags.push(val.__fields); }
				if (val.$fields && typeof val.$fields === "object") { bags.push(val.$fields); }
				if (val.fields && typeof val.fields === "object" && !Array.isArray(val.fields)) { bags.push(val.fields); }
				for (var bi = 0; bi < bags.length; bi++) {
					var bag = bags[bi];
					var keys = Object.keys(bag);
					for (var ki = 0; ki < keys.length; ki++) {
						var k = keys[ki];
						if (!k || k.charAt(0) === "_" || k.charAt(0) === "$" || k === "fields") { continue; }
						var fv = bag[k];
						if (typeof fv === "function") { continue; }
						var conv = javaObjToJsData(fv, serializeNulls, seen);
						if (conv !== null || serializeNulls) { res[k] = conv; }
					}
				}
				return res;
			} finally {
				seen.pop();
			}
		}

		function jsDataToJavaValue(data, targetClassName) {
			if (data === null || data === undefined) { return null; }
			var cls = targetClassName ? (ctx.aliases[targetClassName] || targetClassName) : null;
			if (cls === "com/google/gson/JsonElement" || cls === "com/google/gson/JsonObject" ||
				cls === "com/google/gson/JsonArray" || cls === "com/google/gson/JsonPrimitive") {
				return jsToJsonElement(data);
			}
			if (cls === "java/lang/String") { return String(data); }
			if (cls === "java/lang/Integer" || cls === "I") { var iv = toInt(data); return ctx.makeObj("java/lang/Integer", { _numValue: iv, value: iv }); }
			if (cls === "java/lang/Long" || cls === "J") { var lv = makeLong(ctx, data); return ctx.makeObj("java/lang/Long", { _numValue: lv, value: lv }); }
			if (cls === "java/lang/Float" || cls === "F") { var fv = Math.fround(toNum(data)); return ctx.makeObj("java/lang/Float", { _numValue: fv, value: fv }); }
			if (cls === "java/lang/Double" || cls === "D") { var dv = toNum(data); return ctx.makeObj("java/lang/Double", { _numValue: dv, value: dv }); }
			if (cls === "java/lang/Boolean" || cls === "Z") { return ctx.nativeDefs["java/lang/Boolean"].staticMethods.valueOf(!!data); }
			if (Array.isArray(data)) {
				var listItems = [];
				for (var i = 0; i < data.length; i++) { listItems.push(jsDataToJavaValue(data[i], null)); }
				return ctx.makeObj("java/util/ArrayList", { _arr: listItems, _items: listItems });
			}
			if (typeof data !== "object") {
				if (!cls || cls === "java/lang/Object") {
					if (typeof data === "boolean") { return ctx.nativeDefs["java/lang/Boolean"].staticMethods.valueOf(data); }
					if (typeof data === "number") { return ctx.makeObj("java/lang/Double", { _numValue: data, value: data }); }
				}
				return data;
			}
			if (!cls || cls === "java/lang/Object" || cls === "java/util/Map" || cls === "java/util/HashMap" || cls === "java/util/LinkedHashMap") {
				var mapObj = null;
				if (rt && typeof rt.newInstance === "function" && typeof rt.invokeInterface === "function") {
					try {
						mapObj = rt.newInstance("java/util/LinkedHashMap", []);
						var mks0 = Object.keys(data);
						for (var mi0 = 0; mi0 < mks0.length; mi0++) {
							rt.invokeInterface(mapObj, "java/util/Map", "put", "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;", [mks0[mi0], jsDataToJavaValue(data[mks0[mi0]], null)]);
						}
						return mapObj;
					} catch (eMap) { mapObj = null; }
				}
				mapObj = ctx.makeObj("java/util/LinkedHashMap", { _entries: [] });
				var mks = Object.keys(data);
				for (var mi = 0; mi < mks.length; mi++) {
					mapObj._entries.push([mks[mi], jsDataToJavaValue(data[mks[mi]], null)]);
				}
				return mapObj;
			}
			// Instantiate translated Java POJO class & call default <init>()V so default field values survive!
			var inst = null;
			if (rt && typeof rt.newInstance === "function") {
				try { inst = rt.newInstance(cls, []); } catch (e0) {
					try { inst = rt.newInstance(cls); } catch (e0b) { inst = null; }
				}
			}
			if (!inst && rt && typeof rt.newObject === "function") {
				try { inst = rt.newObject(cls); } catch (e) { inst = null; }
			}
			if (!inst) {
				inst = ctx.makeObj(cls);
			}
			// Inspect field descriptor metadata on translated class for primitive coercion (e.g. Z -> 1/0, J -> BigInt)
			var fieldDescMap = Object.create(null);
			if (rt && rt.definedClasses && rt.definedClasses.has(cls)) {
				var defCls = rt.definedClasses.get(cls);
				var fDefs = (defCls && defCls.instanceFieldDefs) || [];
				for (var fdi = 0; fdi < fDefs.length; fdi++) { fieldDescMap[fDefs[fdi].name] = fDefs[fdi].descriptor; }
			}
			// Populate JSON keys onto the Java POJO instance
			var keys = Object.keys(data);
			for (var ki = 0; ki < keys.length; ki++) {
				var key = keys[ki];
				var rawV = data[key];
				var fDesc = fieldDescMap[key];
				var converted;
				if (fDesc === "Z") { converted = rawV ? 1 : 0; }
				else if (fDesc === "I" || fDesc === "B" || fDesc === "S" || fDesc === "C") { converted = toInt(rawV); }
				else if (fDesc === "J") { converted = makeLong(ctx, rawV); }
				else if (fDesc === "F") { converted = Math.fround(toNum(rawV)); }
				else if (fDesc === "D") { converted = toNum(rawV); }
				else if (fDesc && fDesc.charAt(0) === "L" && fDesc.charAt(fDesc.length - 1) === ";") {
					converted = jsDataToJavaValue(rawV, fDesc.slice(1, -1));
				} else {
					var existing = inst[key];
					if (existing === undefined && inst.__fields) { existing = inst.__fields[key]; }
					if (existing === undefined && inst.$fields) { existing = inst.$fields[key]; }
					var targetFieldCls = (existing && typeof existing === "object" && (existing.__cls || existing.__class || existing.$class))
						? (existing.__cls || existing.__class || existing.$class) : null;
					converted = jsDataToJavaValue(rawV, targetFieldCls);
				}
				if (rt && typeof rt.putField === "function") {
					try { rt.putField(inst, cls, key, fDesc || null, converted); } catch (ep) { inst[key] = converted; }
				} else {
					inst[key] = converted;
				}
				if (inst.$fields && typeof inst.$fields === "object") { inst.$fields[key] = converted; }
			}
			return inst;
		}

		var jeMethods = {
			isJsonObject: function () { return getClassNameOf(this) === "com/google/gson/JsonObject"; },
			"isJsonObject()Z": function () { return getClassNameOf(this) === "com/google/gson/JsonObject"; },
			isJsonArray: function () { return getClassNameOf(this) === "com/google/gson/JsonArray"; },
			"isJsonArray()Z": function () { return getClassNameOf(this) === "com/google/gson/JsonArray"; },
			isJsonPrimitive: function () { return getClassNameOf(this) === "com/google/gson/JsonPrimitive"; },
			"isJsonPrimitive()Z": function () { return getClassNameOf(this) === "com/google/gson/JsonPrimitive"; },
			isJsonNull: function () { return getClassNameOf(this) === "com/google/gson/JsonNull"; },
			"isJsonNull()Z": function () { return getClassNameOf(this) === "com/google/gson/JsonNull"; },
			getAsJsonObject: RET_THIS, "getAsJsonObject()Lcom/google/gson/JsonObject;": RET_THIS,
			getAsJsonArray: RET_THIS, "getAsJsonArray()Lcom/google/gson/JsonArray;": RET_THIS,
			getAsJsonPrimitive: RET_THIS, "getAsJsonPrimitive()Lcom/google/gson/JsonPrimitive;": RET_THIS,
			getAsString: function () { return String(this._val != null ? this._val : ""); }, "getAsString()Ljava/lang/String;": function () { return String(this._val != null ? this._val : ""); },
			getAsInt: function () { return toInt(this._val); }, "getAsInt()I": function () { return toInt(this._val); },
			getAsLong: function () { return makeLong(ctx, this._val); }, "getAsLong()J": function () { return makeLong(ctx, this._val); },
			getAsFloat: function () { return Math.fround(toNum(this._val)); }, "getAsFloat()F": function () { return Math.fround(toNum(this._val)); },
			getAsDouble: function () { return toNum(this._val); }, "getAsDouble()D": function () { return toNum(this._val); },
			getAsBoolean: function () { return typeof this._val === "string" ? this._val.toLowerCase() === "true" : !!this._val; },
			"getAsBoolean()Z": function () { return typeof this._val === "string" ? this._val.toLowerCase() === "true" : !!this._val; },
			toString: function () { return JSON.stringify(jsonElementToJs(this)); },
			"toString()Ljava/lang/String;": function () { return JSON.stringify(jsonElementToJs(this)); }
		};
		ctx.regClass("com/google/gson/JsonElement", { methods: jeMethods });
		ctx.regClass("com/google/gson/JsonNull", { superName: "com/google/gson/JsonElement", statics: {} });
		var jsonNullSingleton = ctx.makeObj("com/google/gson/JsonNull");
		ctx.setStaticField("com/google/gson/JsonNull", "INSTANCE", jsonNullSingleton);

		ctx.regClass("com/google/gson/JsonPrimitive", {
			superName: "com/google/gson/JsonElement",
			methods: {
				"<init>": function (v) { this._val = isJavaString(v) ? toJsStr(v) : (typeof v === "boolean" ? v : toNum(v)); },
				"<init>(Ljava/lang/String;)V": function (s) { this._val = toJsStr(s); },
				"<init>(Ljava/lang/Boolean;)V": function (b) { this._val = toBool(b); },
				"<init>(Ljava/lang/Number;)V": function (n) { this._val = toNum(n); },
				"<init>(Ljava/lang/Character;)V": function (c) { this._val = String.fromCharCode(toCharCode(c)); },
				isBoolean: function () { return typeof this._val === "boolean"; }, "isBoolean()Z": function () { return typeof this._val === "boolean"; },
				isNumber: function () { return typeof this._val === "number"; }, "isNumber()Z": function () { return typeof this._val === "number"; },
				isString: function () { return typeof this._val === "string"; }, "isString()Z": function () { return typeof this._val === "string"; }
			}
		});

		function joProps(self) { return self._props || (self._props = Object.create(null)); }
		var joMethods = {
			"<init>": function () { this._props = Object.create(null); }, "<init>()V": function () { this._props = Object.create(null); },
			has: function (k) { return Object.prototype.hasOwnProperty.call(joProps(this), toJsStr(k)); },
			"has(Ljava/lang/String;)Z": function (k) { return Object.prototype.hasOwnProperty.call(joProps(this), toJsStr(k)); },
			get: function (k) { var p = joProps(this), s = toJsStr(k); return Object.prototype.hasOwnProperty.call(p, s) ? p[s] : null; },
			"get(Ljava/lang/String;)Lcom/google/gson/JsonElement;": function (k) { var p = joProps(this), s = toJsStr(k); return Object.prototype.hasOwnProperty.call(p, s) ? p[s] : null; },
			getAsJsonObject: function (k) { return arguments.length ? joMethods.get.call(this, k) : this; },
			"getAsJsonObject(Ljava/lang/String;)Lcom/google/gson/JsonObject;": function (k) { return joMethods.get.call(this, k); },
			getAsJsonArray: function (k) { return arguments.length ? joMethods.get.call(this, k) : this; },
			"getAsJsonArray(Ljava/lang/String;)Lcom/google/gson/JsonArray;": function (k) { return joMethods.get.call(this, k); },
			getAsJsonPrimitive: function (k) { return arguments.length ? joMethods.get.call(this, k) : this; },
			"getAsJsonPrimitive(Ljava/lang/String;)Lcom/google/gson/JsonPrimitive;": function (k) { return joMethods.get.call(this, k); },
			add: function (k, v) { joProps(this)[toJsStr(k)] = v || jsonNullSingleton; },
			"add(Ljava/lang/String;Lcom/google/gson/JsonElement;)V": function (k, v) { joProps(this)[toJsStr(k)] = v || jsonNullSingleton; },
			addProperty: function (k, v) {
				var jv = v === null || v === undefined ? jsonNullSingleton
					: ctx.makeObj("com/google/gson/JsonPrimitive", { _val: isJavaString(v) ? toJsStr(v) : (typeof v === "boolean" ? v : toNum(v)) });
				joProps(this)[toJsStr(k)] = jv;
			},
			"addProperty(Ljava/lang/String;Ljava/lang/String;)V": function (k, v) { joProps(this)[toJsStr(k)] = v == null ? jsonNullSingleton : ctx.makeObj("com/google/gson/JsonPrimitive", { _val: toJsStr(v) }); },
			"addProperty(Ljava/lang/String;Ljava/lang/Number;)V": function (k, v) { joProps(this)[toJsStr(k)] = v == null ? jsonNullSingleton : ctx.makeObj("com/google/gson/JsonPrimitive", { _val: toNum(v) }); },
			"addProperty(Ljava/lang/String;Ljava/lang/Boolean;)V": function (k, v) { joProps(this)[toJsStr(k)] = v == null ? jsonNullSingleton : ctx.makeObj("com/google/gson/JsonPrimitive", { _val: toBool(v) }); },
			"addProperty(Ljava/lang/String;Ljava/lang/Character;)V": function (k, v) { joProps(this)[toJsStr(k)] = v == null ? jsonNullSingleton : ctx.makeObj("com/google/gson/JsonPrimitive", { _val: String.fromCharCode(toCharCode(v)) }); },
			remove: function (k) { var p = joProps(this), s = toJsStr(k), old = p[s] || null; delete p[s]; return old; },
			"remove(Ljava/lang/String;)Lcom/google/gson/JsonElement;": function (k) { return joMethods.remove.call(this, k); },
			keySet: function () { return ctx.makeObj("java/util/LinkedHashSet", { _arr: Object.keys(joProps(this)) }); },
			"keySet()Ljava/util/Set;": function () { return joMethods.keySet.call(this); },
			entrySet: function () {
				var p = joProps(this), ks = Object.keys(p), es = [];
				for (var i = 0; i < ks.length; i++) { es.push(ctx.makeObj("java/util/Map$Entry", { _key: ks[i], _val: p[ks[i]] })); }
				return ctx.makeObj("java/util/LinkedHashSet", { _arr: es });
			},
			"entrySet()Ljava/util/Set;": function () { return joMethods.entrySet.call(this); },
			size: function () { return Object.keys(joProps(this)).length; },
			"size()I": function () { return Object.keys(joProps(this)).length; }
		};
		ctx.regClass("com/google/gson/JsonObject", { superName: "com/google/gson/JsonElement", methods: joMethods });

		var jaMethods = {
			"<init>": function () { this._arr = []; }, "<init>()V": function () { this._arr = []; },
			add: function (v) {
				if (!this._arr) { this._arr = []; }
				if (v && typeof v === "object" && getClassNameOf(v).indexOf("com/google/gson/") === 0) { this._arr.push(v); }
				else { this._arr.push(jsToJsonElement(v === null || v === undefined ? null : (isJavaString(v) ? toJsStr(v) : (typeof v === "boolean" ? v : toNum(v))))); }
			},
			"add(Lcom/google/gson/JsonElement;)V": function (v) { if (!this._arr) { this._arr = []; } this._arr.push(v || jsonNullSingleton); },
			"add(Ljava/lang/String;)V": function (v) { if (!this._arr) { this._arr = []; } this._arr.push(jsToJsonElement(v == null ? null : toJsStr(v))); },
			"add(Ljava/lang/Number;)V": function (v) { if (!this._arr) { this._arr = []; } this._arr.push(jsToJsonElement(v == null ? null : toNum(v))); },
			"add(Ljava/lang/Boolean;)V": function (v) { if (!this._arr) { this._arr = []; } this._arr.push(jsToJsonElement(v == null ? null : toBool(v))); },
			get: function (i) { return (this._arr || [])[toInt(i)]; }, "get(I)Lcom/google/gson/JsonElement;": function (i) { return (this._arr || [])[toInt(i)]; },
			size: function () { return (this._arr || []).length; }, "size()I": function () { return (this._arr || []).length; },
			isEmpty: function () { return (this._arr || []).length === 0; }, "isEmpty()Z": function () { return (this._arr || []).length === 0; },
			iterator: function () { return ctx.makeObj("java/util/Iterator", { _arr: this._arr || [], _idx: 0 }); },
			"iterator()Ljava/util/Iterator;": function () { return ctx.makeObj("java/util/Iterator", { _arr: this._arr || [], _idx: 0 }); }
		};
		ctx.regClass("com/google/gson/JsonArray", { superName: "com/google/gson/JsonElement", interfaces: ["java/lang/Iterable"], methods: jaMethods });

		function readAllReaderText(src) {
			if (isJavaString(src)) { return toJsStr(src); }
			if (src && typeof src._text === "string") { return src._text.slice(src._pos | 0); }
			if (src && typeof src.readLine === "function") {
				var lines = [], ln;
				while ((ln = src.readLine()) !== null) { lines.push(ln); }
				return lines.join("\n");
			}
			return toJsStr(src);
		}

		function parseJsonSafe(raw) {
			var s = String(raw == null ? "" : raw).trim();
			if (!s) { return jsonNullSingleton; }
			try { return jsToJsonElement(JSON.parse(s)); }
			catch (e) { throw rt.makeException("com/google/gson/JsonSyntaxException", String(e && e.message || e)); }
		}
		var jpMethods = {};
		var jpStatics = {};
		addOverloads(jpStatics, function (s) { return parseJsonSafe(toJsStr(s)); }, ["parseString", "parseString(Ljava/lang/String;)Lcom/google/gson/JsonElement;"]);
		addOverloads(jpStatics, function (r) { return parseJsonSafe(readAllReaderText(r)); }, ["parseReader", "parseReader(Ljava/io/Reader;)Lcom/google/gson/JsonElement;"]);
		addOverloads(jpMethods, function () {}, ["<init>", "<init>()V"]);
		addOverloads(jpMethods, function (s) { return parseJsonSafe(readAllReaderText(s)); },
			["parse", "parse(Ljava/lang/String;)Lcom/google/gson/JsonElement;", "parse(Ljava/io/Reader;)Lcom/google/gson/JsonElement;"]);
		ctx.regClass("com/google/gson/JsonParser", { methods: jpMethods, staticMethods: jpStatics });

		var gsonMethods = {};
		gsonMethods["<init>"] = function () { this._pretty = false; this._serializeNulls = false; };
		gsonMethods["<init>()V"] = gsonMethods["<init>"];
		addOverloads(gsonMethods, function () {
			return ctx.makeObj("com/google/gson/GsonBuilder", { _pretty: !!this._pretty, _serializeNulls: !!this._serializeNulls });
		}, ["newBuilder", "newBuilder()Lcom/google/gson/GsonBuilder;"]);
		addOverloads(gsonMethods, function (src, a1, a2) {
			var dst = (arguments.length >= 3 && a2) ? a2 : a1;
			var plain = javaObjToJsData(src, !!this._serializeNulls, []);
			var indent = (dst && typeof dst._indent === "string" && dst._indent.length > 0) ? dst._indent : (this._pretty ? 2 : 0);
			var out = JSON.stringify(plain, null, indent);
			if (dst) {
				var writer = dst._writer || dst;
				if (typeof writer.write === "function") { writer.write(out); return; }
				if (typeof writer.append === "function") { writer.append(out); return; }
			}
			return out;
		}, ["toJson", "toJson(Ljava/lang/Object;)Ljava/lang/String;", "toJson(Ljava/lang/Object;Ljava/lang/reflect/Type;)Ljava/lang/String;",
			"toJson(Lcom/google/gson/JsonElement;)Ljava/lang/String;", "toJson(Ljava/lang/Object;Ljava/lang/Appendable;)V",
			"toJson(Lcom/google/gson/JsonElement;Ljava/lang/Appendable;)V",
			"toJson(Lcom/google/gson/JsonElement;Lcom/google/gson/stream/JsonWriter;)V",
			"toJson(Ljava/lang/Object;Ljava/lang/reflect/Type;Ljava/lang/Appendable;)V",
			"toJson(Ljava/lang/Object;Ljava/lang/reflect/Type;Lcom/google/gson/stream/JsonWriter;)V"]);
		addOverloads(gsonMethods, function (src) { return jsToJsonElement(javaObjToJsData(src, !!this._serializeNulls, [])); },
			["toJsonTree", "toJsonTree(Ljava/lang/Object;)Lcom/google/gson/JsonElement;"]);
		addOverloads(gsonMethods, function (src, classOfT) {
			if (src === null || src === undefined) { return null; }
			var parsed;
			if (src && typeof src === "object" && getClassNameOf(src).indexOf("com/google/gson/") === 0) {
				parsed = jsonElementToJs(src);
			} else {
				var raw = readAllReaderText(src);
				if (!raw || !raw.trim()) { return null; }
				parsed = JSON.parse(raw);
			}
			var clsName = (classOfT && (classOfT._internalName || classOfT._name))
				? (classOfT._internalName || classOfT._name)
				: (typeof classOfT === "string" ? classOfT.replace(/\./g, "/") : null);
			return jsDataToJavaValue(parsed, clsName);
		}, ["fromJson", "fromJson(Ljava/lang/String;Ljava/lang/Class;)Ljava/lang/Object;",
			"fromJson(Ljava/io/Reader;Ljava/lang/Class;)Ljava/lang/Object;",
			"fromJson(Lcom/google/gson/JsonElement;Ljava/lang/Class;)Ljava/lang/Object;",
			"fromJson(Ljava/lang/String;Ljava/lang/reflect/Type;)Ljava/lang/Object;",
			"fromJson(Ljava/io/Reader;Ljava/lang/reflect/Type;)Ljava/lang/Object;"]);
		ctx.regClass("com/google/gson/Gson", { methods: gsonMethods });

		var gbFluent = function () { return this; };
		var gbMethods = {
			"<init>": function () { this._pretty = false; this._serializeNulls = false; },
			"<init>()V": function () { this._pretty = false; this._serializeNulls = false; },
			setPrettyPrinting: function () { this._pretty = true; return this; },
			"setPrettyPrinting()Lcom/google/gson/GsonBuilder;": function () { this._pretty = true; return this; },
			setFormattingStyle: function (fs) { if (fs && fs._indent) { this._pretty = true; } return this; },
			"setFormattingStyle(Lcom/google/gson/FormattingStyle;)Lcom/google/gson/GsonBuilder;": function (fs) { if (fs && fs._indent) { this._pretty = true; } return this; },
			serializeNulls: function () { this._serializeNulls = true; return this; },
			"serializeNulls()Lcom/google/gson/GsonBuilder;": function () { this._serializeNulls = true; return this; },
			disableHtmlEscaping: gbFluent, "disableHtmlEscaping()Lcom/google/gson/GsonBuilder;": gbFluent,
			setLenient: gbFluent, "setLenient()Lcom/google/gson/GsonBuilder;": gbFluent,
			setStrictness: gbFluent, "setStrictness(Lcom/google/gson/Strictness;)Lcom/google/gson/GsonBuilder;": gbFluent,
			excludeFieldsWithoutExposeAnnotation: gbFluent, "excludeFieldsWithoutExposeAnnotation()Lcom/google/gson/GsonBuilder;": gbFluent,
			registerTypeAdapter: gbFluent, "registerTypeAdapter(Ljava/lang/reflect/Type;Ljava/lang/Object;)Lcom/google/gson/GsonBuilder;": gbFluent,
			registerTypeHierarchyAdapter: gbFluent, "registerTypeHierarchyAdapter(Ljava/lang/Class;Ljava/lang/Object;)Lcom/google/gson/GsonBuilder;": gbFluent,
			registerTypeAdapterFactory: gbFluent, "registerTypeAdapterFactory(Lcom/google/gson/TypeAdapterFactory;)Lcom/google/gson/GsonBuilder;": gbFluent,
			setFieldNamingPolicy: gbFluent, setFieldNamingStrategy: gbFluent,
			enableComplexMapKeySerialization: gbFluent, excludeFieldsWithModifiers: gbFluent,
			setExclusionStrategies: gbFluent, addSerializationExclusionStrategy: gbFluent, addDeserializationExclusionStrategy: gbFluent,
			setDateFormat: gbFluent, setVersion: gbFluent, disableInnerClassSerialization: gbFluent,
			generateNonExecutableJson: gbFluent, serializeSpecialFloatingPointValues: gbFluent,
			setObjectToNumberStrategy: gbFluent, setNumberToNumberStrategy: gbFluent,
			create: function () { return ctx.makeObj("com/google/gson/Gson", { _pretty: !!this._pretty, _serializeNulls: !!this._serializeNulls }); },
			"create()Lcom/google/gson/Gson;": function () { return ctx.makeObj("com/google/gson/Gson", { _pretty: !!this._pretty, _serializeNulls: !!this._serializeNulls }); }
		};
		ctx.regClass("com/google/gson/GsonBuilder", { methods: gbMethods });

		var fmtStyleMethods = {
			getNewline: function () { return this._newline || ""; },
			"getNewline()Ljava/lang/String;": function () { return this._newline || ""; },
			getIndent: function () { return this._indent || ""; },
			"getIndent()Ljava/lang/String;": function () { return this._indent || ""; },
			usesSpaceAfterSeparators: function () { return !!this._spaceAfter; },
			"usesSpaceAfterSeparators()Z": function () { return !!this._spaceAfter; },
			withNewline: function (nl) { return ctx.makeObj("com/google/gson/FormattingStyle", { _newline: toJsStr(nl || ""), _indent: this._indent || "", _spaceAfter: !!this._spaceAfter }); },
			"withNewline(Ljava/lang/String;)Lcom/google/gson/FormattingStyle;": function (nl) { return fmtStyleMethods.withNewline.call(this, nl); },
			withIndent: function (ind) { return ctx.makeObj("com/google/gson/FormattingStyle", { _newline: this._newline || "\n", _indent: toJsStr(ind || ""), _spaceAfter: !!this._spaceAfter }); },
			"withIndent(Ljava/lang/String;)Lcom/google/gson/FormattingStyle;": function (ind) { return fmtStyleMethods.withIndent.call(this, ind); },
			withSpaceAfterSeparators: function (b) { return ctx.makeObj("com/google/gson/FormattingStyle", { _newline: this._newline || "", _indent: this._indent || "", _spaceAfter: toBool(b) }); },
			"withSpaceAfterSeparators(Z)Lcom/google/gson/FormattingStyle;": function (b) { return fmtStyleMethods.withSpaceAfterSeparators.call(this, b); }
		};
		var fmtStyleStatics = {};
		ctx.regClass("com/google/gson/FormattingStyle", { statics: fmtStyleStatics, methods: fmtStyleMethods });
		fmtStyleStatics.COMPACT = ctx.makeObj("com/google/gson/FormattingStyle", { _newline: "", _indent: "", _spaceAfter: false });
		fmtStyleStatics.PRETTY = ctx.makeObj("com/google/gson/FormattingStyle", { _newline: "\n", _indent: "  ", _spaceAfter: true });
		ctx.setStaticField("com/google/gson/FormattingStyle", "COMPACT", fmtStyleStatics.COMPACT);
		ctx.setStaticField("com/google/gson/FormattingStyle", "PRETTY", fmtStyleStatics.PRETTY);

		var strictNames = ["LENIENT", "LEGACY_STRICT", "STRICT"];
		var strictStatics = {};
		ctx.regClass("com/google/gson/Strictness", { superName: "java/lang/Enum", statics: strictStatics });
		for (var stri = 0; stri < strictNames.length; stri++) {
			var stro = ctx.makeObj("com/google/gson/Strictness", { _enumName: strictNames[stri], _ordinal: stri });
			strictStatics[strictNames[stri]] = stro;
			ctx.setStaticField("com/google/gson/Strictness", strictNames[stri], stro);
		}

		var fnpNames = ["IDENTITY", "UPPER_CAMEL_CASE", "UPPER_CAMEL_CASE_WITH_SPACES", "UPPER_CASE_WITH_UNDERSCORES", "LOWER_CASE_WITH_UNDERSCORES", "LOWER_CASE_WITH_DASHES", "LOWER_CASE_WITH_DOTS"];
		var fnpStatics = {};
		ctx.regClass("com/google/gson/FieldNamingPolicy", { superName: "java/lang/Enum", statics: fnpStatics });
		for (var fnpi = 0; fnpi < fnpNames.length; fnpi++) {
			var fnpObj = ctx.makeObj("com/google/gson/FieldNamingPolicy", { _enumName: fnpNames[fnpi], _ordinal: fnpi });
			fnpStatics[fnpNames[fnpi]] = fnpObj;
			ctx.setStaticField("com/google/gson/FieldNamingPolicy", fnpNames[fnpi], fnpObj);
		}
		ctx.regClass("com/google/gson/stream/JsonWriter", {
			interfaces: ["java/io/Closeable", "java/io/Flushable"],
			methods: {
				"<init>": function (w) { this._writer = w; this._indent = ""; },
				"<init>(Ljava/io/Writer;)V": function (w) { this._writer = w; this._indent = ""; },
				setIndent: function (s) { this._indent = toJsStr(s || ""); },
				"setIndent(Ljava/lang/String;)V": function (s) { this._indent = toJsStr(s || ""); },
				setLenient: NOOP_FN, setSerializeNulls: NOOP_FN, setHtmlSafe: NOOP_FN,
				flush: function () { if (this._writer && typeof this._writer.flush === "function") { this._writer.flush(); } },
				close: function () { if (this._writer && typeof this._writer.close === "function") { this._writer.close(); } }
			}
		});
		ctx.regClass("com/google/gson/stream/JsonReader", {
			interfaces: ["java/io/Closeable"],
			methods: {
				"<init>": function (r) { this._reader = r; },
				"<init>(Ljava/io/Reader;)V": function (r) { this._reader = r; },
				setLenient: NOOP_FN,
				close: function () { if (this._reader && typeof this._reader.close === "function") { this._reader.close(); } }
			}
		});
		ctx.regClass("com/google/gson/TypeAdapter", {
			methods: {
				"<init>": NOOP_FN,
				nullSafe: RET_THIS,
				toJson: function (v) { return JSON.stringify(javaObjToJsData(v, false, [])); },
				toJsonTree: function (v) { return jsToJsonElement(javaObjToJsData(v, false, [])); },
				fromJson: RET_NULL,
				fromJsonTree: RET_NULL,
				write: NOOP_FN,
				read: RET_NULL
			}
		});
		ctx.regClass("com/google/gson/TypeAdapterFactory", { isInterface: true });
		ctx.regClass("com/google/gson/reflect/TypeToken", {
			methods: {
				"<init>": function (t) { this._type = t || null; },
				getType: function () { return this._type; },
				getRawType: function () { return this._type || (rt && rt.getClassObject ? rt.getClassObject("java/lang/Object") : null); }
			},
			staticMethods: {
				get: function (t) { return ctx.makeObj("com/google/gson/reflect/TypeToken", { _type: t }); },
				getParameterized: function (raw) { return ctx.makeObj("com/google/gson/reflect/TypeToken", { _type: raw }); },
				getArray: function (comp) { return ctx.makeObj("com/google/gson/reflect/TypeToken", { _type: comp }); }
			}
		});

		function collectIterable(src) {
			if (!src) { return []; }
			if (Array.isArray(src)) { return src.slice(); }
			if (Array.isArray(src._arr)) { return src._arr.slice(); }
			if (Array.isArray(src._items)) { return src._items.slice(); }
			if (Array.isArray(src.data)) { return src.data.slice(); }
			if (rt && typeof rt.invokeInterface === "function") {
				try {
					var it = rt.invokeInterface(src, "java/lang/Iterable", "iterator", "()Ljava/util/Iterator;", []);
					var out = [];
					while (it && toBool(rt.invokeInterface(it, "java/util/Iterator", "hasNext", "()Z", []))) {
						out.push(rt.invokeInterface(it, "java/util/Iterator", "next", "()Ljava/lang/Object;", []));
					}
					return out;
				} catch (e) {}
			}
			return [];
		}
		function makeGuavaSet(clsName, src) {
			var s = ctx.makeObj(clsName || "java/util/HashSet", { _arr: [] });
			var items = collectIterable(src);
			var setDef = ctx.nativeDefs["java/util/HashSet"];
			for (var i = 0; i < items.length; i++) {
				if (setDef && setDef.methods && setDef.methods.add) { setDef.methods.add.call(s, items[i]); }
				else { s._arr.push(items[i]); }
			}
			return s;
		}
		function makeGuavaList(clsName, src) {
			return ctx.makeObj(clsName || "java/util/ArrayList", { _arr: collectIterable(src) });
		}
		var guavaSetsStatics = {};
		addOverloads(guavaSetsStatics, function (arg) {
			return makeGuavaSet("java/util/HashSet", arguments.length > 0 ? arg : null);
		}, ["newHashSet", "newHashSet()Ljava/util/HashSet;", "newHashSet(Ljava/lang/Iterable;)Ljava/util/HashSet;", "newHashSet([Ljava/lang/Object;)Ljava/util/HashSet;"]);
		addOverloads(guavaSetsStatics, function (arg) {
			return makeGuavaSet("java/util/LinkedHashSet", arguments.length > 0 ? arg : null);
		}, ["newLinkedHashSet", "newLinkedHashSet()Ljava/util/LinkedHashSet;", "newLinkedHashSet(Ljava/lang/Iterable;)Ljava/util/LinkedHashSet;"]);
		addOverloads(guavaSetsStatics, function () {
			return ctx.makeObj("java/util/HashSet", { _arr: [] });
		}, ["newHashSetWithExpectedSize", "newLinkedHashSetWithExpectedSize", "newConcurrentHashSet", "newIdentityHashSet", "newTreeSet"]);
		ctx.regClass("com/google/common/collect/Sets", { staticMethods: guavaSetsStatics });

		var guavaListsStatics = {};
		addOverloads(guavaListsStatics, function (arg) {
			return makeGuavaList("java/util/ArrayList", arguments.length > 0 ? arg : null);
		}, ["newArrayList", "newArrayList()Ljava/util/ArrayList;", "newArrayList(Ljava/lang/Iterable;)Ljava/util/ArrayList;", "newArrayList([Ljava/lang/Object;)Ljava/util/ArrayList;"]);
		addOverloads(guavaListsStatics, function () { return ctx.makeObj("java/util/ArrayList", { _arr: [] }); },
			["newArrayListWithCapacity", "newArrayListWithExpectedSize", "newLinkedList", "newCopyOnWriteArrayList"]);
		ctx.regClass("com/google/common/collect/Lists", { staticMethods: guavaListsStatics });

		var guavaMapsStatics = {};
		addOverloads(guavaMapsStatics, function (arg) {
			var m = ctx.makeObj("java/util/HashMap", { _entries: [] });
			if (arg && arg._entries) { var md = ctx.nativeDefs["java/util/HashMap"]; if (md && md.methods.putAll) { md.methods.putAll.call(m, arg); } }
			return m;
		}, ["newHashMap", "newHashMap()Ljava/util/HashMap;", "newHashMap(Ljava/util/Map;)Ljava/util/HashMap;", "newHashMapWithExpectedSize"]);
		addOverloads(guavaMapsStatics, function (arg) {
			var m = ctx.makeObj("java/util/LinkedHashMap", { _entries: [] });
			if (arg && arg._entries) { var md = ctx.nativeDefs["java/util/LinkedHashMap"]; if (md && md.methods.putAll) { md.methods.putAll.call(m, arg); } }
			return m;
		}, ["newLinkedHashMap", "newLinkedHashMap()Ljava/util/LinkedHashMap;", "newLinkedHashMap(Ljava/util/Map;)Ljava/util/LinkedHashMap;", "newLinkedHashMapWithExpectedSize"]);
		addOverloads(guavaMapsStatics, function () { return ctx.makeObj("java/util/concurrent/ConcurrentHashMap", { _entries: [] }); }, ["newConcurrentMap"]);
		addOverloads(guavaMapsStatics, function () { return ctx.makeObj("java/util/EnumMap", { _entries: [] }); }, ["newEnumMap"]);
		addOverloads(guavaMapsStatics, function () { return ctx.makeObj("java/util/IdentityHashMap", { _entries: [] }); }, ["newIdentityHashMap"]);
		addOverloads(guavaMapsStatics, function () { return ctx.makeObj("java/util/TreeMap", { _entries: [] }); }, ["newTreeMap", "newTreeMap()Ljava/util/TreeMap;"]);
		ctx.regClass("com/google/common/collect/Maps", { staticMethods: guavaMapsStatics });

		var immListStatics = {
			of: function () { return makeGuavaList("com/google/common/collect/ImmutableList", Array.prototype.slice.call(arguments)); },
			copyOf: function (c) { return makeGuavaList("com/google/common/collect/ImmutableList", c); },
			builder: function () { return ctx.makeObj("com/google/common/collect/ImmutableList$Builder", { _arr: [] }); },
			toImmutableList: function () { return ctx.makeObj("java/util/stream/Collector", { _collect: function (a) { return makeGuavaList("com/google/common/collect/ImmutableList", a); } }); }
		};
		ctx.regClass("com/google/common/collect/ImmutableList$Builder", {
			methods: {
				add: function (v) { if (!this._arr) { this._arr = []; } if (Array.isArray(v)) { for (var i = 0; i < v.length; i++) { this._arr.push(v[i]); } } else { this._arr.push(v); } return this; },
				addAll: function (c) { var items = collectIterable(c); if (!this._arr) { this._arr = []; } for (var i = 0; i < items.length; i++) { this._arr.push(items[i]); } return this; },
				build: function () { return makeGuavaList("com/google/common/collect/ImmutableList", this._arr || []); }
			}
		});
		ctx.regClass("com/google/common/collect/ImmutableList", { superName: "java/util/ArrayList", interfaces: ["java/util/List"], staticMethods: immListStatics });

		var immSetStatics = {
			of: function () { return makeGuavaSet("com/google/common/collect/ImmutableSet", Array.prototype.slice.call(arguments)); },
			copyOf: function (c) { return makeGuavaSet("com/google/common/collect/ImmutableSet", c); },
			builder: function () { return ctx.makeObj("com/google/common/collect/ImmutableSet$Builder", { _arr: [] }); },
			toImmutableSet: function () { return ctx.makeObj("java/util/stream/Collector", { _collect: function (a) { return makeGuavaSet("com/google/common/collect/ImmutableSet", a); } }); }
		};
		ctx.regClass("com/google/common/collect/ImmutableSet$Builder", {
			methods: {
				add: function (v) { if (!this._arr) { this._arr = []; } this._arr.push(v); return this; },
				addAll: function (c) { var items = collectIterable(c); if (!this._arr) { this._arr = []; } for (var i = 0; i < items.length; i++) { this._arr.push(items[i]); } return this; },
				build: function () { return makeGuavaSet("com/google/common/collect/ImmutableSet", this._arr || []); }
			}
		});
		ctx.regClass("com/google/common/collect/ImmutableSet", { superName: "java/util/LinkedHashSet", interfaces: ["java/util/Set"], staticMethods: immSetStatics });

		var immMapStatics = {
			of: function () {
				var m = ctx.makeObj("com/google/common/collect/ImmutableMap", { _entries: [] });
				var md = ctx.nativeDefs["java/util/LinkedHashMap"];
				for (var i = 0; i + 1 < arguments.length; i += 2) { md.methods.put.call(m, arguments[i], arguments[i + 1]); }
				return m;
			},
			copyOf: function (other) {
				var m = ctx.makeObj("com/google/common/collect/ImmutableMap", { _entries: [] });
				var md = ctx.nativeDefs["java/util/LinkedHashMap"];
				if (other && md && md.methods.putAll) { md.methods.putAll.call(m, other); }
				return m;
			},
			builder: function () { return ctx.makeObj("com/google/common/collect/ImmutableMap$Builder", { _entries: [] }); }
		};
		ctx.regClass("com/google/common/collect/ImmutableMap$Builder", {
			methods: {
				put: function (k, v) { if (!this._entries) { this._entries = []; } this._entries.push([k, v]); return this; },
				putAll: function (other) { if (other && other._entries) { if (!this._entries) { this._entries = []; } for (var i = 0; i < other._entries.length; i++) { this._entries.push(other._entries[i]); } } return this; },
				build: function () { return ctx.makeObj("com/google/common/collect/ImmutableMap", { _entries: (this._entries || []).slice() }); },
				buildOrThrow: function () { return this.build(); }
			}
		});
		ctx.regClass("com/google/common/collect/ImmutableMap", { superName: "java/util/LinkedHashMap", interfaces: ["java/util/Map"], staticMethods: immMapStatics });

		var mmMapM = ctx.nativeDefs["java/util/LinkedHashMap"].methods;
		var mmSetM = ctx.nativeDefs["java/util/LinkedHashSet"].methods;
		function mmMapEntries(m) { return Array.isArray(m._entries) ? m._entries : (m._entries = []); }
		function mmEntryKey(e) { return Array.isArray(e) ? e[0] : e._key; }
		function mmEntryVal(e) { return Array.isArray(e) ? e[1] : e._val; }
		function mmBackingMap(o) {
			if (o._map && typeof o._map === "object") { return o._map; }
			var m = ctx.makeObj("java/util/LinkedHashMap", { _entries: [] });
			o._map = m;
			return m;
		}
		function mmMapGet(m, k) {
			if (Array.isArray(m._entries)) { return mmMapM.get.call(m, k); }
			return rt.invokeInterface(m, "java/util/Map", "get", "(Ljava/lang/Object;)Ljava/lang/Object;", [k]);
		}
		function mmMapPut(m, k, v) {
			if (Array.isArray(m._entries)) { return mmMapM.put.call(m, k, v); }
			return rt.invokeInterface(m, "java/util/Map", "put", "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;", [k, v]);
		}
		function mmMapRemove(m, k) {
			if (Array.isArray(m._entries)) { return mmMapM.remove.call(m, k); }
			return rt.invokeInterface(m, "java/util/Map", "remove", "(Ljava/lang/Object;)Ljava/lang/Object;", [k]);
		}
		function mmMapClear(m) {
			if (Array.isArray(m._entries)) { mmMapM.clear.call(m); }
			else { rt.invokeInterface(m, "java/util/Map", "clear", "()V", EMPTY_ARGS); }
		}
		function mmCreateCol(self) {
			if (self._factory) {
				return invokeJavaCallback(rt, self._factory, "get", "()Ljava/lang/Object;", EMPTY_ARGS);
			}
			var a = [];
			var targetCls = self._isSetMultimap ? "java/util/LinkedHashSet" : "java/util/ArrayList";
			return ctx.makeObj(targetCls, { _arr: a, _items: a });
		}
		function mmColSize(col) {
			if (!col) { return 0; }
			if (Array.isArray(col._arr)) { return col._arr.length; }
			return toInt(rt.invokeInterface(col, "java/util/Collection", "size", "()I", EMPTY_ARGS));
		}
		function mmColAdd(self, col, v) {
			if (Array.isArray(col._arr)) {
				if (self._isSetMultimap || col.__cls === "java/util/LinkedHashSet" || col.__cls === "java/util/HashSet") {
					return !!mmSetM["add(Ljava/lang/Object;)Z"].call(col, v);
				}
				col._arr.push(v);
				return true;
			}
			return toBool(rt.invokeInterface(col, "java/util/Collection", "add", "(Ljava/lang/Object;)Z", [v]));
		}
		function mmColContains(self, col, v) {
			if (!col) { return false; }
			if (Array.isArray(col._arr)) {
				if (self._isSetMultimap || col.__cls === "java/util/LinkedHashSet" || col.__cls === "java/util/HashSet") {
					return !!mmSetM["contains(Ljava/lang/Object;)Z"].call(col, v);
				}
				var a = col._arr;
				for (var i = 0; i < a.length; i++) { if (javaEquals(rt, a[i], v)) { return true; } }
				return false;
			}
			return toBool(rt.invokeInterface(col, "java/util/Collection", "contains", "(Ljava/lang/Object;)Z", [v]));
		}
		function mmColRemove(self, col, v) {
			if (!col) { return false; }
			if (Array.isArray(col._arr)) {
				if (self._isSetMultimap || col.__cls === "java/util/LinkedHashSet" || col.__cls === "java/util/HashSet") {
					return !!mmSetM["remove(Ljava/lang/Object;)Z"].call(col, v);
				}
				var a = col._arr;
				for (var i = 0; i < a.length; i++) {
					if (javaEquals(rt, a[i], v)) { a.splice(i, 1); return true; }
				}
				return false;
			}
			return toBool(rt.invokeInterface(col, "java/util/Collection", "remove", "(Ljava/lang/Object;)Z", [v]));
		}
		function mmForEachEntry(m, fn) {
			if (Array.isArray(m._entries)) {
				var es = m._entries;
				for (var i = 0; i < es.length; i++) {
					if (fn(mmEntryKey(es[i]), mmEntryVal(es[i])) === false) { return; }
				}
				return;
			}
			var esSet = rt.invokeInterface(m, "java/util/Map", "entrySet", "()Ljava/util/Set;", EMPTY_ARGS);
			var items = collectIterable(esSet);
			for (var j = 0; j < items.length; j++) {
				var it = items[j];
				var k = it._key !== undefined ? it._key : rt.invokeInterface(it, "java/util/Map$Entry", "getKey", "()Ljava/lang/Object;", EMPTY_ARGS);
				var v = it._val !== undefined ? it._val : rt.invokeInterface(it, "java/util/Map$Entry", "getValue", "()Ljava/lang/Object;", EMPTY_ARGS);
				if (fn(k, v) === false) { return; }
			}
		}
		var multimapMethods = {};
		addOverloads(multimapMethods, function (k, v) {
			var m = mmBackingMap(this);
			var col = mmMapGet(m, k);
			if (!col) {
				col = mmCreateCol(this);
				mmMapPut(m, k, col);
			}
			return mmColAdd(this, col, v);
		}, ["put", "put(Ljava/lang/Object;Ljava/lang/Object;)Z"]);
		addOverloads(multimapMethods, function (k, vals) {
			var self = this;
			if (arguments.length === 1 && k) {
				var changedAny = false;
				var srcMap = k._map || (typeof k.asMap === "function" ? k.asMap() : null);
				if (srcMap) {
					mmForEachEntry(srcMap, function (sk, sv) {
						if (multimapMethods.putAll.call(self, sk, sv)) { changedAny = true; }
					});
				}
				return changedAny;
			}
			var items = collectIterable(vals), changed = false;
			if (items.length > 0) {
				var m = mmBackingMap(this);
				var col = mmMapGet(m, k);
				if (!col) {
					col = mmCreateCol(this);
					mmMapPut(m, k, col);
				}
				for (var j = 0; j < items.length; j++) {
					if (mmColAdd(this, col, items[j])) { changed = true; }
				}
			}
			return changed;
		}, ["putAll", "putAll(Ljava/lang/Object;Ljava/lang/Iterable;)Z", "putAll(Lcom/google/common/collect/Multimap;)Z"]);
		addOverloads(multimapMethods, function (k) {
			var m = mmBackingMap(this);
			var col = mmMapGet(m, k);
			if (!col) {
				col = mmCreateCol(this);
				mmMapPut(m, k, col);
			}
			return col;
		}, ["get", "get(Ljava/lang/Object;)Ljava/util/Collection;", "get(Ljava/lang/Object;)Ljava/util/List;", "get(Ljava/lang/Object;)Ljava/util/Set;"]);
		addOverloads(multimapMethods, function (k) {
			var col = mmMapGet(mmBackingMap(this), k);
			return col != null && mmColSize(col) > 0;
		}, ["containsKey", "containsKey(Ljava/lang/Object;)Z"]);
		addOverloads(multimapMethods, function (k, v) {
			var col = mmMapGet(mmBackingMap(this), k);
			return mmColContains(this, col, v);
		}, ["containsEntry", "containsEntry(Ljava/lang/Object;Ljava/lang/Object;)Z"]);
		addOverloads(multimapMethods, function (v) {
			var self = this, found = false;
			mmForEachEntry(mmBackingMap(this), function (_k, col) {
				if (mmColContains(self, col, v)) { found = true; return false; }
			});
			return found;
		}, ["containsValue", "containsValue(Ljava/lang/Object;)Z"]);
		addOverloads(multimapMethods, function (k, v) {
			var m = mmBackingMap(this);
			var col = mmMapGet(m, k);
			if (!col) { return false; }
			var removed = mmColRemove(this, col, v);
			if (removed && mmColSize(col) === 0) { mmMapRemove(m, k); }
			return removed;
		}, ["remove", "remove(Ljava/lang/Object;Ljava/lang/Object;)Z"]);
		addOverloads(multimapMethods, function (k) {
			var col = mmMapRemove(mmBackingMap(this), k);
			return col || mmCreateCol(this);
		}, ["removeAll", "removeAll(Ljava/lang/Object;)Ljava/util/Collection;", "removeAll(Ljava/lang/Object;)Ljava/util/List;", "removeAll(Ljava/lang/Object;)Ljava/util/Set;"]);
		addOverloads(multimapMethods, function () { mmMapClear(mmBackingMap(this)); }, ["clear", "clear()V"]);
		addOverloads(multimapMethods, function () {
			var n = 0;
			mmForEachEntry(mmBackingMap(this), function (_k, col) { n += mmColSize(col); });
			return n;
		}, ["size", "size()I"]);
		addOverloads(multimapMethods, function () {
			var empty = true;
			mmForEachEntry(mmBackingMap(this), function (_k, col) {
				if (mmColSize(col) > 0) { empty = false; return false; }
			});
			return empty;
		}, ["isEmpty", "isEmpty()Z"]);
		addOverloads(multimapMethods, function () {
			var ks = [];
			mmForEachEntry(mmBackingMap(this), function (k, col) {
				if (mmColSize(col) > 0) { ks.push(k); }
			});
			return ctx.makeObj("java/util/LinkedHashSet", { _arr: ks, _items: ks });
		}, ["keySet", "keySet()Ljava/util/Set;"]);
		addOverloads(multimapMethods, function () {
			var vs = [];
			mmForEachEntry(mmBackingMap(this), function (_k, col) {
				var items = Array.isArray(col._arr) ? col._arr : collectIterable(col);
				for (var j = 0; j < items.length; j++) { vs.push(items[j]); }
			});
			return makeJavaList(ctx, vs);
		}, ["values", "values()Ljava/util/Collection;"]);
		addOverloads(multimapMethods, function () {
			var m = mmBackingMap(this);
			if (Array.isArray(m._entries)) {
				var es = m._entries, hasEmpty = false;
				for (var i = 0; i < es.length; i++) {
					if (mmColSize(mmEntryVal(es[i])) === 0) { hasEmpty = true; break; }
				}
				if (!hasEmpty) { return m; }
			}
			var out = [];
			mmForEachEntry(m, function (k, col) {
				if (mmColSize(col) > 0) { out.push([k, col]); }
			});
			return ctx.makeObj("java/util/LinkedHashMap", { _entries: out });
		}, ["asMap", "asMap()Ljava/util/Map;"]);
		ctx.regClass("com/google/common/collect/Multimap", { isInterface: true, methods: multimapMethods });
		ctx.regClass("com/google/common/collect/ListMultimap", { isInterface: true, interfaces: ["com/google/common/collect/Multimap"], methods: multimapMethods });
		ctx.regClass("com/google/common/collect/SetMultimap", { isInterface: true, interfaces: ["com/google/common/collect/Multimap"], methods: multimapMethods });
		function makeMmFactory(clsName, isSet) {
			var fn = function (arg) {
				var obj = ctx.makeObj(clsName, { _map: ctx.makeObj("java/util/LinkedHashMap", { _entries: [] }), _isSetMultimap: !!isSet });
				if (arguments.length === 1 && arg && typeof arg === "object") { multimapMethods.putAll.call(obj, arg); }
				return obj;
			};
			var s = {};
			addOverloads(s, fn, ["create", "create()L" + clsName + ";", "create(II)L" + clsName + ";", "create(Lcom/google/common/collect/Multimap;)L" + clsName + ";"]);
			return s;
		}
		ctx.regClass("com/google/common/collect/ArrayListMultimap", { interfaces: ["com/google/common/collect/ListMultimap"], methods: multimapMethods, staticMethods: makeMmFactory("com/google/common/collect/ArrayListMultimap", false) });
		ctx.regClass("com/google/common/collect/LinkedListMultimap", { interfaces: ["com/google/common/collect/ListMultimap"], methods: multimapMethods, staticMethods: makeMmFactory("com/google/common/collect/LinkedListMultimap", false) });
		ctx.regClass("com/google/common/collect/HashMultimap", { interfaces: ["com/google/common/collect/SetMultimap"], methods: multimapMethods, staticMethods: makeMmFactory("com/google/common/collect/HashMultimap", true) });
		ctx.regClass("com/google/common/collect/BiMap", { isInterface: true, interfaces: ["java/util/Map"] });
		ctx.regClass("com/google/common/collect/HashBiMap", {
			superName: "java/util/HashMap", interfaces: ["com/google/common/collect/BiMap"],
			staticMethods: { create: function () { return ctx.makeObj("com/google/common/collect/HashBiMap", { _entries: [] }); } }
		});
		ctx.regClass("com/google/common/collect/MapMaker", {
			methods: {
				"<init>": NOOP_FN,
				weakKeys: RET_THIS, weakValues: RET_THIS,
				concurrencyLevel: RET_THIS, initialCapacity: RET_THIS,
				makeMap: function () { return ctx.makeObj("java/util/concurrent/ConcurrentHashMap", { _entries: [] }); }
			}
		});
		function tblRowsMap(o) {
			if (o._rows && typeof o._rows === "object" && !Array.isArray(o._rows)) { return o._rows; }
			var m = ctx.makeObj("java/util/LinkedHashMap", { _entries: [] });
			if (Array.isArray(o._rows)) {
				for (var i = 0; i < o._rows.length; i++) {
					mmMapM.put.call(m, o._rows[i][0], o._rows[i][1]);
				}
			}
			o._rows = m;
			return m;
		}
		var tableMethods = {};
		addOverloads(tableMethods, function (r, c, v) {
			var rows = tblRowsMap(this);
			var colMap = mmMapM.get.call(rows, r);
			if (!colMap) {
				colMap = ctx.makeObj("java/util/LinkedHashMap", { _entries: [] });
				mmMapM.put.call(rows, r, colMap);
			}
			return mmMapM.put.call(colMap, c, v);
		}, ["put", "put(Ljava/lang/Object;Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;"]);
		addOverloads(tableMethods, function (r, c) {
			var colMap = mmMapM.get.call(tblRowsMap(this), r);
			return colMap ? mmMapM.get.call(colMap, c) : null;
		}, ["get", "get(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;"]);
		addOverloads(tableMethods, function (r, c) {
			var colMap = mmMapM.get.call(tblRowsMap(this), r);
			return !!(colMap && mmMapM.containsKey.call(colMap, c));
		}, ["contains", "contains(Ljava/lang/Object;Ljava/lang/Object;)Z"]);
		addOverloads(tableMethods, function (r) {
			var colMap = mmMapM.get.call(tblRowsMap(this), r);
			return !!(colMap && mmMapEntries(colMap).length > 0);
		}, ["containsRow", "containsRow(Ljava/lang/Object;)Z"]);
		addOverloads(tableMethods, function (c) {
			var es = mmMapEntries(tblRowsMap(this));
			for (var i = 0; i < es.length; i++) {
				if (mmMapM.containsKey.call(mmEntryVal(es[i]), c)) { return true; }
			}
			return false;
		}, ["containsColumn", "containsColumn(Ljava/lang/Object;)Z"]);
		addOverloads(tableMethods, function (r, c) {
			var rows = tblRowsMap(this);
			var colMap = mmMapM.get.call(rows, r);
			if (!colMap) { return null; }
			var old = mmMapM.remove.call(colMap, c);
			if (mmMapEntries(colMap).length === 0) { mmMapM.remove.call(rows, r); }
			return old;
		}, ["remove", "remove(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;"]);
		addOverloads(tableMethods, function (r) {
			var rows = tblRowsMap(this);
			var colMap = mmMapM.get.call(rows, r);
			if (!colMap) {
				colMap = ctx.makeObj("java/util/LinkedHashMap", { _entries: [] });
				mmMapM.put.call(rows, r, colMap);
			}
			return colMap;
		}, ["row", "row(Ljava/lang/Object;)Ljava/util/Map;"]);
		addOverloads(tableMethods, function () {
			var rows = tblRowsMap(this);
			var es = mmMapEntries(rows), hasEmpty = false;
			for (var i = 0; i < es.length; i++) {
				if (mmMapEntries(mmEntryVal(es[i])).length === 0) { hasEmpty = true; break; }
			}
			if (!hasEmpty) { return rows; }
			var out = ctx.makeObj("java/util/LinkedHashMap", { _entries: [] });
			for (var j = 0; j < es.length; j++) {
				var rm = mmEntryVal(es[j]);
				if (mmMapEntries(rm).length > 0) { mmMapM.put.call(out, mmEntryKey(es[j]), rm); }
			}
			return out;
		}, ["rowMap", "rowMap()Ljava/util/Map;"]);
		addOverloads(tableMethods, function () {
			var ks = [], es = mmMapEntries(tblRowsMap(this));
			for (var i = 0; i < es.length; i++) {
				if (mmMapEntries(mmEntryVal(es[i])).length > 0) { ks.push(mmEntryKey(es[i])); }
			}
			return ctx.makeObj("java/util/LinkedHashSet", { _arr: ks, _items: ks });
		}, ["rowKeySet", "rowKeySet()Ljava/util/Set;"]);
		addOverloads(tableMethods, function () {
			var vs = [], es = mmMapEntries(tblRowsMap(this));
			for (var i = 0; i < es.length; i++) {
				var ces = mmMapEntries(mmEntryVal(es[i]));
				for (var j = 0; j < ces.length; j++) { vs.push(mmEntryVal(ces[j])); }
			}
			return makeJavaList(ctx, vs);
		}, ["values", "values()Ljava/util/Collection;"]);
		addOverloads(tableMethods, function () { mmMapM.clear.call(tblRowsMap(this)); }, ["clear", "clear()V"]);
		addOverloads(tableMethods, function () {
			var n = 0, es = mmMapEntries(tblRowsMap(this));
			for (var i = 0; i < es.length; i++) { n += mmMapEntries(mmEntryVal(es[i])).length; }
			return n;
		}, ["size", "size()I"]);
		addOverloads(tableMethods, function () {
			var es = mmMapEntries(tblRowsMap(this));
			for (var i = 0; i < es.length; i++) {
				if (mmMapEntries(mmEntryVal(es[i])).length > 0) { return false; }
			}
			return true;
		}, ["isEmpty", "isEmpty()Z"]);
		ctx.regClass("com/google/common/collect/Table", { isInterface: true, methods: tableMethods });
		var hbtStatics = {};
		addOverloads(hbtStatics, function () {
			return ctx.makeObj("com/google/common/collect/HashBasedTable", { _rows: ctx.makeObj("java/util/LinkedHashMap", { _entries: [] }) });
		}, ["create", "create()Lcom/google/common/collect/HashBasedTable;", "create(II)Lcom/google/common/collect/HashBasedTable;"]);
		ctx.regClass("com/google/common/collect/HashBasedTable", {
			interfaces: ["com/google/common/collect/Table"],
			methods: tableMethods,
			staticMethods: hbtStatics
		});
		ctx.regClass("com/google/common/collect/Tables", {
			staticMethods: {
				newCustomTable: function () { return ctx.makeObj("com/google/common/collect/HashBasedTable", { _rows: ctx.makeObj("java/util/LinkedHashMap", { _entries: [] }) }); },
				unmodifiableTable: function (t) { return t || ctx.makeObj("com/google/common/collect/HashBasedTable", { _rows: ctx.makeObj("java/util/LinkedHashMap", { _entries: [] }) }); },
				synchronizedTable: function (t) { return t || ctx.makeObj("com/google/common/collect/HashBasedTable", { _rows: ctx.makeObj("java/util/LinkedHashMap", { _entries: [] }) }); }
			}
		});
		ctx.regClass("org/apache/commons/lang3/StringUtils", {
			staticMethods: {
				isEmpty: function (s) { return s == null || toJsStr(s).length === 0; },
				isNotEmpty: function (s) { return s != null && toJsStr(s).length > 0; },
				isBlank: function (s) { return s == null || toJsStr(s).trim().length === 0; },
				isNotBlank: function (s) { return s != null && toJsStr(s).trim().length > 0; },
				capitalize: function (s) { var v = toJsStr(s); return v ? (v.charAt(0).toUpperCase() + v.slice(1)) : v; },
				uncapitalize: function (s) { var v = toJsStr(s); return v ? (v.charAt(0).toLowerCase() + v.slice(1)) : v; },
				trim: function (s) { return s == null ? null : toJsStr(s).trim(); },
				trimToEmpty: function (s) { return s == null ? "" : toJsStr(s).trim(); },
				replace: function (t, s, r) { return t == null ? null : toJsStr(t).split(toJsStr(s)).join(toJsStr(r)); },
				join: function (items, sep) {
					var arr = collectIterable(items);
					var sp = arguments.length >= 2 && sep != null ? toJsStr(sep) : "";
					return arr.map(function (x) { return x == null ? "" : javaToString(rt, x); }).join(sp);
				},
				split: function (s, sep) {
					if (s == null) { return null; }
					var parts = sep != null ? toJsStr(s).split(toJsStr(sep)) : toJsStr(s).trim().split(/\s+/);
					return makeObjectArray(rt, "Ljava/lang/String;", parts.filter(function (x) { return x.length > 0; }));
				},
				equals: function (a, b) { return (a == null && b == null) || (a != null && b != null && toJsStr(a) === toJsStr(b)); },
				equalsIgnoreCase: function (a, b) { return (a == null && b == null) || (a != null && b != null && toJsStr(a).toLowerCase() === toJsStr(b).toLowerCase()); },
				contains: function (a, b) { return a != null && b != null && toJsStr(a).indexOf(toJsStr(b)) >= 0; },
				substringBefore: function (s, sep) { if (s == null) { return null; } var str = toJsStr(s), i = str.indexOf(toJsStr(sep)); return i < 0 ? str : str.slice(0, i); },
				substringAfter: function (s, sep) { if (s == null) { return null; } var str = toJsStr(s), sp = toJsStr(sep), i = str.indexOf(sp); return i < 0 ? "" : str.slice(i + sp.length); },
				repeat: function (s, n) { return s == null ? null : toJsStr(s).repeat(Math.max(0, toInt(n))); }
			}
		});

		// FastUtil common collections (Balm, Jade, Continuity, Lithium, Xaero, etc.)
		var fastMapClasses = [
			"it/unimi/dsi/fastutil/objects/Object2ObjectMap",
			"it/unimi/dsi/fastutil/objects/Object2ObjectOpenHashMap",
			"it/unimi/dsi/fastutil/objects/Object2ObjectLinkedOpenHashMap",
			"it/unimi/dsi/fastutil/objects/Reference2ReferenceMap",
			"it/unimi/dsi/fastutil/objects/Reference2ReferenceOpenHashMap",
			"it/unimi/dsi/fastutil/objects/Reference2ObjectOpenHashMap",
			"it/unimi/dsi/fastutil/objects/Object2IntMap",
			"it/unimi/dsi/fastutil/objects/Object2IntOpenHashMap",
			"it/unimi/dsi/fastutil/objects/Reference2IntOpenHashMap",
			"it/unimi/dsi/fastutil/objects/Object2BooleanOpenHashMap",
			"it/unimi/dsi/fastutil/objects/Object2FloatOpenHashMap",
			"it/unimi/dsi/fastutil/objects/Object2DoubleOpenHashMap",
			"it/unimi/dsi/fastutil/ints/Int2ObjectMap",
			"it/unimi/dsi/fastutil/ints/Int2ObjectOpenHashMap",
			"it/unimi/dsi/fastutil/ints/Int2IntOpenHashMap",
			"it/unimi/dsi/fastutil/ints/Int2BooleanOpenHashMap",
			"it/unimi/dsi/fastutil/longs/Long2ObjectMap",
			"it/unimi/dsi/fastutil/longs/Long2ObjectOpenHashMap",
			"it/unimi/dsi/fastutil/longs/Long2IntOpenHashMap",
			"it/unimi/dsi/fastutil/longs/Long2LongOpenHashMap"
		];
		var fuMapExtra = {
			defaultReturnValue: function (v) { if (arguments.length >= 1) { this._defRet = v; } return this._defRet !== undefined ? this._defRet : 0; },
			getInt: function (k) { var v = ctx.nativeDefs["java/util/HashMap"].methods.get.call(this, k); return v != null ? toInt(v) : (this._defRet !== undefined ? toInt(this._defRet) : 0); },
			getOrDefault: function (k, d) { var v = ctx.nativeDefs["java/util/HashMap"].methods.get.call(this, k); return v != null ? v : d; },
			getBoolean: function (k) { var v = ctx.nativeDefs["java/util/HashMap"].methods.get.call(this, k); return v != null ? toBool(v) : false; },
			getFloat: function (k) { var v = ctx.nativeDefs["java/util/HashMap"].methods.get.call(this, k); return v != null ? Math.fround(toNum(v)) : 0; },
			getDouble: function (k) { var v = ctx.nativeDefs["java/util/HashMap"].methods.get.call(this, k); return v != null ? toNum(v) : 0; },
			object2ObjectEntrySet: function () { return ctx.nativeDefs["java/util/HashMap"].methods.entrySet.call(this); },
			int2ObjectEntrySet: function () { return ctx.nativeDefs["java/util/HashMap"].methods.entrySet.call(this); },
			reference2ReferenceEntrySet: function () { return ctx.nativeDefs["java/util/HashMap"].methods.entrySet.call(this); },
			fastEntrySet: function () { return ctx.nativeDefs["java/util/HashMap"].methods.entrySet.call(this); }
		};
		for (var fmi = 0; fmi < fastMapClasses.length; fmi++) {
			var fmc = fastMapClasses[fmi];
			var isFuIface = /Map$/.test(fmc) && fmc.indexOf("HashMap") < 0;
			ctx.regClass(fmc, { superName: isFuIface ? "java/lang/Object" : "java/util/LinkedHashMap", isInterface: isFuIface, interfaces: ["java/util/Map"], methods: fuMapExtra });
		}
		var fastSetClasses = [
			"it/unimi/dsi/fastutil/objects/ObjectOpenHashSet",
			"it/unimi/dsi/fastutil/objects/ObjectLinkedOpenHashSet",
			"it/unimi/dsi/fastutil/objects/ReferenceOpenHashSet",
			"it/unimi/dsi/fastutil/ints/IntOpenHashSet",
			"it/unimi/dsi/fastutil/longs/LongOpenHashSet"
		];
		for (var fsi = 0; fsi < fastSetClasses.length; fsi++) {
			ctx.regClass(fastSetClasses[fsi], { superName: "java/util/LinkedHashSet", interfaces: ["java/util/Set"] });
		}
		var fastListClasses = [
			"it/unimi/dsi/fastutil/objects/ObjectArrayList",
			"it/unimi/dsi/fastutil/ints/IntArrayList",
			"it/unimi/dsi/fastutil/longs/LongArrayList",
			"it/unimi/dsi/fastutil/floats/FloatArrayList",
			"it/unimi/dsi/fastutil/doubles/DoubleArrayList"
		];
		for (var fli = 0; fli < fastListClasses.length; fli++) {
			(function (flc) {
				ctx.regClass(flc, {
					superName: "java/util/ArrayList",
					interfaces: ["java/util/List"],
					methods: {
						getInt: function (i) { return toInt(ctx.nativeDefs["java/util/ArrayList"].methods.get.call(this, i)); },
						getLong: function (i) { return makeLong(ctx, ctx.nativeDefs["java/util/ArrayList"].methods.get.call(this, i)); },
						getFloat: function (i) { return Math.fround(toNum(ctx.nativeDefs["java/util/ArrayList"].methods.get.call(this, i))); },
						getDouble: function (i) { return toNum(ctx.nativeDefs["java/util/ArrayList"].methods.get.call(this, i)); }
					},
					staticMethods: {
						of: function () { return makeGuavaList(flc, Array.prototype.slice.call(arguments)); }
					}
				});
			})(fastListClasses[fli]);
		}

		// Mojang DFU Lifecycle + RecordCodecBuilder + Products
		var stableLifecycle = null, expLifecycle = null;
		ctx.regClass("com/mojang/serialization/Lifecycle", {
			methods: {
				add: function (o) { return (this._kind === "experimental" || (o && o._kind === "experimental")) ? expLifecycle : stableLifecycle; },
				toString: function () { return this._kind || "stable"; }
			},
			staticMethods: {
				stable: function () { return stableLifecycle; },
				experimental: function () { return expLifecycle; },
				deprecated: function () { return expLifecycle; }
			}
		});
		stableLifecycle = ctx.makeObj("com/mojang/serialization/Lifecycle", { _kind: "stable" });
		expLifecycle = ctx.makeObj("com/mojang/serialization/Lifecycle", { _kind: "experimental" });

		// Compact Kotlin runtime hierarchy (fixes Zoomify, FzzyConfig, and Kotlin-compiled 26.3 Fabric mods)
		ctx.regClass("kotlin/Unit", { statics: { INSTANCE: null }, methods: { toString: function () { return "kotlin.Unit"; } } });
		var ktUnit = ctx.makeObj("kotlin/Unit", {});
		ctx.setStaticField("kotlin/Unit", "INSTANCE", ktUnit);
		ctx.regClass("kotlin/Pair", {
			methods: {
				"<init>": function (a, b) { this.first = a; this.second = b; },
				getFirst: function () { return this.first; }, getSecond: function () { return this.second; },
				component1: function () { return this.first; }, component2: function () { return this.second; },
				toString: function () { return "(" + javaToString(rt, this.first) + ", " + javaToString(rt, this.second) + ")"; }
			}
		});
		ctx.regClass("kotlin/Triple", {
			methods: {
				"<init>": function (a, b, c) { this.first = a; this.second = b; this.third = c; },
				getFirst: function () { return this.first; }, getSecond: function () { return this.second; }, getThird: function () { return this.third; }
			}
		});
		ctx.regClass("kotlin/Function", { isInterface: true });
		for (var kfi = 0; kfi <= 6; kfi++) {
			ctx.regClass("kotlin/jvm/functions/Function" + kfi, { isInterface: true, interfaces: ["kotlin/Function"] });
		}
		ctx.regClass("kotlin/jvm/internal/FunctionBase", { isInterface: true, interfaces: ["kotlin/Function"] });
		ctx.regClass("kotlin/reflect/KAnnotatedElement", { isInterface: true });
		ctx.regClass("kotlin/reflect/KCallable", { isInterface: true, interfaces: ["kotlin/reflect/KAnnotatedElement"] });
		ctx.regClass("kotlin/reflect/KFunction", { isInterface: true, interfaces: ["kotlin/reflect/KCallable", "kotlin/Function"] });
		ctx.regClass("kotlin/reflect/KProperty", { isInterface: true, interfaces: ["kotlin/reflect/KCallable"] });
		ctx.regClass("kotlin/reflect/KMutableProperty", { isInterface: true, interfaces: ["kotlin/reflect/KProperty"] });
		ctx.regClass("kotlin/reflect/KProperty0", { isInterface: true, interfaces: ["kotlin/reflect/KProperty", "kotlin/jvm/functions/Function0"] });
		ctx.regClass("kotlin/reflect/KMutableProperty0", { isInterface: true, interfaces: ["kotlin/reflect/KProperty0", "kotlin/reflect/KMutableProperty"] });
		ctx.regClass("kotlin/reflect/KProperty1", { isInterface: true, interfaces: ["kotlin/reflect/KProperty", "kotlin/jvm/functions/Function1"] });
		ctx.regClass("kotlin/reflect/KMutableProperty1", { isInterface: true, interfaces: ["kotlin/reflect/KProperty1", "kotlin/reflect/KMutableProperty"] });
		ctx.regClass("kotlin/reflect/KClass", {
			isInterface: true,
			methods: {
				getSimpleName: function () { return this._cls ? String(this._cls._internalName || "").split("/").pop() : "Object"; },
				getQualifiedName: function () { return this._cls ? String(this._cls._internalName || "").replace(/\//g, ".") : "java.lang.Object"; }
			}
		});
		ctx.regClass("kotlin/jvm/internal/ClassBasedDeclarationContainer", {
			isInterface: true,
			methods: { getJClass: function () { return this._cls || null; } }
		});
		ctx.regClass("kotlin/jvm/internal/Lambda", {
			interfaces: ["kotlin/jvm/internal/FunctionBase", "java/io/Serializable"],
			methods: { "<init>": function (arity) { this._arity = toInt(arity); }, getArity: function () { return this._arity | 0; } }
		});
		// java.security.AccessController & org.apache.commons.io.FileUtils
		ctx.regClass("java/security/PrivilegedAction", { isInterface: true });
		ctx.regClass("java/security/PrivilegedExceptionAction", { isInterface: true });
		ctx.regClass("java/security/AccessController", {
			staticMethods: {
				doPrivileged: function (action) {
					return action ? invokeJavaCallback(rt, action, "run", "()Ljava/lang/Object;", []) : null;
				}
			}
		});
		function fileObjPath(f) {
			if (!f) { return "/"; }
			if (typeof f === "string") { return normalizePath(f); }
			if (typeof f._path === "string") { return normalizePath(f._path); }
			if (typeof f.getPath === "function") { return normalizePath(toJsStr(f.getPath())); }
			return normalizePath(javaToString(rt, f));
		}
		var fileUtilsStatics = {
			readFileToString: function (file) {
				var p = fileObjPath(file);
				var s = VFS.readString(p);
				if (s === null) {
					throw rt.makeException("java/io/FileNotFoundException", "File not found: " + p);
				}
				return s;
			},
			write: function (file, data, encOrAppend, appendFlag) {
				var p = fileObjPath(file);
				var append = typeof encOrAppend === "boolean" ? encOrAppend : !!appendFlag;
				VFS.writeString(p, toJsStr(data == null ? "" : data), append);
			},
			writeStringToFile: function (file, data, encOrAppend, appendFlag) {
				var p = fileObjPath(file);
				var append = typeof encOrAppend === "boolean" ? encOrAppend : !!appendFlag;
				VFS.writeString(p, toJsStr(data == null ? "" : data), append);
			},
			readFileToByteArray: function (file) {
				var p = fileObjPath(file);
				var b = VFS.readBytes(p);
				if (b === null) { throw rt.makeException("java/io/FileNotFoundException", "File not found: " + p); }
				return makeByteArray(rt, b);
			},
			writeByteArrayToFile: function (file, bytes, append) {
				VFS.writeBytes(fileObjPath(file), bytes, !!append);
			},
			forceMkdir: function (dir) { VFS.mkdirs(fileObjPath(dir)); },
			deleteQuietly: function (file) { return VFS.deleteEntry(fileObjPath(file)); },
			deleteDirectory: function (dir) { VFS.deleteEntry(fileObjPath(dir)); },
			copyFile: function (src, dst) {
				var b = VFS.readBytes(fileObjPath(src));
				if (b !== null) { VFS.writeBytes(fileObjPath(dst), b, false); }
			}
		};
		ctx.regClass("org/apache/commons/io/FileUtils", { staticMethods: fileUtilsStatics });

		var callableRefMethods = {
			"<init>": NOOP_FN,
			getName: function () { return this.name || this._name || ""; },
			getSignature: function () { return this.signature || ""; },
			getOwner: function () { return this.owner || null; },
			getBoundReceiver: function () { return this.receiver !== undefined ? this.receiver : null; }
		};
		function initKotlinFuncRef(self, args) {
			self._arity = toInt(args[0]);
			if (args.length >= 6) {
				self.receiver = args[1]; self.owner = args[2]; self.name = toJsStr(args[3] || ""); self.signature = toJsStr(args[4] || "");
			} else if (args.length === 5 && (typeof args[3] === "string" || isJavaString(args[3]))) {
				// (int arity, Class owner, String name, String signature, int flags)
				if (typeof args[4] === "number" || typeof args[4] === "boolean") {
					self.receiver = null; self.owner = args[1]; self.name = toJsStr(args[2] || ""); self.signature = toJsStr(args[3] || "");
				} else {
					self.receiver = args[1]; self.owner = args[2]; self.name = toJsStr(args[3] || ""); self.signature = toJsStr(args[4] || "");
				}
			} else if (args.length >= 4) {
				self.receiver = args[1]; self.owner = args[2]; self.name = toJsStr(args[3] || ""); self.signature = "";
			}
			if (self.__fields) { self.__fields.receiver = self.receiver; }
		}
		function initKotlinPropRef(self, args) {
			if (args.length >= 5) {
				self.receiver = args[0]; self.owner = args[1]; self.name = toJsStr(args[2] || ""); self.signature = toJsStr(args[3] || "");
			} else if (args.length >= 4) {
				self.receiver = null; self.owner = args[0]; self.name = toJsStr(args[1] || ""); self.signature = toJsStr(args[2] || "");
			}
			if (self.__fields) { self.__fields.receiver = self.receiver; }
		}
		ctx.regClass("kotlin/jvm/internal/CallableReference", {
			interfaces: ["kotlin/reflect/KCallable", "java/io/Serializable"],
			statics: { NO_RECEIVER: {} },
			methods: callableRefMethods
		});
		ctx.regClass("kotlin/jvm/internal/FunctionReference", {
			superName: "kotlin/jvm/internal/CallableReference",
			interfaces: ["kotlin/jvm/internal/FunctionBase", "kotlin/reflect/KFunction", "kotlin/jvm/functions/Function0", "kotlin/jvm/functions/Function1", "kotlin/jvm/functions/Function2", "kotlin/jvm/functions/Function3"],
			methods: {
				"<init>": function () { initKotlinFuncRef(this, arguments); },
				getArity: function () { return this._arity | 0; }
			}
		});
		ctx.regClass("kotlin/jvm/internal/FunctionReferenceImpl", {
			superName: "kotlin/jvm/internal/FunctionReference",
			interfaces: ["kotlin/jvm/functions/Function0", "kotlin/jvm/functions/Function1", "kotlin/jvm/functions/Function2", "kotlin/jvm/functions/Function3"],
			methods: { "<init>": function () { initKotlinFuncRef(this, arguments); } }
		});
		ctx.regClass("kotlin/jvm/internal/PropertyReference", {
			superName: "kotlin/jvm/internal/CallableReference",
			interfaces: ["kotlin/reflect/KProperty"],
			methods: { "<init>": function () { initKotlinPropRef(this, arguments); } }
		});
		ctx.regClass("kotlin/jvm/internal/PropertyReference0", {
			superName: "kotlin/jvm/internal/PropertyReference",
			interfaces: ["kotlin/reflect/KProperty0", "kotlin/jvm/functions/Function0"],
			methods: { "<init>": function () { initKotlinPropRef(this, arguments); }, invoke: function () { return typeof this.get === "function" ? this.get() : null; } }
		});
		ctx.regClass("kotlin/jvm/internal/PropertyReference0Impl", {
			superName: "kotlin/jvm/internal/PropertyReference0",
			methods: { "<init>": function () { initKotlinPropRef(this, arguments); } }
		});
		ctx.regClass("kotlin/jvm/internal/MutablePropertyReference0", {
			superName: "kotlin/jvm/internal/PropertyReference0",
			interfaces: ["kotlin/reflect/KMutableProperty0", "kotlin/reflect/KProperty0", "kotlin/jvm/functions/Function0"],
			methods: { "<init>": function () { initKotlinPropRef(this, arguments); } }
		});
		ctx.regClass("kotlin/jvm/internal/MutablePropertyReference0Impl", {
			superName: "kotlin/jvm/internal/MutablePropertyReference0",
			methods: { "<init>": function () { initKotlinPropRef(this, arguments); } }
		});
		ctx.regClass("kotlin/jvm/internal/PropertyReference1", {
			superName: "kotlin/jvm/internal/PropertyReference",
			interfaces: ["kotlin/reflect/KProperty1", "kotlin/jvm/functions/Function1"],
			methods: { "<init>": function () { initKotlinPropRef(this, arguments); }, invoke: function (r) { return typeof this.get === "function" ? this.get(r) : null; } }
		});
		ctx.regClass("kotlin/jvm/internal/PropertyReference1Impl", {
			superName: "kotlin/jvm/internal/PropertyReference1",
			methods: { "<init>": function () { initKotlinPropRef(this, arguments); } }
		});
		ctx.regClass("kotlin/jvm/internal/MutablePropertyReference1", {
			superName: "kotlin/jvm/internal/PropertyReference1",
			interfaces: ["kotlin/reflect/KMutableProperty1", "kotlin/reflect/KProperty1", "kotlin/jvm/functions/Function1"],
			methods: { "<init>": function () { initKotlinPropRef(this, arguments); } }
		});
		ctx.regClass("kotlin/jvm/internal/MutablePropertyReference1Impl", {
			superName: "kotlin/jvm/internal/MutablePropertyReference1",
			methods: { "<init>": function () { initKotlinPropRef(this, arguments); } }
		});
		ctx.regClass("kotlin/jvm/internal/Reflection", {
			staticMethods: {
				getOrCreateKotlinClass: function (c) { return ctx.makeObj("kotlin/reflect/KClass", { _cls: c, __interfaces: ["kotlin/reflect/KClass", "kotlin/jvm/internal/ClassBasedDeclarationContainer"] }); },
				property0: function (p) { return p; },
				mutableProperty0: function (p) { return p; },
				property1: function (p) { return p; },
				mutableProperty1: function (p) { return p; },
				function: function (f) { return f; }
			}
		});
		ctx.regClass("kotlin/jvm/internal/Intrinsics", {
			staticMethods: {
				checkNotNullParameter: NOOP_FN,
				checkNotNullExpressionValue: NOOP_FN,
				checkNotNull: NOOP_FN,
				checkExpressionValueIsNotNull: NOOP_FN,
				areEqual: function (a, b) { return javaEquals(rt, a, b); },
				"areEqual(Ljava/lang/Object;Ljava/lang/Object;)Z": function (a, b) { return javaEquals(rt, a, b); },
				compare: function (a, b) { var x = toNum(a), y = toNum(b); return x < y ? -1 : (x > y ? 1 : 0); },
				stringPlus: function (a, b) { return toJsStr(a) + javaToString(rt, b); },
				throwUninitializedPropertyAccessException: NOOP_FN
			}
		});
		ctx.regClass("kotlin/Lazy", {
			isInterface: true,
			methods: {
				getValue: function () {
					if (!this._init) {
						this._init = true;
						this._val = this._initFn ? invokeJavaCallback(rt, this._initFn, "invoke", "()Ljava/lang/Object;", []) : null;
					}
					return this._val;
				},
				isInitialized: function () { return !!this._init; }
			}
		});
		ctx.regClass("kotlin/LazyKt", {
			staticMethods: {
				lazy: function (a, b) {
					var fn = arguments.length >= 2 ? b : a;
					return ctx.makeObj("kotlin/Lazy", { _initFn: fn, _init: false, _val: null });
				},
				lazyOf: function (v) { return ctx.makeObj("kotlin/Lazy", { _init: true, _val: v }); }
			}
		});
		ctx.regClass("kotlin/enums/EnumEntries", { isInterface: true, interfaces: ["java/util/List"] });
		ctx.regClass("kotlin/enums/EnumEntriesKt", {
			staticMethods: {
				enumEntries: function (arr) {
					return ctx.makeObj("java/util/ArrayList", { _arr: unwrapArray(arr) || [], __interfaces: ["kotlin/enums/EnumEntries", "java/util/List"] });
				}
			}
		});
		ctx.regClass("kotlin/math/MathKt", {
			staticMethods: {
				roundToInt: function (v) { return Math.round(toNum(v)) | 0; },
				roundToLong: function (v) { return makeLong(ctx, Math.round(toNum(v))); },
				getSign: function (v) { var n = toNum(v); return n > 0 ? 1 : (n < 0 ? -1 : 0); }
			}
		});
		ctx.regClass("kotlin/collections/MapsKt", {
			staticMethods: {
				emptyMap: function () { return ctx.makeObj("java/util/LinkedHashMap", { _entries: [] }); },
				mapCapacity: function (n) { return Math.max(16, toInt(n) * 2); },
				mapOf: function (arr) {
					var m = ctx.makeObj("java/util/LinkedHashMap", { _entries: [] });
					var items = unwrapArray(arr) || (arguments.length === 1 && arr ? [arr] : []);
					for (var i = 0; i < items.length; i++) {
						var p = items[i];
						if (p) { ctx.nativeDefs["java/util/LinkedHashMap"].methods.put.call(m, p.first, p.second); }
					}
					return m;
				},
				mutableMapOf: function (arr) { return ctx.nativeDefs["kotlin/collections/MapsKt"].staticMethods.mapOf(arr); }
			}
		});
		ctx.regClass("kotlin/collections/CollectionsKt", {
			staticMethods: {
				emptyList: function () { return ctx.makeObj("java/util/ArrayList", { _arr: [] }); },
				listOf: function (a) { return ctx.makeObj("java/util/ArrayList", { _arr: unwrapArray(a) || (a !== undefined ? [a] : []) }); },
				mutableListOf: function (a) { return ctx.makeObj("java/util/ArrayList", { _arr: unwrapArray(a) || (a !== undefined ? [a] : []) }); },
				toList: function (c) { return ctx.makeObj("java/util/ArrayList", { _arr: collectIterable(c) }); },
				toMutableList: function (c) { return ctx.makeObj("java/util/ArrayList", { _arr: collectIterable(c) }); }
			}
		});
		ctx.regClass("com/google/common/base/Preconditions", {
			staticMethods: {
				checkNotNull: function (ref) { return ref; },
				checkArgument: NOOP_FN, checkState: NOOP_FN,
				checkElementIndex: function (i) { return toInt(i); }, checkPositionIndex: function (i) { return toInt(i); }
			}
		});
		ctx.regClass("org/apache/commons/lang3/Validate", {
			staticMethods: {
				notNull: function (obj) { return obj; },
				notBlank: function (s) { return s; },
				notEmpty: function (c) { return c; },
				isTrue: NOOP_FN, inclusiveBetween: NOOP_FN, finite: NOOP_FN
			}
		});
		ctx.regClass("org/apache/commons/lang3/BooleanUtils", {
			staticMethods: {
				isTrue: function (b) { return b != null && toBool(b); },
				isFalse: function (b) { return b != null && !toBool(b); },
				isNotTrue: function (b) { return b == null || !toBool(b); },
				isNotFalse: function (b) { return b == null || toBool(b); },
				toBoolean: function (b) { return b != null && toBool(b); },
				toBooleanDefaultIfNull: function (b, d) { return b == null ? toBool(d) : toBool(b); },
				negate: function (b) { return b == null ? null : (toBool(b) ? (rt && rt._boolFalse) : (rt && rt._boolTrue)); }
			}
		});
		ctx.regClass("com/mojang/datafixers/util/Pair", {
			methods: {
				"<init>": function (a, b) { this._first = a; this._second = b; },
				"<init>(Ljava/lang/Object;Ljava/lang/Object;)V": function (a, b) { this._first = a; this._second = b; },
				getFirst: function () { return this._first; }, "getFirst()Ljava/lang/Object;": function () { return this._first; },
				getSecond: function () { return this._second; }, "getSecond()Ljava/lang/Object;": function () { return this._second; },
				swap: function () { return ctx.makeObj("com/mojang/datafixers/util/Pair", { _first: this._second, _second: this._first }); },
				mapFirst: function (fn) { return ctx.makeObj("com/mojang/datafixers/util/Pair", { _first: invokeJavaCallback(rt, fn, "apply", "(Ljava/lang/Object;)Ljava/lang/Object;", [this._first]), _second: this._second }); },
				mapSecond: function (fn) { return ctx.makeObj("com/mojang/datafixers/util/Pair", { _first: this._first, _second: invokeJavaCallback(rt, fn, "apply", "(Ljava/lang/Object;)Ljava/lang/Object;", [this._second]) }); },
				equals: function (o) { return !!(o && o.__cls === "com/mojang/datafixers/util/Pair" && javaEquals(rt, this._first, o._first) && javaEquals(rt, this._second, o._second)); },
				"equals(Ljava/lang/Object;)Z": function (o) { return this.equals(o); },
				hashCode: function () { return (Math.imul(javaHashCode(rt, this._first), 31) + javaHashCode(rt, this._second)) | 0; },
				toString: function () { return "(" + javaToString(rt, this._first) + ", " + javaToString(rt, this._second) + ")"; }
			},
			staticMethods: {
				of: function (a, b) { return ctx.makeObj("com/mojang/datafixers/util/Pair", { _first: a, _second: b }); },
				"of(Ljava/lang/Object;Ljava/lang/Object;)Lcom/mojang/datafixers/util/Pair;": function (a, b) { return ctx.makeObj("com/mojang/datafixers/util/Pair", { _first: a, _second: b }); }
			}
		});
		var optCls = ctx.nativeDefs["java/util/Optional"];
		function makeOptVal(v) { return v == null ? (optCls && optCls.staticMethods.empty()) : (optCls && optCls.staticMethods.of(v)); }
		ctx.regClass("com/mojang/datafixers/util/Either", {
			methods: {
				left: function () { return this._isLeft ? makeOptVal(this._val) : makeOptVal(null); },
				right: function () { return !this._isLeft ? makeOptVal(this._val) : makeOptVal(null); },
				map: function (lFn, rFn) { return invokeJavaCallback(rt, this._isLeft ? lFn : rFn, "apply", "(Ljava/lang/Object;)Ljava/lang/Object;", [this._val]); },
				ifLeft: function (fn) { if (this._isLeft) { invokeJavaCallback(rt, fn, "accept", "(Ljava/lang/Object;)V", [this._val]); } return this; },
				ifRight: function (fn) { if (!this._isLeft) { invokeJavaCallback(rt, fn, "accept", "(Ljava/lang/Object;)V", [this._val]); } return this; },
				swap: function () { return ctx.makeObj("com/mojang/datafixers/util/Either", { _isLeft: !this._isLeft, _val: this._val }); }
			},
			staticMethods: {
				left: function (v) { return ctx.makeObj("com/mojang/datafixers/util/Either", { _isLeft: true, _val: v }); },
				right: function (v) { return ctx.makeObj("com/mojang/datafixers/util/Either", { _isLeft: false, _val: v }); }
			}
		});
		ctx.regClass("java/text/NumberFormat", {
			methods: {
				format: function (n) { return String(toNum(n)); },
				"format(D)Ljava/lang/String;": function (n) { return String(toNum(n)); },
				"format(J)Ljava/lang/String;": function (n) { return String(n); },
				setMaximumFractionDigits: NOOP_FN, setMinimumFractionDigits: NOOP_FN, setGroupingUsed: NOOP_FN
			},
			staticMethods: {
				getInstance: function () { return ctx.makeObj("java/text/NumberFormat", {}); },
				getNumberInstance: function () { return ctx.makeObj("java/text/NumberFormat", {}); },
				getIntegerInstance: function () { return ctx.makeObj("java/text/NumberFormat", {}); },
				getPercentInstance: function () { return ctx.makeObj("java/text/NumberFormat", {}); }
			}
		});
		ctx.regClass("java/awt/Color", {
			methods: {
				"<init>": function (a, b, c, d) {
					if (arguments.length === 1) { this._rgb = (0xff000000 | toInt(a)) | 0; }
					else if (arguments.length === 2) { this._rgb = toBool(b) ? toInt(a) : ((0xff000000 | toInt(a)) | 0); }
					else {
						var r = (toInt(a) & 255), g = (toInt(b) & 255), bl = (toInt(c) & 255), al = arguments.length >= 4 ? (toInt(d) & 255) : 255;
						this._rgb = ((al << 24) | (r << 16) | (g << 8) | bl) | 0;
					}
				},
				getRGB: function () { return this._rgb | 0; }, "getRGB()I": function () { return this._rgb | 0; },
				getRed: function () { return (this._rgb >>> 16) & 255; }, "getRed()I": function () { return (this._rgb >>> 16) & 255; },
				getGreen: function () { return (this._rgb >>> 8) & 255; }, "getGreen()I": function () { return (this._rgb >>> 8) & 255; },
				getBlue: function () { return this._rgb & 255; }, "getBlue()I": function () { return this._rgb & 255; },
				getAlpha: function () { return (this._rgb >>> 24) & 255; }, "getAlpha()I": function () { return (this._rgb >>> 24) & 255; }
			},
			staticMethods: {
				decode: function (s) {
					var str = toJsStr(s || "0").trim().replace(/^#/, "0x");
					return ctx.makeObj("java/awt/Color", { _rgb: (0xff000000 | (parseInt(str, 0) | 0)) | 0 });
				}
			}
		});

		function makeLoggerMethods(prefixTag) {
			function emit(level, self, msg, rest) {
				var name = self._logName || "mod";
				var formatted = formatSlf4j(rt, msg, rest);
				var line = "[" + prefixTag + ":" + name + "] " + formatted;
				if (level === "error" || level === "fatal") { console.error(line); }
				else if (level === "warn") { console.warn(line); }
				else if (level === "debug" || level === "trace") { console.debug ? console.debug(line) : console.log(line); }
				else { console.info ? console.info(line) : console.log(line); }
			}
			var lm = {
				getName: function () { return this._logName || "mod"; },
				"getName()Ljava/lang/String;": function () { return this._logName || "mod"; }
			};
			var levels = ["info", "warn", "error", "debug", "trace", "fatal"];
			for (var i = 0; i < levels.length; i++) {
				(function (lv) {
					var fn = function (msg) {
						var rest = Array.prototype.slice.call(arguments, 1);
						emit(lv, this, msg, rest);
					};
					addOverloads(lm, fn, [
						lv,
						lv + "(Ljava/lang/String;)V",
						lv + "(Ljava/lang/Object;)V",
						lv + "(Ljava/lang/String;Ljava/lang/Object;)V",
						lv + "(Ljava/lang/String;Ljava/lang/Object;Ljava/lang/Object;)V",
						lv + "(Ljava/lang/String;[Ljava/lang/Object;)V",
						lv + "(Ljava/lang/String;Ljava/lang/Throwable;)V"
					]);
					var enName = "is" + lv.charAt(0).toUpperCase() + lv.slice(1) + "Enabled";
					addOverloads(lm, function () { return lv !== "trace"; }, [enName, enName + "()Z"]);
				})(levels[i]);
			}
			return lm;
		}
		ctx.regClass("org/slf4j/Logger", { isInterface: true, methods: makeLoggerMethods("mod") });
		ctx.regClass("org/slf4j/LoggerFactory", {
			staticMethods: {
				getLogger: function (arg) {
					var cn = arg && (arg._internalName || arg._name);
					var n = cn ? cn.split("/").pop() : toJsStr(arg || "mod");
					return ctx.makeObj("org/slf4j/Logger", { _logName: n });
				},
				"getLogger(Ljava/lang/String;)Lorg/slf4j/Logger;": function (s) { return ctx.makeObj("org/slf4j/Logger", { _logName: toJsStr(s) }); },
				"getLogger(Ljava/lang/Class;)Lorg/slf4j/Logger;": function (c) { var cn = c && (c._internalName || c._name); var n = cn ? cn.split("/").pop() : toJsStr(c); return ctx.makeObj("org/slf4j/Logger", { _logName: n }); }
			}
		});
		ctx.regClass("org/apache/logging/log4j/Logger", { isInterface: true, methods: makeLoggerMethods("mod") });
		ctx.regClass("org/apache/logging/log4j/LogManager", {
			staticMethods: {
				getLogger: function (arg) {
					var cn = arg && (arg._internalName || arg._name);
					var n = !arg ? "mod" : (cn ? cn.split("/").pop() : toJsStr(arg));
					return ctx.makeObj("org/apache/logging/log4j/Logger", { _logName: n });
				},
				"getLogger()Lorg/apache/logging/log4j/Logger;": function () { return ctx.makeObj("org/apache/logging/log4j/Logger", { _logName: "mod" }); },
				"getLogger(Ljava/lang/String;)Lorg/apache/logging/log4j/Logger;": function (s) { return ctx.makeObj("org/apache/logging/log4j/Logger", { _logName: toJsStr(s) }); },
				"getLogger(Ljava/lang/Class;)Lorg/apache/logging/log4j/Logger;": function (c) { var cn = c && (c._internalName || c._name); var n = cn ? cn.split("/").pop() : toJsStr(c); return ctx.makeObj("org/apache/logging/log4j/Logger", { _logName: n }); }
			}
		});
		var julLevelNames = [["OFF", 2147483647], ["SEVERE", 1000], ["WARNING", 900], ["INFO", 800], ["CONFIG", 700], ["FINE", 500], ["FINER", 400], ["FINEST", 300], ["ALL", -2147483648]];
		var julLevelStatics = {};
		ctx.regClass("java/util/logging/Level", {
			statics: julLevelStatics,
			methods: {
				getName: function () { return this._name || "INFO"; },
				intValue: function () { return this._val | 0; },
				toString: function () { return this._name || "INFO"; }
			}
		});
		for (var jli = 0; jli < julLevelNames.length; jli++) {
			var jlo = ctx.makeObj("java/util/logging/Level", { _name: julLevelNames[jli][0], _val: julLevelNames[jli][1] });
			julLevelStatics[julLevelNames[jli][0]] = jlo;
			ctx.setStaticField("java/util/logging/Level", julLevelNames[jli][0], jlo);
		}
		var julLoggerMethods = {
			getName: function () { return this._logName || "global"; },
			setLevel: function (l) { this._level = l; },
			getLevel: function () { return this._level || julLevelStatics.INFO; },
			isLoggable: function () { return true; },
			info: function (m) { console.info ? console.info("[jul:" + (this._logName || "mod") + "] " + toJsStr(m)) : console.log(toJsStr(m)); },
			warning: function (m) { console.warn("[jul:" + (this._logName || "mod") + "] " + toJsStr(m)); },
			severe: function (m) { console.error("[jul:" + (this._logName || "mod") + "] " + toJsStr(m)); },
			fine: NOOP_FN, finer: NOOP_FN, finest: NOOP_FN, config: NOOP_FN,
			log: function (lvl, msg) {
				var ln = lvl && lvl._name ? lvl._name : "INFO";
				var txt = "[jul:" + (this._logName || "mod") + "] " + toJsStr(msg || "");
				if (ln === "SEVERE") { console.error(txt); } else if (ln === "WARNING") { console.warn(txt); }
			}
		};
		var julGlobal = null;
		ctx.regClass("java/util/logging/Logger", {
			statics: { GLOBAL_LOGGER_NAME: "global", global: null },
			methods: julLoggerMethods,
			staticMethods: {
				getLogger: function (n) { return ctx.makeObj("java/util/logging/Logger", { _logName: toJsStr(n || "global") }); },
				"getLogger(Ljava/lang/String;)Ljava/util/logging/Logger;": function (n) { return ctx.makeObj("java/util/logging/Logger", { _logName: toJsStr(n || "global") }); },
				"getLogger(Ljava/lang/String;Ljava/lang/String;)Ljava/util/logging/Logger;": function (n) { return ctx.makeObj("java/util/logging/Logger", { _logName: toJsStr(n || "global") }); },
				getGlobal: function () { return julGlobal; },
				getAnonymousLogger: function () { return ctx.makeObj("java/util/logging/Logger", { _logName: "" }); }
			}
		});
		julGlobal = ctx.makeObj("java/util/logging/Logger", { _logName: "global" });
		ctx.setStaticField("java/util/logging/Logger", "global", julGlobal);
	}

	function installFabricAndBrigadier(ctx) {
		var rt = ctx.rt;

		ctx.regClass("net/fabricmc/api/ModInitializer", { isInterface: true });
		ctx.regClass("net/fabricmc/api/ClientModInitializer", { isInterface: true });
		ctx.regClass("net/fabricmc/api/DedicatedServerModInitializer", { isInterface: true });
		ctx.regClass("net/fabricmc/api/Environment", { isInterface: true });

		var envStatics = {};
		ctx.regClass("net/fabricmc/api/EnvType", {
			superName: "java/lang/Enum",
			statics: envStatics,
			staticMethods: {
				values: function () { return makeObjectArray(rt, "Lnet/fabricmc/api/EnvType;", [envStatics.CLIENT, envStatics.SERVER]); },
				valueOf: function (n) { return envStatics[toJsStr(n)] || envStatics.CLIENT; }
			}
		});
		envStatics.CLIENT = ctx.makeObj("net/fabricmc/api/EnvType", { _enumName: "CLIENT", _ordinal: 0 });
		envStatics.SERVER = ctx.makeObj("net/fabricmc/api/EnvType", { _enumName: "SERVER", _ordinal: 1 });
		ctx.setStaticField("net/fabricmc/api/EnvType", "CLIENT", envStatics.CLIENT);
		ctx.setStaticField("net/fabricmc/api/EnvType", "SERVER", envStatics.SERVER);

		ctx.regClass("net/fabricmc/loader/api/entrypoint/PreLaunchEntrypoint", { isInterface: true });
		ctx.regClass("net/fabricmc/loader/api/Version", {
			isInterface: true,
			interfaces: ["java/lang/Comparable"],
			methods: {
				getFriendlyString: function () { return this._ver || "1.0.0"; },
				"getFriendlyString()Ljava/lang/String;": function () { return this._ver || "1.0.0"; },
				compareTo: function (o) {
					var a = String(this._ver || "0.0.0"), b = String((o && o._ver) || "0.0.0");
					return a < b ? -1 : (a > b ? 1 : 0);
				},
				toString: function () { return this._ver || "1.0.0"; },
				"toString()Ljava/lang/String;": function () { return this._ver || "1.0.0"; }
			}
		});
		var cvTypeNames = ["OBJECT", "ARRAY", "STRING", "NUMBER", "BOOLEAN", "NULL"];
		var cvTypeStatics = {};
		ctx.regClass("net/fabricmc/loader/api/metadata/CustomValue$CvType", { superName: "java/lang/Enum", statics: cvTypeStatics });
		for (var cvti = 0; cvti < cvTypeNames.length; cvti++) {
			var cvto = ctx.makeObj("net/fabricmc/loader/api/metadata/CustomValue$CvType", { _enumName: cvTypeNames[cvti], _ordinal: cvti });
			cvTypeStatics[cvTypeNames[cvti]] = cvto;
			ctx.setStaticField("net/fabricmc/loader/api/metadata/CustomValue$CvType", cvTypeNames[cvti], cvto);
		}
		ctx.regClass("net/fabricmc/loader/api/metadata/CustomValue", {
			isInterface: true,
			methods: {
				getType: function () { return this._type || cvTypeStatics.NULL; },
				getAsObject: RET_THIS,
				getAsArray: RET_THIS,
				getAsString: function () { return this._str != null ? String(this._str) : ""; },
				getAsNumber: function () { return ctx.nativeDefs["java/lang/Double"].staticMethods.valueOf(this._num || 0); },
				getAsBoolean: function () { return !!this._bool; }
			}
		});
		var cvNullObj = ctx.makeObj("net/fabricmc/loader/api/metadata/CustomValue", { _type: cvTypeStatics.NULL });
		ctx.regClass("net/fabricmc/loader/api/metadata/CustomValue$CvObject", {
			isInterface: true,
			interfaces: ["net/fabricmc/loader/api/metadata/CustomValue", "java/lang/Iterable"],
			methods: {
				size: function () { return 0; },
				containsKey: function () { return false; },
				get: RET_NULL,
				iterator: function () { return ctx.makeObj("java/util/ArrayList", { _arr: [] }).iterator(); }
			}
		});
		ctx.regClass("net/fabricmc/loader/api/metadata/CustomValue$CvArray", {
			isInterface: true,
			interfaces: ["net/fabricmc/loader/api/metadata/CustomValue", "java/lang/Iterable"],
			methods: {
				size: function () { return 0; },
				get: function () { return cvNullObj; },
				iterator: function () { return ctx.makeObj("java/util/ArrayList", { _arr: [] }).iterator(); }
			}
		});
		var modEnvNames = ["CLIENT", "SERVER", "UNIVERSAL"];
		var modEnvStatics = {};
		ctx.regClass("net/fabricmc/loader/api/metadata/ModEnvironment", {
			superName: "java/lang/Enum",
			statics: modEnvStatics,
			methods: {
				matches: function (et) {
					if (this._enumName === "UNIVERSAL") { return true; }
					return !!(et && et._enumName === this._enumName);
				}
			}
		});
		for (var mei = 0; mei < modEnvNames.length; mei++) {
			var meo = ctx.makeObj("net/fabricmc/loader/api/metadata/ModEnvironment", { _enumName: modEnvNames[mei], _ordinal: mei });
			modEnvStatics[modEnvNames[mei]] = meo;
			ctx.setStaticField("net/fabricmc/loader/api/metadata/ModEnvironment", modEnvNames[mei], meo);
		}
		ctx.regClass("net/fabricmc/loader/api/metadata/ContactInformation", {
			isInterface: true,
			methods: {
				get: function () { return ctx.nativeDefs["java/util/Optional"].staticMethods.empty(); },
				asMap: function () { return ctx.makeObj("java/util/HashMap", { _entries: [] }); }
			}
		});
		var emptyContact = ctx.makeObj("net/fabricmc/loader/api/metadata/ContactInformation", {});
		ctx.regClass("net/fabricmc/loader/api/metadata/Person", {
			isInterface: true,
			methods: {
				getName: function () { return this._name || ""; },
				getContact: function () { return emptyContact; }
			}
		});
		ctx.regClass("net/fabricmc/loader/api/metadata/ModOrigin", {
			isInterface: true,
			methods: {
				getPaths: function () { return ctx.makeObj("java/util/ArrayList", { _arr: [] }); },
				getParentModId: function () { return ""; },
				getParentSubLocation: function () { return ""; }
			}
		});
		ctx.regClass("net/fabricmc/loader/api/MappingResolver", {
			isInterface: true,
			methods: {
				getNamespaces: function () { return ctx.makeObj("java/util/ArrayList", { _arr: ["named", "intermediary"] }); },
				getCurrentRuntimeNamespace: function () { return "named"; },
				mapClassName: function (_ns, cn) { return toJsStr(cn); },
				unmapClassName: function (_ns, cn) { return toJsStr(cn); },
				mapFieldName: function (_ns, _o, n) { return toJsStr(n); },
				mapMethodName: function (_ns, _o, n) { return toJsStr(n); }
			}
		});
		ctx.regClass("net/fabricmc/loader/api/metadata/ModMetadata", {
			isInterface: true,
			methods: {
				getId: function () { return this._id || ""; }, "getId()Ljava/lang/String;": function () { return this._id || ""; },
				getName: function () { return this._name || this._id || ""; }, "getName()Ljava/lang/String;": function () { return this._name || this._id || ""; },
				getVersion: function () { return ctx.makeObj("net/fabricmc/loader/api/Version", { _ver: this._version || "1.0.0" }); },
				"getVersion()Lnet/fabricmc/loader/api/Version;": function () { return this.getVersion(); },
				getDescription: function () { return this._description || ""; }, "getDescription()Ljava/lang/String;": function () { return this._description || ""; },
				getType: function () { return "fabric"; }, "getType()Ljava/lang/String;": function () { return "fabric"; },
				getEnvironment: function () { return modEnvStatics.UNIVERSAL; },
				"getEnvironment()Lnet/fabricmc/loader/api/metadata/ModEnvironment;": function () { return modEnvStatics.UNIVERSAL; },
				getAuthors: function () { return ctx.makeObj("java/util/ArrayList", { _arr: [] }); },
				getContributors: function () { return ctx.makeObj("java/util/ArrayList", { _arr: [] }); },
				getContact: function () { return emptyContact; },
				getLicense: function () { return ctx.makeObj("java/util/ArrayList", { _arr: [] }); },
				getProvides: function () { return ctx.makeObj("java/util/ArrayList", { _arr: [] }); },
				getDependencies: function () { return ctx.makeObj("java/util/ArrayList", { _arr: [] }); },
				getIconPath: function () { return ctx.nativeDefs["java/util/Optional"].staticMethods.empty(); },
				containsCustomValue: function () { return false; },
				"containsCustomValue(Ljava/lang/String;)Z": RET_FALSE,
				getCustomValue: RET_NULL,
				getCustomValues: function () { return ctx.makeObj("java/util/HashMap", { _entries: [] }); }
			}
		});
		ctx.regClass("net/fabricmc/loader/api/ModContainer", {
			isInterface: true,
			methods: {
				getMetadata: function () { return this._meta; }, "getMetadata()Lnet/fabricmc/loader/api/metadata/ModMetadata;": function () { return this._meta; },
				getRootPaths: function () { return ctx.makeObj("java/util/ArrayList", { _arr: [ctx.makeObj("java/nio/file/Path", { _path: "/" })] }); },
				getRootPath: function () { return ctx.makeObj("java/nio/file/Path", { _path: "/" }); },
				getContainingMod: function () { return ctx.nativeDefs["java/util/Optional"].staticMethods.empty(); },
				getContainedMods: function () { return ctx.makeObj("java/util/ArrayList", { _arr: [] }); },
				getOrigin: function () { return ctx.makeObj("net/fabricmc/loader/api/metadata/ModOrigin", {}); },
				findPath: function (rel) { return ctx.nativeDefs["java/util/Optional"].staticMethods.of(ctx.makeObj("java/nio/file/Path", { _path: VFS.normalize(toJsStr(rel)) })); }
			}
		});
		ctx.regClass("net/fabricmc/loader/api/entrypoint/EntrypointContainer", {
			isInterface: true,
			methods: {
				getProvider: function () { return this._provider; },
				"getProvider()Lnet/fabricmc/loader/api/ModContainer;": function () { return this._provider; },
				getEntrypoint: function () {
					if (!this._resolved) {
						this._resolved = true;
						var spec = String(this._spec || "");
						if (spec && rt) {
							var parts = spec.split("::");
							var cn = parts[0].replace(/\./g, "/");
							var inst = rt.newInstance(cn);
							rt.invokeSpecial(inst, cn, "<init>", "()V", []);
							this._instance = inst;
						}
					}
					return this._instance;
				},
				"getEntrypoint()Ljava/lang/Object;": function () { return this.getEntrypoint(); }
			}
		});

		var BUILTIN_MODS = [
			{ id: "minecraft", name: "Minecraft", version: "26.3", description: "Minecraft 26.3 Browser Edition" },
			{ id: "java", name: "OpenJDK", version: "25", description: "minecraft-web In-Browser JVM" },
			{ id: "fabricloader", name: "Fabric Loader", version: "0.19.5", description: "In-Browser Fabric Loader Bridge" },
			{ id: "fabric", name: "Fabric API", version: "0.167.0+26.3", description: "In-Browser Fabric API Bridge" },
			{ id: "fabric-api", name: "Fabric API", version: "0.167.0+26.3", description: "In-Browser Fabric API Bridge" },
			{ id: "fabric-api-base", name: "Fabric API Base", version: "2.0.6", description: "" },
			{ id: "fabric-lifecycle-events-v1", name: "Fabric Lifecycle Events", version: "4.1.9", description: "" },
			{ id: "fabric-rendering-v1", name: "Fabric Rendering", version: "12.0.0", description: "" },
			{ id: "fabric-key-binding-api-v1", name: "Fabric Key Binding API", version: "2.0.8", description: "" },
			{ id: "fabric-key-mapping-api-v1", name: "Fabric Key Mapping API", version: "2.0.8", description: "" },
			{ id: "fabric-command-api-v2", name: "Fabric Command API", version: "3.0.0", description: "" },
			{ id: "fabric-networking-api-v1", name: "Fabric Networking API", version: "6.0.0", description: "" },
			{ id: "fabric-message-api-v1", name: "Fabric Message API", version: "7.0.0", description: "" },
			{ id: "fabric-screen-api-v1", name: "Fabric Screen API", version: "5.2.4", description: "" },
			{ id: "fabric-resource-loader-v0", name: "Fabric Resource Loader v0", version: "3.0.4", description: "" },
			{ id: "fabric-resource-loader-v1", name: "Fabric Resource Loader v1", version: "3.0.4", description: "" },
			{ id: "fabric-registry-sync-v0", name: "Fabric Registry Sync", version: "7.0.0", description: "" },
			{ id: "fabric-transfer-api-v1", name: "Fabric Transfer API", version: "7.0.0", description: "" },
			{ id: "fabric-item-group-api-v1", name: "Fabric Item Group API", version: "5.0.0", description: "" },
			{ id: "fabric-creative-tab-api-v1", name: "Fabric Creative Tab API", version: "1.0.0", description: "" },
			{ id: "fabric-biome-api-v1", name: "Fabric Biome API", version: "17.0.0", description: "" },
			{ id: "fabric-resource-conditions-api-v1", name: "Fabric Resource Conditions API", version: "6.0.0", description: "" },
			{ id: "fabric-loot-api-v3", name: "Fabric Loot API", version: "3.0.0", description: "" }
		];

		function getModContainersCache() {
			var rtCount = rt && rt.mods ? (typeof rt.mods.size === "number" ? rt.mods.size : (Array.isArray(rt.mods) ? rt.mods.length : Object.keys(rt.mods).length)) : 0;
			var rtEpoch = rt && typeof rt._modsEpoch === "number" ? rt._modsEpoch : 0;
			var tr = root.EaglerJvmTranslator;
			var hasTrList = !!(tr && typeof tr.listTranslatedMods === "function");
			var hasTrEpoch = !!(tr && typeof tr.getModsEpoch === "function");
			var trEpoch = hasTrEpoch ? (tr.getModsEpoch() | 0) : -1;
			var em = ctx.eagler();
			var hasEmList = !!(em && typeof em.list === "function");
			var hasEmEpoch = !!(em && typeof em._modListEpoch === "number");
			var emEpoch = hasEmEpoch ? (em._modListEpoch | 0) : -1;
			var useEpochKey = (!hasTrList || hasTrEpoch) && (!hasEmList || hasEmEpoch);
			var fastKey = useEpochKey ? ("e:" + rtCount + ":" + rtEpoch + ":" + trEpoch + ":" + emEpoch) : null;
			if (fastKey !== null && ctx._modContainerCache && ctx._modContainerCacheKey === fastKey) {
				return ctx._modContainerCache;
			}
			var trMods = null;
			if (hasTrList) {
				try { trMods = tr.listTranslatedMods(); } catch (e) { trMods = null; }
			}
			var emMods = null;
			if (hasEmList) {
				try { emMods = em.list(); } catch (e) { emMods = null; }
			}
			var key = fastKey !== null ? fastKey : (rtCount + ":" + rtEpoch + ":" + (trMods ? trMods.length : 0) + ":" + (emMods ? emMods.length : 0));
			if (ctx._modContainerCache && ctx._modContainerCacheKey === key) {
				return ctx._modContainerCache;
			}
			var byId = Object.create(null);
			var out = [];
			function addMod(m) {
				if (!m || !m.id || byId[m.id]) { return; }
				var meta = ctx.makeObj("net/fabricmc/loader/api/metadata/ModMetadata", {
					_id: String(m.id), _name: String(m.name || m.id),
					_version: String(m.version || "1.0.0"), _description: String(m.description || "")
				});
				var container = ctx.makeObj("net/fabricmc/loader/impl/ModContainerImpl", { _meta: meta });
				byId[m.id] = container;
				out.push(container);
			}
			for (var i = 0; i < BUILTIN_MODS.length; i++) { addMod(BUILTIN_MODS[i]); }
			if (rt && rt.mods) {
				var list = typeof rt.mods.values === "function" ? Array.from(rt.mods.values())
					: (Array.isArray(rt.mods) ? rt.mods : Object.keys(rt.mods).map(function (k) { return rt.mods[k]; }));
				for (var j = 0; j < list.length; j++) { addMod(list[j]); }
			}
			if (trMods) {
				for (var t = 0; t < trMods.length; t++) { addMod(trMods[t]); }
			}
			if (emMods) {
				for (var k = 0; k < emMods.length; k++) {
					if (emMods[k] && emMods[k].enabled) { addMod(emMods[k]); }
				}
			}
			ctx._modContainerCache = { list: out, byId: byId };
			ctx._modContainerCacheKey = key;
			return ctx._modContainerCache;
		}
		function collectAllModContainers() { return getModContainersCache().list.slice(); }
		ctx.isModIdLoaded = function (id) { return !!getModContainersCache().byId[String(id || "")]; };

		ctx._queriedEntrypointKeys = Object.create(null);
		ctx._invokedCustomEntrypoints = Object.create(null);

		function buildEntrypointContainersFor(keyStr, typeCls, onlyModId) {
			var entries = (rt && rt._modEntrypoints && typeof rt._modEntrypoints.get === "function")
				? (rt._modEntrypoints.get(keyStr) || []) : [];
			var targetType = (typeCls && (typeCls._internalName || typeCls._name)) || "java/lang/Object";
			var out = [];
			for (var i = 0; i < entries.length; i++) {
				var e = entries[i];
				if (!e || !e.spec) { continue; }
				if (onlyModId && e.modId !== onlyModId) { continue; }
				var meta = ctx.makeObj("net/fabricmc/loader/api/metadata/ModMetadata", {
					_id: String(e.modId || ""), _name: String(e.modName || e.modId || ""),
					_version: String(e.modVersion || "1.0.0"), _description: ""
				});
				var provider = ctx.makeObj("net/fabricmc/loader/impl/ModContainerImpl", { _meta: meta });
				var container = ctx.makeObj("net/fabricmc/loader/api/entrypoint/EntrypointContainer", {
					_provider: provider, _spec: e.spec, _resolved: false, _instance: null
				});
				try {
					var inst = container.getEntrypoint();
					if (inst != null && (!targetType || targetType === "java/lang/Object" ||
						(rt && typeof rt.isInstanceOf === "function" ? rt.isInstanceOf(inst, targetType) : true))) {
						out.push({ entry: e, container: container, instance: inst });
					}
				} catch (epErr) {
					if (typeof console !== "undefined" && console.warn) {
						console.warn("[jvm-bridge] Custom entrypoint instantiate skipped (" + keyStr + ":" + e.spec + "):", epErr && epErr.message ? epErr.message : epErr);
					}
				}
			}
			return out;
		}

		ctx._replayCustomEntrypointsForMod = function (modRecord) {
			if (!modRecord || !modRecord.id || !rt || !rt._modEntrypoints) { return; }
			var mid = String(modRecord.id);
			var customDispatch = [
				{ key: "glitchcore", methods: ["onInitialize", "onInitializeClient"] },
				{ key: "terrablender", methods: ["onTerraBlenderInitialized"] }
			];
			for (var di = 0; di < customDispatch.length; di++) {
				var spec = customDispatch[di];
				var hostLoaded = ctx._queriedEntrypointKeys[spec.key] || (rt && rt.mods && typeof rt.mods.has === "function" && rt.mods.has(spec.key));
				if (!hostLoaded) { continue; }
				var matches = buildEntrypointContainersFor(spec.key, null, mid);
				for (var mi = 0; mi < matches.length; mi++) {
					var m = matches[mi];
					var dedupeKey = spec.key + "|" + mid + "|" + m.entry.spec;
					if (ctx._invokedCustomEntrypoints[dedupeKey]) { continue; }
					ctx._invokedCustomEntrypoints[dedupeKey] = true;
					var ranAny = false;
					for (var mni = 0; mni < spec.methods.length; mni++) {
						var mn = spec.methods[mni];
						try {
							var clsName = getClassNameOf(m.instance);
							var clsObj = clsName && typeof rt._resolveClassNoInit === "function" ? rt._resolveClassNoInit(clsName) : null;
							var hasMethod = clsObj && typeof rt._lookupMethodHierarchy === "function" &&
								rt._lookupMethodHierarchy(clsObj, mn, "()V", true);
							if (hasMethod) {
								rt.invokeVirtual(m.instance, mn, "()V", [], clsName);
								ranAny = true;
								// After a late-loaded GlitchCore mod runs onInitialize (registering its RegistryHelper registrars),
								// fire GlitchCoreFabric.postRegisterEvents() so its blocks/fluids/items register before onInitializeClient.
								if (spec.key === "glitchcore" && mn === "onInitialize") {
									var gcCls = typeof rt._resolveClassNoInit === "function" ? rt._resolveClassNoInit("glitchcore/fabric/core/GlitchCoreFabric") : null;
									if (gcCls && typeof rt.invokeStatic === "function") {
										try { rt.invokeStatic("glitchcore/fabric/core/GlitchCoreFabric", "postRegisterEvents", "()V", []); } catch (ePost) {
											if (typeof console !== "undefined" && console.warn) {
												console.warn("[jvm-bridge] GlitchCoreFabric.postRegisterEvents replay error:", ePost && ePost.message ? ePost.message : ePost);
											}
										}
									}
								}
							}
						} catch (eRun) {
							if (typeof console !== "undefined" && console.warn) {
								console.warn("[jvm-bridge] Custom entrypoint " + spec.key + ":" + m.entry.spec + "." + mn + " error:", eRun && eRun.message ? eRun.message : eRun);
							}
						}
					}
					if (ranAny && Array.isArray(modRecord.entrypointsRun)) {
						var tag = spec.key + ":" + m.entry.spec;
						if (modRecord.entrypointsRun.indexOf(tag) < 0) { modRecord.entrypointsRun.push(tag); }
					}
				}
			}
		};

		var mappingResolverSingleton = ctx.makeObj("net/fabricmc/loader/api/MappingResolver", {});
		var flMethods = {
			isModLoaded: function (id) {
				return !!getModContainersCache().byId[toJsStr(id)];
			},
			"isModLoaded(Ljava/lang/String;)Z": function (id) { return !!getModContainersCache().byId[toJsStr(id)]; },
			getConfigDir: function () { VFS.mkdirs("/config"); return ctx.makeObj("java/nio/file/Path", { _path: "/config" }); },
			"getConfigDir()Ljava/nio/file/Path;": function () { return flMethods.getConfigDir.call(this); },
			getGameDir: function () { return ctx.makeObj("java/nio/file/Path", { _path: "/" }); },
			"getGameDir()Ljava/nio/file/Path;": function () { return flMethods.getGameDir.call(this); },
			getAllMods: function () { return ctx.makeObj("java/util/ArrayList", { _arr: collectAllModContainers() }); },
			"getAllMods()Ljava/util/Collection;": function () { return flMethods.getAllMods.call(this); },
			getModContainer: function (id) {
				var found = getModContainersCache().byId[toJsStr(id)];
				return found ? ctx.nativeDefs["java/util/Optional"].staticMethods.of(found)
					: ctx.nativeDefs["java/util/Optional"].staticMethods.empty();
			},
			"getModContainer(Ljava/lang/String;)Ljava/util/Optional;": function (id) { return flMethods.getModContainer.call(this, id); },
			getEntrypointContainers: function (key, typeCls) {
				var k = toJsStr(key);
				ctx._queriedEntrypointKeys[k] = true;
				var matches = buildEntrypointContainersFor(k, typeCls, null);
				var containers = [];
				for (var i = 0; i < matches.length; i++) {
					ctx._invokedCustomEntrypoints[k + "|" + matches[i].entry.modId + "|" + matches[i].entry.spec] = true;
					containers.push(matches[i].container);
				}
				return ctx.makeObj("java/util/ArrayList", { _arr: containers });
			},
			"getEntrypointContainers(Ljava/lang/String;Ljava/lang/Class;)Ljava/util/List;": function (k, t) {
				return flMethods.getEntrypointContainers.call(this, k, t);
			},
			getEntrypoints: function (key, typeCls) {
				var k = toJsStr(key);
				ctx._queriedEntrypointKeys[k] = true;
				var matches = buildEntrypointContainersFor(k, typeCls, null);
				var eps = [];
				for (var i = 0; i < matches.length; i++) {
					ctx._invokedCustomEntrypoints[k + "|" + matches[i].entry.modId + "|" + matches[i].entry.spec] = true;
					eps.push(matches[i].instance);
				}
				return ctx.makeObj("java/util/ArrayList", { _arr: eps });
			},
			"getEntrypoints(Ljava/lang/String;Ljava/lang/Class;)Ljava/util/List;": function (k, t) {
				return flMethods.getEntrypoints.call(this, k, t);
			},
			invokeEntrypoints: function (key, typeCls, invoker) {
				var eps = flMethods.getEntrypoints.call(this, key, typeCls);
				var arr = eps && eps._arr ? eps._arr : [];
				for (var i = 0; i < arr.length; i++) {
					if (invoker) { invokeJavaCallback(rt, invoker, "accept", "(Ljava/lang/Object;)V", [arr[i]]); }
				}
			},
			"invokeEntrypoints(Ljava/lang/String;Ljava/lang/Class;Ljava/util/function/Consumer;)V": function (k, t, c) {
				flMethods.invokeEntrypoints.call(this, k, t, c);
			},
			getMappingResolver: function () { return mappingResolverSingleton; },
			"getMappingResolver()Lnet/fabricmc/loader/api/MappingResolver;": function () { return mappingResolverSingleton; },
			getLaunchArguments: function () { return makeObjectArray(rt, "Ljava/lang/String;", []); },
			getEnvironmentType: function () { return envStatics.CLIENT; },
			"getEnvironmentType()Lnet/fabricmc/api/EnvType;": function () { return envStatics.CLIENT; },
			isDevelopmentEnvironment: function () { return false; },
			"isDevelopmentEnvironment()Z": RET_FALSE,
			getObjectShare: function () {
				if (!ctx.fabricObjectShare) { ctx.fabricObjectShare = ctx.makeObj("java/util/HashMap", { _entries: [] }); }
				return ctx.fabricObjectShare;
			}
		};
		ctx.regClass("net/fabricmc/loader/api/FabricLoader", {
			isInterface: true,
			methods: flMethods,
			staticMethods: {
				getInstance: function () {
					if (!ctx.fabricLoaderSingleton) {
						var epMap = ctx.makeObj("java/util/HashMap", { _entries: [
							["main", ctx.makeObj("java/util/ArrayList", { _arr: [] })],
							["client", ctx.makeObj("java/util/ArrayList", { _arr: [] })],
							["preLaunch", ctx.makeObj("java/util/ArrayList", { _arr: [] })],
							["server", ctx.makeObj("java/util/ArrayList", { _arr: [] })]
						] });
						var epStorage = ctx.makeObj("net/fabricmc/loader/impl/entrypoint/EntrypointStorage", { entryMap: epMap });
						ctx.fabricLoaderSingleton = ctx.makeObj("net/fabricmc/loader/impl/FabricLoaderImpl", { entrypointStorage: epStorage });
					}
					return ctx.fabricLoaderSingleton;
				},
				"getInstance()Lnet/fabricmc/loader/api/FabricLoader;": function () {
					return ctx.nativeDefs["net/fabricmc/loader/api/FabricLoader"].staticMethods.getInstance();
				}
			}
		});
		ctx.regClass("net/fabricmc/loader/impl/ModContainerImpl", {
			interfaces: ["net/fabricmc/loader/api/ModContainer"],
			methods: ctx.nativeDefs["net/fabricmc/loader/api/ModContainer"].methods
		});
		ctx.regClass("net/fabricmc/loader/api/LanguageAdapter", {
			isInterface: true,
			methods: {
				create: function (_mod, val) {
					var cn = toJsStr(val).split("::")[0].replace(/\./g, "/");
					var inst = rt.newInstance(cn);
					rt.invokeSpecial(inst, cn, "<init>", "()V", []);
					return inst;
				}
			}
		});
		var defaultLangAdapterSingleton = ctx.makeObj("net/fabricmc/loader/impl/util/DefaultLanguageAdapter", {});
		ctx.regClass("net/fabricmc/loader/impl/util/DefaultLanguageAdapter", {
			interfaces: ["net/fabricmc/loader/api/LanguageAdapter"],
			statics: { INSTANCE: defaultLangAdapterSingleton },
			methods: ctx.nativeDefs["net/fabricmc/loader/api/LanguageAdapter"].methods
		});
		ctx.regClass("net/fabricmc/loader/impl/entrypoint/EntrypointStorage", {
			fields: { entryMap: null },
			methods: {
				getEntrypointContainers: function (k, t) { return flMethods.getEntrypointContainers.call(this, k, t); },
				getEntrypoints: function (k, t) { return flMethods.getEntrypoints.call(this, k, t); }
			}
		});
		ctx.regClass("net/fabricmc/loader/impl/entrypoint/EntrypointStorage$NewEntry", {
			methods: {
				"<init>": function (mod, adapter, value) { this._mod = mod; this._adapter = adapter; this._value = value; },
				"<init>(Lnet/fabricmc/loader/impl/ModContainerImpl;Lnet/fabricmc/loader/api/LanguageAdapter;Ljava/lang/String;)V": function (mod, adapter, value) {
					this._mod = mod; this._adapter = adapter; this._value = value;
				},
				getModContainer: function () { return this._mod; }
			}
		});
		var fabricLoaderImplSingleton = ctx.nativeDefs["net/fabricmc/loader/api/FabricLoader"].staticMethods.getInstance();
		ctx.regClass("net/fabricmc/loader/impl/FabricLoaderImpl", {
			interfaces: ["net/fabricmc/loader/api/FabricLoader"],
			fields: { entrypointStorage: null },
			statics: { INSTANCE: fabricLoaderImplSingleton },
			methods: flMethods,
			staticMethods: {
				getInstance: function () { return fabricLoaderImplSingleton; }
			}
		});
		ctx.regClass("net/fabricmc/loader/FabricLoader", {
			interfaces: ["net/fabricmc/loader/api/FabricLoader"],
			statics: { INSTANCE: fabricLoaderImplSingleton },
			methods: flMethods,
			staticMethods: {
				getInstance: function () { return fabricLoaderImplSingleton; }
			}
		});

		// Fabric invoker factories cast the listener array to T[]; an Object[] fails that checkcast.
		function eventArrayElemDesc(type) {
			var n = type && (type._internalName || type._name);
			return n ? "L" + String(n).replace(/\./g, "/") + ";" : "Ljava/lang/Object;";
		}
		function createFabricEvent(onReg, invokerFactory, eventType) {
			var ev = ctx.makeObj("net/fabricmc/fabric/api/event/Event", {
				_listeners: [],
				_fastListeners: [],
				_listenerModIds: [],
				_cachedInvoker: null,
				_onRegister: onReg || null,
				_invokerFactory: invokerFactory || null,
				_eventType: eventType || null,
				_ownerModId: (rt && rt.currentModId) ? String(rt.currentModId) : ""
			});
			if (!ctx._fabricEvents) { ctx._fabricEvents = []; }
			ctx._fabricEvents.push(ev);
			return ev;
		}
		var eventMethods = {
			register: function (a, b) {
				var listener = arguments.length >= 2 ? b : a;
				if (!this._listeners) { this._listeners = []; }
				if (!this._fastListeners) { this._fastListeners = []; }
				if (!this._listenerModIds) { this._listenerModIds = []; }
				if (listener) {
					this._listeners.push(listener);
					this._fastListeners.push(compileFastCallbackInvoker(rt, listener, ["run", "accept", "apply", "onEvent"], null, -1));
					this._listenerModIds.push((rt && rt.currentModId) ? String(rt.currentModId) : "");
					this._cachedInvoker = null;
					if (typeof this._onRegister === "function") { this._onRegister(listener); }
				}
			},
			"register(Ljava/lang/Object;)V": function (l) { eventMethods.register.call(this, l); },
			"register(Lnet/minecraft/resources/Identifier;Ljava/lang/Object;)V": function (p, l) { eventMethods.register.call(this, p, l); },
			"register(Lnet/minecraft/resources/ResourceLocation;Ljava/lang/Object;)V": function (p, l) { eventMethods.register.call(this, p, l); },
			invoker: function () {
				if (this._cachedInvoker) { return this._cachedInvoker; }
				var listeners = this._listeners || [];
				if (typeof this._invokerFactory === "function") {
					this._cachedInvoker = this._invokerFactory(listeners);
					return this._cachedInvoker;
				}
				if (this._invokerFactory && typeof this._invokerFactory === "object") {
					this._cachedInvoker = invokeJavaCallback(rt, this._invokerFactory, "apply", "(Ljava/lang/Object;)Ljava/lang/Object;",
						[makeObjectArray(rt, eventArrayElemDesc(this._eventType), listeners.slice())]);
					return this._cachedInvoker;
				}
				var fast = this._fastListeners || [];
				var invokeAll = function () {
					var res;
					for (var i = 0, n = fast.length; i < n; i++) {
						res = fast[i].apply(null, arguments);
					}
					return res;
				};
				// Boolean events (ALLOW_CHAT, ALLOW_COMMAND, ...) follow Fabric's array-backed invokers:
				// true unless a listener says false. Returning undefined with no listeners made fabric-api's
				// ClientPacketListener mixin cancel every chat message and command.
				var invokeModify = function (value) {
					var args = Array.prototype.slice.call(arguments);
					for (var i = 0, n = fast.length; i < n; i++) {
						var r = fast[i].apply(null, args);
						if (r !== undefined && r !== null) { args[0] = r; }
					}
					return args[0];
				};
				var invokeAllow = function () {
					for (var i = 0, n = fast.length; i < n; i++) {
						var r = fast[i].apply(null, arguments);
						if (r === false || r === 0) { return 0; }
					}
					return 1;
				};
				// Not every boolean event is allow-style: for cancel-style ones (ClientPreAttackCallback,
				// "return true to cancel") the empty answer is false. Answering true there made fabric-api
				// cancel every punch and block break.
				// Result-style events (AttackBlockCallback, UseItemCallback: InteractionResult; TriState events)
				// return the first answer that isn't the neutral one, else the neutral one, like Fabric's
				// array-backed invokers. Answering undefined made fabric-api cancel every attack.
				// Look the neutral value up with the descriptor compiled mixins use for the same getstatic:
				// without one the runtime returns undefined instead of the (stable) stand-in object, and
				// the mixin's "result != PASS" check then cancels.
				var neutralOf = function (cls, field, desc) {
					try { return rt.getStatic(cls, field, desc); } catch (e) { return null; }
				};
				var makeInvokeResult = function (cls, field, desc) {
					return function () {
						var neutral = neutralOf(cls, field, desc);
						for (var i = 0, n = fast.length; i < n; i++) {
							var r = fast[i].apply(null, arguments);
							if (r != null && r !== neutral) { return r; }
						}
						return neutral;
					};
				};
				var invokeInteraction = makeInvokeResult("net/minecraft/world/InteractionResult", "PASS", "Lnet/minecraft/world/InteractionResult$Pass;");
				var invokeTriState = makeInvokeResult("net/fabricmc/fabric/api/util/TriState", "DEFAULT", "Lnet/fabricmc/fabric/api/util/TriState;");
				var invokeCancel = function () {
					for (var i = 0, n = fast.length; i < n; i++) {
						var r = fast[i].apply(null, arguments);
						if (r === true || r === 1) { return 1; }
					}
					return 0;
				};
				// Java callers (fabric-api mixins) checkcast invoker() to the event's interface and call its
				// single method, so this stand-in passes any interface cast and answers every SAM lookup.
				var inv = {
					__cls: "java/lang/Object",
					__anySam: true,
					__samMethodMap: new Proxy({}, { get: function (_t, k) {
						if (typeof k !== "string") { return undefined; }
						if (k.slice(-2) === ")Z") { return /^(allow|before|onAllow)/.test(k) ? invokeAllow : invokeCancel; }
						if (k.endsWith(")Lnet/minecraft/world/InteractionResult;")) { return invokeInteraction; }
						if (k.endsWith(")Lnet/fabricmc/fabric/api/util/TriState;")) { return invokeTriState; }
						// MODIFY_* events return their (possibly edited) first argument: chain it through.
						var mDesc = /\((L[^;]+;)[^)]*\)(L[^;]+;)$/.exec(k);
						if (mDesc && mDesc[1] === mDesc[2]) { return invokeModify; }
						return invokeAll;
					} }),
					__listeners: listeners,
					invoke: invokeAll
				};
				this._cachedInvoker = inv;
				return inv;
			},
			"invoker()Ljava/lang/Object;": function () { return eventMethods.invoker.call(this); }
		};
		ctx.regClass("net/fabricmc/fabric/api/event/Event", { methods: eventMethods });
		ctx.regClass("net/fabricmc/fabric/api/event/EventFactory", {
			staticMethods: {
				createArrayBacked: function (type, invokerFactory) {
					return createFabricEvent(null, invokerFactory, type);
				},
				"createArrayBacked(Ljava/lang/Class;Ljava/util/function/Function;)Lnet/fabricmc/fabric/api/event/Event;": function (t, f) {
					return createFabricEvent(null, f, t);
				},
				"createArrayBacked(Ljava/lang/Class;Ljava/lang/Object;Ljava/util/function/Function;)Lnet/fabricmc/fabric/api/event/Event;": function (t, _empty, f) {
					return createFabricEvent(null, f, t);
				}
			}
		});

		function ensureTickStartHook() {
			if (ctx._unregTickStartHook) { return; }
			ctx._unregTickStartHook = registerHookOn(ctx, "__fabric_tick__", "tickStart", function (ev) {
				if (ctx.dispatchDepth === 0) {
					ctx.refreshStateCache(ev && ev.state, -1);
				}
				var fns = ctx._tickStartFns;
				var n = fns.length;
				if (n > 0) {
					var mc = getMinecraftInstance(ctx);
					var mids = ctx._tickStartModIds;
					for (var i = 0; i < n; i++) {
						try { fns[i](mc); } catch (eTick) { logHookErrorOnce(ctx, "tickStart", (mids && mids[i]) || "", eTick); }
					}
				}
				var wfns = ctx._worldTickStartFns;
				var wn = wfns.length;
				if (wn > 0) {
					var st = (ev && ev.state) || ctx.getGameState(false);
					if (st && st.inWorld) {
						var lvl = getLevelInstance(ctx);
						if (lvl) {
							var wmids = ctx._worldTickStartModIds;
							for (var j = 0; j < wn; j++) {
								try { wfns[j](lvl); } catch (eWTick) { logHookErrorOnce(ctx, "worldTickStart", (wmids && wmids[j]) || "", eWTick); }
							}
						}
					}
				}
			});
		}
		function ensureTickEndHook() {
			if (ctx._unregTickEndHook) { return; }
			ctx._unregTickEndHook = registerHookOn(ctx, "__fabric_tick__", "tickEnd", function (ev) {
				var fns = ctx._tickEndFns;
				var n = fns.length;
				if (n > 0) {
					var mc = getMinecraftInstance(ctx);
					var mids = ctx._tickEndModIds;
					for (var i = 0; i < n; i++) {
						try { fns[i](mc); } catch (eTick) { logHookErrorOnce(ctx, "tickEnd", (mids && mids[i]) || "", eTick); }
					}
				}
				var wfns = ctx._worldTickEndFns;
				var wn = wfns.length;
				if (wn > 0) {
					var st = (ev && ev.state) || ctx.getGameState(false);
					if (st && st.inWorld) {
						var lvl = getLevelInstance(ctx);
						if (lvl) {
							var wmids = ctx._worldTickEndModIds;
							for (var j = 0; j < wn; j++) {
								try { wfns[j](lvl); } catch (eWTick) { logHookErrorOnce(ctx, "worldTickEnd", (wmids && wmids[j]) || "", eWTick); }
							}
						}
					}
				}
			});
		}
		var tickStartEv = createFabricEvent(function (l) {
			var ownerId = (rt && rt.currentModId) || "__fabric_tick__";
			ctx.tickStartListeners.push(l);
			ctx._tickStartFns.push(compileFastCallbackInvoker(rt, l, ["onStartTick", "accept"], "(Lnet/minecraft/client/Minecraft;)V", 1));
			ctx._tickStartModIds.push(ownerId);
			ensureTickStartHook();
		});
		var tickEndEv = createFabricEvent(function (l) {
			var ownerId = (rt && rt.currentModId) || "__fabric_tick__";
			ctx.tickEndListeners.push(l);
			ctx._tickEndFns.push(compileFastCallbackInvoker(rt, l, ["onEndTick", "accept"], "(Lnet/minecraft/client/Minecraft;)V", 1));
			ctx._tickEndModIds.push(ownerId);
			ensureTickEndHook();
		});
		var worldTickStartEv = createFabricEvent(function (l) {
			var ownerId = (rt && rt.currentModId) || "__fabric_tick__";
			ctx.worldTickStartListeners.push(l);
			ctx._worldTickStartFns.push(compileFastCallbackInvoker(rt, l, ["onStartTick", "accept"], "(Lnet/minecraft/client/multiplayer/ClientLevel;)V", 1));
			ctx._worldTickStartModIds.push(ownerId);
			ensureTickStartHook();
		});
		var worldTickEndEv = createFabricEvent(function (l) {
			var ownerId = (rt && rt.currentModId) || "__fabric_tick__";
			ctx.worldTickEndListeners.push(l);
			ctx._worldTickEndFns.push(compileFastCallbackInvoker(rt, l, ["onEndTick", "accept"], "(Lnet/minecraft/client/multiplayer/ClientLevel;)V", 1));
			ctx._worldTickEndModIds.push(ownerId);
			ensureTickEndHook();
		});
		ctx.regClass("net/fabricmc/fabric/api/client/event/lifecycle/v1/ClientTickEvents", {
			statics: {
				START_CLIENT_TICK: tickStartEv,
				END_CLIENT_TICK: tickEndEv,
				START_WORLD_TICK: worldTickStartEv,
				END_WORLD_TICK: worldTickEndEv,
				START_LEVEL_TICK: worldTickStartEv,
				END_LEVEL_TICK: worldTickEndEv
			}
		});
		ctx.regClass("net/fabricmc/fabric/api/client/event/lifecycle/v1/ClientTickEvents$StartTick", { isInterface: true });
		ctx.regClass("net/fabricmc/fabric/api/client/event/lifecycle/v1/ClientTickEvents$EndTick", { isInterface: true });
		ctx.regClass("net/fabricmc/fabric/api/client/event/lifecycle/v1/ClientTickEvents$StartWorldTick", { isInterface: true });
		ctx.regClass("net/fabricmc/fabric/api/client/event/lifecycle/v1/ClientTickEvents$EndWorldTick", { isInterface: true });
		ctx.regClass("net/fabricmc/fabric/api/client/event/lifecycle/v1/ClientTickEvents$StartLevelTick", { isInterface: true });
		ctx.regClass("net/fabricmc/fabric/api/client/event/lifecycle/v1/ClientTickEvents$EndLevelTick", { isInterface: true });

		function ensureHudRenderHook() {
			if (ctx._unregHudHook) { return; }
			ctx._unregHudHook = registerHookOn(ctx, "__fabric_hud__", "hudRender", function (ev) {
				var fns = ctx._hudRenderFns;
				var n = fns.length;
				if (n === 0) { return; }
				var gg = (ev && ev.guiGraphics) || getGuiGraphicsInstance(ctx);
				var dt = (ev && ev.deltaTracker) || getDeltaTrackerInstance(ctx, ev && ev.tickDelta);
				var mids = ctx._hudRenderModIds;
				for (var i = 0; i < n; i++) {
					try { fns[i](gg, dt); } catch (eHud) { logHookErrorOnce(ctx, "hudRender", (mids && mids[i]) || "", eHud); }
				}
			});
		}
		function registerHudCb(l) {
			var ownerId = (rt && rt.currentModId) || "__fabric_hud__";
			ctx.hudCallbacks.push(l);
			ctx._hudRenderFns.push(compileFastCallbackInvoker(rt, l, ["onHudRender", "render", "accept"],
				"(Lnet/minecraft/client/gui/GuiGraphics;Lnet/minecraft/client/DeltaTracker;)V", 2));
			ctx._hudRenderModIds.push(ownerId);
			ensureHudRenderHook();
		}
		var hudEvent = createFabricEvent(registerHudCb);
		ctx.regClass("net/fabricmc/fabric/api/client/rendering/v1/HudRenderCallback", {
			isInterface: true,
			statics: { EVENT: hudEvent }
		});
		var hudElemRegStatics = {};
		addOverloads(hudElemRegStatics, function (a, b, c) {
			var elem = arguments.length >= 3 ? c : b;
			if (elem) { registerHudCb(elem); }
		}, ["attachElementBefore", "attachElementAfter", "addFirst", "addLast", "replaceElement"]);
		ctx.regClass("net/fabricmc/fabric/api/client/rendering/v1/hud/HudElementRegistry", { staticMethods: hudElemRegStatics });
		ctx.regClass("net/fabricmc/fabric/api/client/rendering/v1/hud/HudElement", { isInterface: true });

		function registerModKeyMapping(km) {
			if (km) {
				if (!km._modId && rt && rt.currentModId) { km._modId = String(rt.currentModId); }
				if (InputState.registeredMappings.indexOf(km) < 0) {
					InputState.registeredMappings.push(km);
				}
			}
			InputState.attachDomListeners();
			return km;
		}
		function getModBoundKey(km) {
			return km && typeof km.getDefaultKey === "function" ? km.getDefaultKey()
				: ctx.makeObj("com/mojang/blaze3d/platform/InputConstants$Key", { _type: "KEYSYM", _code: km ? (km._keyCode | 0) : -1 });
		}
		var kbhStatics = {};
		addOverloads(kbhStatics, registerModKeyMapping, [
			"registerKeyBinding", "registerKeyBinding(Lnet/minecraft/client/KeyMapping;)Lnet/minecraft/client/KeyMapping;",
			"registerKeyMapping", "registerKeyMapping(Lnet/minecraft/client/KeyMapping;)Lnet/minecraft/client/KeyMapping;"
		]);
		addOverloads(kbhStatics, getModBoundKey, [
			"getBoundKeyOf", "getBoundKeyOf(Lnet/minecraft/client/KeyMapping;)Lcom/mojang/blaze3d/platform/InputConstants$Key;"
		]);
		ctx.regClass("net/fabricmc/fabric/api/client/keybinding/v1/KeyBindingHelper", { staticMethods: kbhStatics });
		ctx.regClass("net/fabricmc/fabric/api/client/keymapping/v1/KeyMappingHelper", { staticMethods: kbhStatics });
		ctx.regClass("net/fabricmc/fabric/impl/client/keymapping/KeyMappingRegistryImpl", {
			staticMethods: {
				registerKeyMapping: registerModKeyMapping,
				"registerKeyMapping(Lnet/minecraft/client/KeyMapping;)Lnet/minecraft/client/KeyMapping;": registerModKeyMapping,
				process: function (arr) { return arr; }
			}
		});
		ctx.regClass("net/fabricmc/fabric/impl/client/keybinding/KeyBindingRegistryImpl", {
			staticMethods: {
				registerKeyBinding: registerModKeyMapping,
				"registerKeyBinding(Lnet/minecraft/client/KeyMapping;)Lnet/minecraft/client/KeyMapping;": registerModKeyMapping,
				process: function (arr) { return arr; }
			}
		});

		var noopFabricEv = createFabricEvent(function () {});
		function drainClientStarted(targetCtx) {
			if (!targetCtx || !targetCtx._clientStartedFns || targetCtx._clientStartedFns.length === 0) {
				if (targetCtx && targetCtx._unregClientStartedHook) {
					targetCtx._unregClientStartedHook();
					targetCtx._unregClientStartedHook = null;
				}
				return;
			}
			var queue = targetCtx._clientStartedFns.slice();
			targetCtx._clientStartedFns.length = 0;
			if (targetCtx._unregClientStartedHook) {
				targetCtx._unregClientStartedHook();
				targetCtx._unregClientStartedHook = null;
			}
			var mc = getMinecraftInstance(targetCtx);
			for (var i = 0; i < queue.length; i++) {
				var fn = typeof queue[i] === "function" ? queue[i] : (queue[i] && queue[i].fn);
				if (typeof fn === "function") {
					try { fn(mc); } catch (e) { logHookErrorOnce(targetCtx, "clientStarted", "", e); }
				}
			}
		}
		ctx._drainClientStarted = function () { drainClientStarted(ctx); };
		ctx._ensureClientStartedDrainHook = function () {
			if (!ctx._unregClientStartedHook) {
				ctx._unregClientStartedHook = registerHookOn(ctx, "__fabric_lifecycle__", "tickStart", function () { drainClientStarted(ctx); });
			}
		};
		var clientStartedEv = createFabricEvent(function (l) {
			if (l) {
				var ownerId = (rt && rt.currentModId) || "__fabric_lifecycle__";
				var inv = compileFastCallbackInvoker(rt, l, ["onClientStarted", "accept"], "(Lnet/minecraft/client/Minecraft;)V", 1);
				ctx._clientStartedFns = ctx._clientStartedFns || [];
				ctx._clientStartedFns.push({ modId: ownerId, fn: inv });
				ctx._ensureClientStartedDrainHook();
			}
		});
		var clientStoppingEv = createFabricEvent(function (l) {
			if (l) {
				var ownerId = (rt && rt.currentModId) || "__fabric_lifecycle__";
				var inv = compileFastCallbackInvoker(rt, l, ["onClientStopping", "accept"], "(Lnet/minecraft/client/Minecraft;)V", 1);
				registerHookOn(ctx, ownerId, "worldLeave", function () { inv(getMinecraftInstance(ctx)); });
			}
		});
		var srvStartEv = createFabricEvent(function (l) {
			if (l) {
				var ownerId = (rt && rt.currentModId) || "__fabric_srv__";
				var inv = compileFastCallbackInvoker(rt, l, ["onServerStarting", "onServerStarted", "accept"], "(Lnet/minecraft/server/MinecraftServer;)V", 1);
				registerHookOn(ctx, ownerId, "serverStart", function () { inv(resolveTargetLiveObject(ctx, "net/minecraft/server/MinecraftServer")); });
			}
		});
		var srvStopEv = createFabricEvent(function (l) {
			if (l) {
				var ownerId = (rt && rt.currentModId) || "__fabric_srv__";
				var inv = compileFastCallbackInvoker(rt, l, ["onServerStopping", "onServerStopped", "accept"], "(Lnet/minecraft/server/MinecraftServer;)V", 1);
				registerHookOn(ctx, ownerId, "worldLeave", function () { inv(resolveTargetLiveObject(ctx, "net/minecraft/server/MinecraftServer")); });
			}
		});
		var srvTickStartEv = createFabricEvent(function (l) {
			if (l) {
				var ownerId = (rt && rt.currentModId) || "__fabric_srv_tick__";
				var inv = compileFastCallbackInvoker(rt, l, ["onStartTick", "accept"], null, 1);
				registerHookOn(ctx, ownerId, "tickStart", function () {
					if (ctx.getGameState(false).inWorld) { inv(resolveTargetLiveObject(ctx, "net/minecraft/server/MinecraftServer")); }
				});
			}
		});
		var srvTickEndEv = createFabricEvent(function (l) {
			if (l) {
				var ownerId = (rt && rt.currentModId) || "__fabric_srv_tick__";
				var inv = compileFastCallbackInvoker(rt, l, ["onEndTick", "accept"], null, 1);
				registerHookOn(ctx, ownerId, "tickEnd", function () {
					if (ctx.getGameState(false).inWorld) { inv(resolveTargetLiveObject(ctx, "net/minecraft/server/MinecraftServer")); }
				});
			}
		});
		var srvWorldTickStartEv = createFabricEvent(function (l) {
			if (l) {
				var ownerId = (rt && rt.currentModId) || "__fabric_srv_tick__";
				var inv = compileFastCallbackInvoker(rt, l, ["onStartTick", "accept"], null, 1);
				registerHookOn(ctx, ownerId, "tickStart", function () {
					if (ctx.getGameState(false).inWorld) { inv(resolveTargetLiveObject(ctx, "net/minecraft/server/level/ServerLevel")); }
				});
			}
		});
		var srvWorldTickEndEv = createFabricEvent(function (l) {
			if (l) {
				var ownerId = (rt && rt.currentModId) || "__fabric_srv_tick__";
				var inv = compileFastCallbackInvoker(rt, l, ["onEndTick", "accept"], null, 1);
				registerHookOn(ctx, ownerId, "tickEnd", function () {
					if (ctx.getGameState(false).inWorld) { inv(resolveTargetLiveObject(ctx, "net/minecraft/server/level/ServerLevel")); }
				});
			}
		});
		var itemTooltipEv = createFabricEvent(function (l) {
			if (l) {
				var ownerId = (rt && rt.currentModId) || "__fabric_tooltip__";
				var inv = compileFastCallbackInvoker(rt, l, ["getTooltip", "accept"], null, 4);
				registerHookOn(ctx, ownerId, "tooltipRender", function (ev) {
					var stack = (ev && ev.itemStack) || ctx.emptyItemStack;
					var lines = (ev && ev.list) || makeJavaList(ctx, []);
					inv(stack, null, null, lines);
				});
			}
		});
		ctx.regClass("net/fabricmc/fabric/api/client/event/lifecycle/v1/ClientLifecycleEvents", {
			statics: { CLIENT_STARTED: clientStartedEv, CLIENT_STOPPING: clientStoppingEv }
		});
		ctx.regClass("net/fabricmc/fabric/api/client/event/lifecycle/v1/ClientLifecycleEvents$ClientStarted", { isInterface: true });
		ctx.regClass("net/fabricmc/fabric/api/client/event/lifecycle/v1/ClientLifecycleEvents$ClientStopping", { isInterface: true });
		ctx.regClass("net/fabricmc/fabric/api/event/lifecycle/v1/ServerLifecycleEvents", {
			statics: {
				SERVER_STARTING: srvStartEv, SERVER_STARTED: srvStartEv, SERVER_STOPPING: srvStopEv,
				SERVER_STOPPED: srvStopEv, SYNC_DATA_PACK_CONTENTS: noopFabricEv, START_DATA_PACK_RELOAD: noopFabricEv,
				END_DATA_PACK_RELOAD: noopFabricEv, BEFORE_SAVE: noopFabricEv, AFTER_SAVE: noopFabricEv
			}
		});
		ctx.regClass("net/fabricmc/fabric/api/event/lifecycle/v1/ServerTickEvents", {
			statics: { START_SERVER_TICK: srvTickStartEv, END_SERVER_TICK: srvTickEndEv, START_WORLD_TICK: srvWorldTickStartEv, END_WORLD_TICK: srvWorldTickEndEv, START_LEVEL_TICK: srvWorldTickStartEv, END_LEVEL_TICK: srvWorldTickEndEv }
		});
		var clientEntLoadEv = createFabricEvent(function (l) {
			if (l) {
				var ownerId = (rt && rt.currentModId) || "__fabric_ent__";
				var inv = compileFastCallbackInvoker(rt, l, ["onLoad", "accept"], null, 2);
				registerHookOn(ctx, ownerId, "entityLoad", function (ev) {
					inv((ev && ev.entity) || getPlayerInstance(ctx), (ev && ev.level) || getLevelInstance(ctx));
				});
			}
		});
		var clientEntUnloadEv = createFabricEvent(function (l) {
			if (l) {
				var ownerId = (rt && rt.currentModId) || "__fabric_ent__";
				var inv = compileFastCallbackInvoker(rt, l, ["onUnload", "accept"], null, 2);
				registerHookOn(ctx, ownerId, "entityUnload", function (ev) {
					inv((ev && ev.entity) || getPlayerInstance(ctx), (ev && ev.level) || getLevelInstance(ctx));
				});
			}
		});
		ctx.regClass("net/fabricmc/fabric/api/client/event/lifecycle/v1/ClientEntityEvents", {
			statics: { ENTITY_LOAD: clientEntLoadEv, ENTITY_UNLOAD: clientEntUnloadEv }
		});
		ctx.regClass("net/fabricmc/fabric/api/client/event/lifecycle/v1/ClientChunkEvents", {
			statics: { CHUNK_LOAD: noopFabricEv, CHUNK_UNLOAD: noopFabricEv }
		});
		ctx.regClass("net/fabricmc/fabric/api/client/item/v1/ItemTooltipCallback", {
			isInterface: true,
			statics: { EVENT: itemTooltipEv }
		});

		// Bridge-protected Fabric API Registry / Transfer / ResourceConditions / Biome / Rendering / ItemGroup APIs
		// Registering these in nativeClasses ensures fabric-api-*.jar JiJ internals never crash on un-woven MC internals.
		var regAttrNames = ["SYNCED", "MODDED", "OPTIONAL"];
		var regAttrStatics = {};
		ctx.regClass("net/fabricmc/fabric/api/event/registry/RegistryAttribute", { superName: "java/lang/Enum", statics: regAttrStatics });
		for (var rai = 0; rai < regAttrNames.length; rai++) {
			var rao = ctx.makeObj("net/fabricmc/fabric/api/event/registry/RegistryAttribute", { _enumName: regAttrNames[rai], _ordinal: rai });
			regAttrStatics[regAttrNames[rai]] = rao;
			ctx.setStaticField("net/fabricmc/fabric/api/event/registry/RegistryAttribute", regAttrNames[rai], rao);
		}
		var syncOptNames = ["SKIP_WHEN_EMPTY"];
		var syncOptStatics = {};
		ctx.regClass("net/fabricmc/fabric/api/event/registry/DynamicRegistries$SyncOption", { superName: "java/lang/Enum", statics: syncOptStatics });
		for (var soi = 0; soi < syncOptNames.length; soi++) {
			var soo = ctx.makeObj("net/fabricmc/fabric/api/event/registry/DynamicRegistries$SyncOption", { _enumName: syncOptNames[soi], _ordinal: soi });
			syncOptStatics[syncOptNames[soi]] = soo;
			ctx.setStaticField("net/fabricmc/fabric/api/event/registry/DynamicRegistries$SyncOption", syncOptNames[soi], soo);
		}
		ctx._dynamicRegistries = ctx._dynamicRegistries || Object.create(null);
		ctx.regClass("net/fabricmc/fabric/api/event/registry/DynamicRegistries", {
			staticMethods: {
				register: function (key, codec) {
					var k = key && key._id ? javaToString(rt, key._id) : String(key);
					ctx._dynamicRegistries[k] = { key: key, codec: codec, synced: false, _modId: (rt && rt.currentModId) ? String(rt.currentModId) : "" };
				},
				registerSynced: function (key, codec) {
					var k = key && key._id ? javaToString(rt, key._id) : String(key);
					ctx._dynamicRegistries[k] = { key: key, codec: codec, synced: true, _modId: (rt && rt.currentModId) ? String(rt.currentModId) : "" };
				},
				getDynamicRegistries: function () { return ctx.makeObj("java/util/ArrayList", { _arr: [] }); }
			}
		});
		ctx.regClass("net/fabricmc/fabric/api/event/registry/FabricRegistry", {
			isInterface: true,
			methods: {
				getAttributes: function () { return ctx.makeObj("java/util/HashSet", { _arr: [] }); },
				getEntryAddedEvent: function () { return this._addedEv || (this._addedEv = createFabricEvent(null)); },
				getEntryRemovedEvent: function () { return this._removedEv || (this._removedEv = createFabricEvent(null)); }
			}
		});
		ctx.regClass("net/fabricmc/fabric/api/event/registry/RegistryEntryAddedCallback", {
			isInterface: true,
			staticMethods: {
				event: function (reg) {
					if (reg && typeof reg.getEntryAddedEvent === "function") { return reg.getEntryAddedEvent(); }
					if (reg) { return reg._addedEv || (reg._addedEv = createFabricEvent(null)); }
					return noopFabricEv;
				}
			}
		});
		ctx.regClass("net/fabricmc/fabric/api/event/registry/RegistryEntryRemovedCallback", {
			isInterface: true,
			staticMethods: {
				event: function (reg) {
					if (reg && typeof reg.getEntryRemovedEvent === "function") { return reg.getEntryRemovedEvent(); }
					if (reg) { return reg._removedEv || (reg._removedEv = createFabricEvent(null)); }
					return noopFabricEv;
				}
			}
		});
		ctx._customRegistries = ctx._customRegistries || Object.create(null);
		ctx.regClass("net/fabricmc/fabric/api/event/registry/FabricRegistryBuilder", {
			methods: {
				attribute: RET_THIS,
				buildAndRegister: function () {
					var rk = this._key;
					var keyStr = rk && rk._id ? javaToString(rt, rk._id) : String(rk || "custom");
					var reg = ctx.makeObj("net/minecraft/core/MappedRegistry", {
						_regName: keyStr,
						_key: rk,
						_modId: (rt && rt.currentModId) ? String(rt.currentModId) : "",
						_map: ctx.makeObj("java/util/LinkedHashMap", { _entries: [] }),
						_addedEv: createFabricEvent(null)
					});
					ctx._customRegistries[keyStr] = reg;
					return reg;
				}
			},
			staticMethods: {
				create: function (key) { return ctx.makeObj("net/fabricmc/fabric/api/event/registry/FabricRegistryBuilder", { _key: key }); },
				createSimple: function (a, b) { return ctx.makeObj("net/fabricmc/fabric/api/event/registry/FabricRegistryBuilder", { _key: arguments.length >= 2 ? b : a }); },
				createDefaulted: function (a, b) { return ctx.makeObj("net/fabricmc/fabric/api/event/registry/FabricRegistryBuilder", { _key: arguments.length >= 2 ? b : a }); },
				from: function (reg) { return ctx.makeObj("net/fabricmc/fabric/api/event/registry/FabricRegistryBuilder", { _reg: reg }); }
			}
		});
		ctx.regClass("net/fabricmc/fabric/api/registry/StrippableBlockRegistry", { staticMethods: { register: NOOP_FN } });
		ctx.regClass("net/fabricmc/fabric/api/registry/CompostingChanceRegistry", {
			isInterface: true,
			statics: { INSTANCE: null },
			methods: { add: NOOP_FN, remove: NOOP_FN, get: function () { return 0; }, clear: NOOP_FN }
		});
		ctx.setStaticField("net/fabricmc/fabric/api/registry/CompostingChanceRegistry", "INSTANCE", ctx.makeObj("net/fabricmc/fabric/api/registry/CompostingChanceRegistry", {}));
		ctx.regClass("net/fabricmc/fabric/api/registry/FlammableBlockRegistry", {
			isInterface: true,
			methods: { add: NOOP_FN, remove: NOOP_FN, clear: NOOP_FN },
			staticMethods: { getDefaultInstance: function () { return ctx.makeObj("net/fabricmc/fabric/api/registry/FlammableBlockRegistry", {}); } }
		});
		ctx.regClass("net/fabricmc/fabric/api/registry/FuelRegistry", {
			isInterface: true,
			statics: { INSTANCE: null },
			methods: { add: NOOP_FN, remove: NOOP_FN, get: RET_NULL }
		});
		ctx.setStaticField("net/fabricmc/fabric/api/registry/FuelRegistry", "INSTANCE", ctx.makeObj("net/fabricmc/fabric/api/registry/FuelRegistry", {}));
		ctx.regClass("net/fabricmc/fabric/api/registry/FuelRegistryEvents", { statics: { BUILD: noopFabricEv, EXCLUSIONS: noopFabricEv } });
		ctx.regClass("net/fabricmc/fabric/api/registry/OxidizableBlocksRegistry", { staticMethods: { registerOxidizableBlockPair: NOOP_FN, registerWaxableBlockPair: NOOP_FN } });
		ctx.regClass("net/fabricmc/fabric/api/registry/TillableBlockRegistry", { staticMethods: { register: NOOP_FN } });
		ctx.regClass("net/fabricmc/fabric/api/registry/FabricBrewingRecipeRegistryBuilder", { statics: { BUILD: noopFabricEv } });
		ctx.regClass("net/fabricmc/fabric/api/registry/VillagerInteractionRegistries", { staticMethods: { registerCollectable: NOOP_FN, registerCompostable: NOOP_FN, registerFood: NOOP_FN } });
		ctx.regClass("net/fabricmc/fabric/api/registry/LandPathNodeTypesRegistry", { staticMethods: { register: NOOP_FN, registerDynamic: NOOP_FN } });
		ctx.regClass("net/fabricmc/fabric/api/itemgroup/v1/FabricItemGroupEntries", {
			methods: { accept: NOOP_FN, addAfter: NOOP_FN, addBefore: NOOP_FN, prepend: NOOP_FN }
		});
		ctx.regClass("net/fabricmc/fabric/api/itemgroup/v1/ItemGroupEvents", {
			statics: { MODIFY_ENTRIES_ALL: noopFabricEv },
			staticMethods: { modifyEntriesEvent: function () { return noopFabricEv; } }
		});
		ctx.regClass("net/fabricmc/fabric/api/itemgroup/v1/FabricItemGroup", {
			staticMethods: { builder: function () { return ctx.makeObj("net/minecraft/world/item/CreativeModeTab$Builder", {}); } }
		});
		ctx.regClass("net/fabricmc/fabric/api/creativetab/v1/CreativeModeTabEvents", {
			statics: { MODIFY_OUTPUT_ALL: noopFabricEv },
			staticMethods: { modifyOutputEvent: function () { return noopFabricEv; } }
		});
		ctx.regClass("net/fabricmc/fabric/api/creativetab/v1/FabricCreativeModeTab", {
			staticMethods: { builder: function () { return ctx.makeObj("net/minecraft/world/item/CreativeModeTab$Builder", {}); } }
		});
		var modPhaseNames = ["ADDITIONS", "REMOVALS", "REPLACEMENTS", "POST_PROCESSING"];
		var modPhaseStatics = {};
		ctx.regClass("net/fabricmc/fabric/api/biome/v1/ModificationPhase", { superName: "java/lang/Enum", statics: modPhaseStatics });
		for (var mpi = 0; mpi < modPhaseNames.length; mpi++) {
			var mpo = ctx.makeObj("net/fabricmc/fabric/api/biome/v1/ModificationPhase", { _enumName: modPhaseNames[mpi], _ordinal: mpi });
			modPhaseStatics[modPhaseNames[mpi]] = mpo;
			ctx.setStaticField("net/fabricmc/fabric/api/biome/v1/ModificationPhase", modPhaseNames[mpi], mpo);
		}
		ctx.regClass("net/fabricmc/fabric/api/biome/v1/BiomeModification", {
			methods: { add: RET_THIS }
		});
		var biomeModObj = ctx.makeObj("net/fabricmc/fabric/api/biome/v1/BiomeModification", {});
		ctx.regClass("net/fabricmc/fabric/api/biome/v1/BiomeModifications", {
			staticMethods: {
				create: function () { return biomeModObj; },
				addFeature: NOOP_FN, addCarver: NOOP_FN, addSpawn: NOOP_FN
			}
		});
		var dummyPred = { __cls: "java/util/function/Predicate", __interfaces: ["java/util/function/Predicate"], test: function () { return 1; }, "test(Ljava/lang/Object;)Z": RET_TRUE };
		ctx.regClass("net/fabricmc/fabric/api/biome/v1/BiomeSelectors", {
			staticMethods: {
				all: function () { return dummyPred; }, foundInOverworld: function () { return dummyPred; },
				foundInTheNether: function () { return dummyPred; }, foundInTheEnd: function () { return dummyPred; },
				tag: function () { return dummyPred; }, includeByKey: function () { return dummyPred; },
				excludeByKey: function () { return dummyPred; }, categories: function () { return dummyPred; },
				spawnsOneOf: function () { return dummyPred; }
			}
		});
		ctx._resourceConditions = ctx._resourceConditions || Object.create(null);
		ctx.regClass("net/fabricmc/fabric/api/resource/conditions/v1/ResourceCondition", { isInterface: true });
		ctx.regClass("net/fabricmc/fabric/api/resource/conditions/v1/ResourceConditionType", {
			isInterface: true,
			methods: { id: function () { return this._id; }, codec: function () { return this._codec; } },
			staticMethods: {
				create: function (id, codec) { return ctx.makeObj("net/fabricmc/fabric/api/resource/conditions/v1/ResourceConditionType", { _id: id, _codec: codec }); }
			}
		});
		ctx.regClass("net/fabricmc/fabric/api/resource/conditions/v1/ResourceConditions", {
			staticMethods: {
				register: function (type) {
					var k = type && type._id ? javaToString(rt, type._id) : String(type);
					if (type && typeof type === "object" && rt && rt.currentModId) { type._modId = String(rt.currentModId); }
					ctx._resourceConditions[k] = type;
				},
				get: function (id) { return ctx._resourceConditions[javaToString(rt, id)] || null; },
				allModsLoaded: function () { return ctx.makeObj("net/fabricmc/fabric/api/resource/conditions/v1/ResourceCondition", {}); },
				anyModsLoaded: function () { return ctx.makeObj("net/fabricmc/fabric/api/resource/conditions/v1/ResourceCondition", {}); },
				not: function (c) { return c; },
				and: function () { return ctx.makeObj("net/fabricmc/fabric/api/resource/conditions/v1/ResourceCondition", {}); },
				or: function () { return ctx.makeObj("net/fabricmc/fabric/api/resource/conditions/v1/ResourceCondition", {}); }
			}
		});
		var apiLookupMethods = {
			find: RET_NULL,
			registerForBlocks: NOOP_FN, registerForBlockEntity: NOOP_FN, registerForBlockEntities: NOOP_FN,
			registerSelf: NOOP_FN, registerFallback: NOOP_FN,
			registerForItems: NOOP_FN, registerForEntities: NOOP_FN, registerForEntity: NOOP_FN,
			getId: function () { return this._id || null; }
		};
		ctx.regClass("net/fabricmc/fabric/api/lookup/v1/block/BlockApiLookup", {
			isInterface: true, methods: apiLookupMethods,
			staticMethods: { get: function (id) { return ctx.makeObj("net/fabricmc/fabric/api/lookup/v1/block/BlockApiLookup", { _id: id }); } }
		});
		ctx.regClass("net/fabricmc/fabric/api/lookup/v1/entity/EntityApiLookup", {
			isInterface: true, methods: apiLookupMethods,
			staticMethods: { get: function (id) { return ctx.makeObj("net/fabricmc/fabric/api/lookup/v1/entity/EntityApiLookup", { _id: id }); } }
		});
		ctx.regClass("net/fabricmc/fabric/api/lookup/v1/item/ItemApiLookup", {
			isInterface: true, methods: apiLookupMethods,
			staticMethods: { get: function (id) { return ctx.makeObj("net/fabricmc/fabric/api/lookup/v1/item/ItemApiLookup", { _id: id }); } }
		});
		var itemStorageLookup = ctx.makeObj("net/fabricmc/fabric/api/lookup/v1/block/BlockApiLookup", { _id: "fabric:sided_item_storage" });
		var fluidStorageLookup = ctx.makeObj("net/fabricmc/fabric/api/lookup/v1/block/BlockApiLookup", { _id: "fabric:sided_fluid_storage" });
		var fluidItemLookup = ctx.makeObj("net/fabricmc/fabric/api/lookup/v1/item/ItemApiLookup", { _id: "fabric:item_fluid_storage" });
		ctx.regClass("net/fabricmc/fabric/api/transfer/v1/item/ItemStorage", { statics: { SIDED: itemStorageLookup } });
		ctx.regClass("net/fabricmc/fabric/api/transfer/v1/fluid/FluidStorage", { statics: { SIDED: fluidStorageLookup, ITEM: fluidItemLookup } });
		var dynFabricEventClasses = [
			"net/fabricmc/fabric/api/loot/v3/LootTableEvents",
			"net/fabricmc/fabric/api/loot/v2/LootTableEvents",
			"net/fabricmc/fabric/api/event/player/BlockEvents",
			"net/fabricmc/fabric/api/event/player/ItemEvents",
			"net/fabricmc/fabric/api/event/player/PlayerPickItemEvents",
			"net/fabricmc/fabric/api/message/v1/ServerMessageEvents",
			"net/fabricmc/fabric/api/networking/v1/EntityTrackingEvents",
			"net/fabricmc/fabric/api/entity/event/v1/EntitySleepEvents"
		];
		for (var dfi = 0; dfi < dynFabricEventClasses.length; dfi++) {
			ctx.regClass(dynFabricEventClasses[dfi], {});
			ctx.setDynamicStaticFields(dynFabricEventClasses[dfi], function () { return noopFabricEv; });
		}
		ctx.regClass("net/fabricmc/fabric/api/client/rendering/v1/EntityRendererRegistry", { staticMethods: { register: NOOP_FN } });
		ctx.regClass("net/fabricmc/fabric/api/client/rendering/v1/EntityModelLayerRegistry", { staticMethods: { registerModelLayer: NOOP_FN } });
		ctx.regClass("net/fabricmc/fabric/api/client/rendering/v1/BlockEntityRendererRegistry", { staticMethods: { register: NOOP_FN } });
		ctx.regClass("net/fabricmc/fabric/api/client/rendering/v1/LivingEntityFeatureRendererRegistrationCallback", { isInterface: true, statics: { EVENT: noopFabricEv } });
		ctx.regClass("net/fabricmc/fabric/api/client/rendering/v1/TooltipComponentCallback", { isInterface: true, statics: { EVENT: noopFabricEv } });
		ctx.regClass("net/fabricmc/fabric/api/client/rendering/v1/DimensionRenderingRegistry", { staticMethods: { registerSkyRenderer: NOOP_FN, registerCloudRenderer: NOOP_FN, registerWeatherRenderer: NOOP_FN, registerDimensionEffects: NOOP_FN } });
		ctx.regClass("net/fabricmc/fabric/api/client/rendering/v1/BuiltinItemRendererRegistry", { isInterface: true, statics: { INSTANCE: null }, methods: { register: NOOP_FN, get: RET_NULL } });
		ctx.setStaticField("net/fabricmc/fabric/api/client/rendering/v1/BuiltinItemRendererRegistry", "INSTANCE", ctx.makeObj("net/fabricmc/fabric/api/client/rendering/v1/BuiltinItemRendererRegistry", {}));
		ctx.regClass("net/fabricmc/fabric/api/client/rendering/v1/ColorProviderRegistry", {
			isInterface: true,
			statics: { BLOCK: null, ITEM: null },
			methods: { register: NOOP_FN, get: RET_NULL }
		});
		var colorProvObj = ctx.makeObj("net/fabricmc/fabric/api/client/rendering/v1/ColorProviderRegistry", {});
		ctx.setStaticField("net/fabricmc/fabric/api/client/rendering/v1/ColorProviderRegistry", "BLOCK", colorProvObj);
		ctx.setStaticField("net/fabricmc/fabric/api/client/rendering/v1/ColorProviderRegistry", "ITEM", colorProvObj);
		ctx.regClass("net/fabricmc/fabric/api/blockrenderlayer/v1/BlockRenderLayerMap", {
			isInterface: true,
			statics: { INSTANCE: null },
			methods: { putBlock: NOOP_FN, putBlocks: NOOP_FN, putFluid: NOOP_FN, putFluids: NOOP_FN }
		});
		var blockLayerMapObj = ctx.makeObj("net/fabricmc/fabric/api/blockrenderlayer/v1/BlockRenderLayerMap", {});
		ctx.setStaticField("net/fabricmc/fabric/api/blockrenderlayer/v1/BlockRenderLayerMap", "INSTANCE", blockLayerMapObj);
		ctx.regClass("net/fabricmc/fabric/api/client/rendering/v1/BlockRenderLayerMap", {
			staticMethods: { putBlock: NOOP_FN, putBlocks: NOOP_FN, putFluid: NOOP_FN, putFluids: NOOP_FN }
		});
		ctx.regClass("net/fabricmc/fabric/api/client/render/fluid/v1/FluidRenderingRegistry", {
			staticMethods: { register: NOOP_FN, get: RET_NULL }
		});
		ctx.regClass("net/fabricmc/fabric/api/recipe/v1/sync/RecipeSynchronization", {
			staticMethods: { synchronizeRecipeSerializer: NOOP_FN }
		});
		var pfrObj = null;
		ctx.regClass("net/fabricmc/fabric/api/client/particle/v1/ParticleFactoryRegistry", {
			isInterface: true,
			methods: { register: NOOP_FN },
			staticMethods: { getInstance: function () { return pfrObj; } }
		});
		pfrObj = ctx.makeObj("net/fabricmc/fabric/api/client/particle/v1/ParticleFactoryRegistry", {});
		ctx.regClass("net/fabricmc/fabric/api/object/builder/v1/block/entity/FabricBlockEntityTypeBuilder", {
			methods: {
				addBlock: RET_THIS, addBlocks: RET_THIS,
				build: function () { return ctx.makeObj("net/minecraft/world/level/block/entity/BlockEntityType", {}); }
			},
			staticMethods: { create: function () { return ctx.makeObj("net/fabricmc/fabric/api/object/builder/v1/block/entity/FabricBlockEntityTypeBuilder", {}); } }
		});
		ctx.regClass("net/fabricmc/fabric/api/object/builder/v1/entity/FabricDefaultAttributeRegistry", { staticMethods: { register: NOOP_FN } });
		ctx.regClass("net/minecraft/world/inventory/MenuType", {
			methods: { "<init>": function (s, f) { this._supplier = s; this._features = f; } }
		});
		ctx.regClass("net/fabricmc/fabric/api/screenhandler/v1/ExtendedScreenHandlerType", {
			superName: "net/minecraft/world/inventory/MenuType",
			methods: { "<init>": NOOP_FN }
		});
		ctx.regClass("net/fabricmc/fabric/api/menu/v1/ExtendedMenuType", {
			superName: "net/minecraft/world/inventory/MenuType",
			methods: { "<init>": NOOP_FN }
		});

		var ptrPlayC2S = null, ptrPlayS2C = null, ptrCfgC2S = null, ptrCfgS2C = null;
		function ptrRegisterImpl(type, codec) {
			if (!this._map) { this._map = Object.create(null); }
			var key = type && type.id ? javaToString(rt, type.id) : String(type);
			var tac = ctx.makeObj("net/minecraft/network/protocol/common/custom/CustomPacketPayload$TypeAndCodec", { _type: type, _codec: codec, type: type, codec: codec });
			this._map[key] = tac;
			return tac;
		}
		ctx.regClass("net/fabricmc/fabric/api/networking/v1/PayloadTypeRegistry", {
			isInterface: true,
			methods: {
				register: ptrRegisterImpl,
				registerLarge: ptrRegisterImpl
			},
			staticMethods: {
				playC2S: function () { return ptrPlayC2S; },
				"playC2S()Lnet/fabricmc/fabric/api/networking/v1/PayloadTypeRegistry;": function () { return ptrPlayC2S; },
				serverboundPlay: function () { return ptrPlayC2S; },
				"serverboundPlay()Lnet/fabricmc/fabric/api/networking/v1/PayloadTypeRegistry;": function () { return ptrPlayC2S; },
				playS2C: function () { return ptrPlayS2C; },
				"playS2C()Lnet/fabricmc/fabric/api/networking/v1/PayloadTypeRegistry;": function () { return ptrPlayS2C; },
				clientboundPlay: function () { return ptrPlayS2C; },
				"clientboundPlay()Lnet/fabricmc/fabric/api/networking/v1/PayloadTypeRegistry;": function () { return ptrPlayS2C; },
				configurationC2S: function () { return ptrCfgC2S; },
				"configurationC2S()Lnet/fabricmc/fabric/api/networking/v1/PayloadTypeRegistry;": function () { return ptrCfgC2S; },
				serverboundConfiguration: function () { return ptrCfgC2S; },
				"serverboundConfiguration()Lnet/fabricmc/fabric/api/networking/v1/PayloadTypeRegistry;": function () { return ptrCfgC2S; },
				configurationS2C: function () { return ptrCfgS2C; },
				"configurationS2C()Lnet/fabricmc/fabric/api/networking/v1/PayloadTypeRegistry;": function () { return ptrCfgS2C; },
				clientboundConfiguration: function () { return ptrCfgS2C; },
				"clientboundConfiguration()Lnet/fabricmc/fabric/api/networking/v1/PayloadTypeRegistry;": function () { return ptrCfgS2C; }
			}
		});
		ptrPlayC2S = ctx.makeObj("net/fabricmc/fabric/api/networking/v1/PayloadTypeRegistry", { _map: Object.create(null) });
		ptrPlayS2C = ctx.makeObj("net/fabricmc/fabric/api/networking/v1/PayloadTypeRegistry", { _map: Object.create(null) });
		ptrCfgC2S = ctx.makeObj("net/fabricmc/fabric/api/networking/v1/PayloadTypeRegistry", { _map: Object.create(null) });
		ptrCfgS2C = ctx.makeObj("net/fabricmc/fabric/api/networking/v1/PayloadTypeRegistry", { _map: Object.create(null) });
		var preAttackEv = createFabricEvent(function (l) {
			if (l) {
				var ownerId = (rt && rt.currentModId) || "__fabric_attack__";
				var inv = compileFastCallbackInvoker(rt, l, ["onClientPlayerPreAttack", "accept"], null, 3);
				registerHookOn(ctx, ownerId, "clientLeftClick", function (ev) {
					if (inv(getMinecraftInstance(ctx), getPlayerInstance(ctx), 0) && ev) { ev.cancelled = true; }
				});
			}
		});
		ctx.regClass("net/fabricmc/fabric/api/event/client/player/ClientPreAttackCallback", { isInterface: true, statics: { EVENT: preAttackEv } });
		ctx.regClass("net/fabricmc/fabric/api/command/v2/CommandRegistrationCallback", { isInterface: true, statics: { EVENT: noopFabricEv } });
		ctx.regClass("net/fabricmc/fabric/api/networking/v1/ServerPlayConnectionEvents", { statics: { INIT: noopFabricEv, JOIN: noopFabricEv, DISCONNECT: noopFabricEv } });
		ctx.regClass("net/fabricmc/fabric/api/client/rendering/v1/ClientTooltipComponentCallback", { isInterface: true, statics: { EVENT: noopFabricEv } });
		ctx.regClass("net/fabricmc/fabric/api/client/rendering/v1/level/LevelRenderEvents", {
			statics: {
				START_MAIN: noopFabricEv, END_MAIN: noopFabricEv, AFTER_ENTITIES: noopFabricEv, BEFORE_ENTITIES: noopFabricEv,
				AFTER_TRANSLUCENT: noopFabricEv, BEFORE_DEBUG_RENDER: noopFabricEv, BEFORE_BLOCK_OUTLINE: noopFabricEv,
				BLOCK_OUTLINE: noopFabricEv, END_EXTRACTION: noopFabricEv, START_EXTRACTION: noopFabricEv,
				AFTER_BLOCK_OUTLINE_EXTRACTION: noopFabricEv, COLLECT_SUBMITS: noopFabricEv, BEFORE_GIZMOS: noopFabricEv
			}
		});
		ctx.setDynamicStaticFields("net/fabricmc/fabric/api/client/rendering/v1/level/LevelRenderEvents", function () { return noopFabricEv; });
		ctx.regClass("net/fabricmc/fabric/api/client/rendering/v1/WorldRenderEvents", {
			statics: {
				START: noopFabricEv, AFTER_SETUP: noopFabricEv, BEFORE_ENTITIES: noopFabricEv, AFTER_ENTITIES: noopFabricEv,
				BEFORE_BLOCK_OUTLINE: noopFabricEv, BLOCK_OUTLINE: noopFabricEv, BEFORE_DEBUG_RENDER: noopFabricEv,
				AFTER_TRANSLUCENT: noopFabricEv, LAST: noopFabricEv, END: noopFabricEv
			}
		});
		ctx.setDynamicStaticFields("net/fabricmc/fabric/api/client/rendering/v1/WorldRenderEvents", function () { return noopFabricEv; });
		ctx.regClass("net/fabricmc/fabric/api/event/player/AttackBlockCallback", { isInterface: true, statics: { EVENT: noopFabricEv } });
		ctx.regClass("net/fabricmc/fabric/api/event/player/AttackEntityCallback", { isInterface: true, statics: { EVENT: noopFabricEv } });
		ctx.regClass("net/fabricmc/fabric/api/event/player/UseBlockCallback", { isInterface: true, statics: { EVENT: noopFabricEv } });
		ctx.regClass("net/fabricmc/fabric/api/event/player/UseEntityCallback", { isInterface: true, statics: { EVENT: noopFabricEv } });
		ctx.regClass("net/fabricmc/fabric/api/event/player/UseItemCallback", { isInterface: true, statics: { EVENT: noopFabricEv } });
		ctx.regClass("net/fabricmc/fabric/api/event/player/PlayerBlockBreakEvents", { statics: { BEFORE: noopFabricEv, AFTER: noopFabricEv, CANCELED: noopFabricEv } });
		ctx.regClass("net/fabricmc/fabric/api/entity/event/v1/ServerLivingEntityEvents", { statics: { ALLOW_DAMAGE: noopFabricEv, AFTER_DAMAGE: noopFabricEv, ALLOW_DEATH: noopFabricEv, AFTER_DEATH: noopFabricEv } });
		ctx.regClass("net/fabricmc/fabric/api/entity/event/v1/ServerPlayerEvents", { statics: { AFTER_RESPAWN: noopFabricEv, COPY_FROM: noopFabricEv, JOIN: noopFabricEv, LEAVE: noopFabricEv } });
		ctx.regClass("net/fabricmc/fabric/api/entity/event/v1/ServerEntityWorldChangeEvents", { statics: { AFTER_ENTITY_CHANGE_WORLD: noopFabricEv, AFTER_PLAYER_CHANGE_WORLD: noopFabricEv } });
		ctx.regClass("net/fabricmc/fabric/api/entity/event/v1/ServerEntityLevelChangeEvents", { statics: { AFTER_ENTITY_CHANGE_LEVEL: noopFabricEv, AFTER_PLAYER_CHANGE_LEVEL: noopFabricEv } });
		var commonTagsEv = createFabricEvent(function (l) {
			if (l) {
				var ownerId = (rt && rt.currentModId) || "__fabric_tags__";
				var inv = compileFastCallbackInvoker(rt, l, ["onTagsLoaded", "accept"], null, 2);
				registerHookOn(ctx, ownerId, "tagsUpdated", function () { inv(null, true); });
			}
		});
		ctx.regClass("net/fabricmc/fabric/api/event/lifecycle/v1/CommonLifecycleEvents", { statics: { TAGS_LOADED: commonTagsEv } });
		ctx.regClass("net/fabricmc/fabric/api/event/lifecycle/v1/ServerLevelEvents", { statics: { LOAD: noopFabricEv, UNLOAD: noopFabricEv } });
		ctx.regClass("net/fabricmc/fabric/api/event/lifecycle/v1/ServerWorldEvents", { statics: { LOAD: noopFabricEv, UNLOAD: noopFabricEv } });
		ctx.regClass("net/fabricmc/fabric/api/event/lifecycle/v1/ServerEntityEvents", { statics: { ENTITY_LOAD: noopFabricEv, ENTITY_UNLOAD: noopFabricEv, EQUIPMENT_CHANGE: noopFabricEv } });
		ctx.regClass("net/fabricmc/fabric/api/event/lifecycle/v1/ServerChunkEvents", { statics: { CHUNK_LOAD: noopFabricEv, CHUNK_UNLOAD: noopFabricEv, CHUNK_GENERATE: noopFabricEv } });
		ctx.regClass("net/fabricmc/fabric/api/client/screen/v1/ScreenKeyboardEvents", {
			staticMethods: { allowKeyPress: function () { return noopFabricEv; }, beforeKeyPress: function () { return noopFabricEv; }, afterKeyPress: function () { return noopFabricEv; }, allowKeyRelease: function () { return noopFabricEv; }, beforeKeyRelease: function () { return noopFabricEv; }, afterKeyRelease: function () { return noopFabricEv; }, allowCharType: function () { return noopFabricEv; }, beforeCharType: function () { return noopFabricEv; }, afterCharType: function () { return noopFabricEv; } }
		});
		ctx.regClass("net/fabricmc/fabric/api/client/screen/v1/ScreenMouseEvents", {
			staticMethods: { allowMouseClick: function () { return noopFabricEv; }, beforeMouseClick: function () { return noopFabricEv; }, afterMouseClick: function () { return noopFabricEv; }, allowMouseRelease: function () { return noopFabricEv; }, beforeMouseRelease: function () { return noopFabricEv; }, afterMouseRelease: function () { return noopFabricEv; }, allowMouseScroll: function () { return noopFabricEv; }, beforeMouseScroll: function () { return noopFabricEv; }, afterMouseScroll: function () { return noopFabricEv; } }
		});
		var netPlayStatics = {
			registerGlobalReceiver: function () { return true; },
			unregisterGlobalReceiver: RET_NULL,
			registerReceiver: function () { return true; },
			unregisterReceiver: RET_NULL,
			canSend: function () { return false; },
			send: NOOP_FN,
			getGlobalReceivers: function () { return ctx.makeObj("java/util/HashSet", { _arr: [] }); },
			getSendable: function () { return ctx.makeObj("java/util/HashSet", { _arr: [] }); }
		};
		ctx.regClass("net/fabricmc/fabric/api/client/networking/v1/ClientPlayNetworking", { staticMethods: netPlayStatics });
		ctx.regClass("net/fabricmc/fabric/api/client/networking/v1/ClientPlayNetworking$PlayPayloadHandler", { isInterface: true });
		ctx.regClass("net/fabricmc/fabric/api/networking/v1/ServerPlayNetworking", { staticMethods: netPlayStatics });
		ctx.regClass("net/fabricmc/fabric/api/networking/v1/ServerPlayNetworking$PlayPayloadHandler", { isInterface: true });
		ctx.regClass("net/fabricmc/fabric/api/client/networking/v1/ClientConfigurationNetworking", { staticMethods: netPlayStatics });
		ctx.regClass("net/fabricmc/fabric/api/networking/v1/ServerConfigurationNetworking", { staticMethods: netPlayStatics });
		ctx.regClass("net/fabricmc/fabric/api/client/networking/v1/ServerboundPlayChannelEvents", {
			statics: { REGISTER: noopFabricEv, UNREGISTER: noopFabricEv }
		});
		ctx.regClass("net/fabricmc/fabric/api/networking/v1/ClientboundPlayChannelEvents", {
			statics: { REGISTER: noopFabricEv, UNREGISTER: noopFabricEv }
		});
		ctx.regClass("net/fabricmc/fabric/api/networking/v1/S2CPlayChannelEvents", {
			statics: { REGISTER: noopFabricEv, UNREGISTER: noopFabricEv }
		});
		ctx.regClass("net/fabricmc/fabric/api/networking/v1/C2SPlayChannelEvents", {
			statics: { REGISTER: noopFabricEv, UNREGISTER: noopFabricEv }
		});
		ctx.regClass("net/fabricmc/fabric/api/resource/ResourceManagerHelper", {
			isInterface: true,
			methods: { registerReloadListener: NOOP_FN },
			staticMethods: {
				get: function () { return ctx.makeObj("net/fabricmc/fabric/api/resource/ResourceManagerHelper", {}); },
				registerBuiltinResourcePack: function () { return true; }
			}
		});
		ctx.regClass("net/fabricmc/fabric/api/resource/v1/ResourceLoader", {
			isInterface: true,
			methods: { registerReloader: NOOP_FN, addReloaderOrdering: NOOP_FN },
			staticMethods: {
				get: function () { return ctx.makeObj("net/fabricmc/fabric/api/resource/v1/ResourceLoader", {}); },
				registerBuiltinPack: function () { return true; }
			}
		});

		var joinEv = createFabricEvent(function (l) {
			var ownerId = (rt && rt.currentModId) || "__fabric_net__";
			var inv = compileFastCallbackInvoker(rt, l, ["onPlayReady", "accept"], null, 3);
			registerHookOn(ctx, ownerId, "worldJoin", function () {
				var handler = resolveTargetLiveObject(ctx, "net/minecraft/client/multiplayer/ClientPacketListener");
				inv(handler, null, getMinecraftInstance(ctx));
			});
		});
		var discEv = createFabricEvent(function (l) {
			var ownerId = (rt && rt.currentModId) || "__fabric_net__";
			var inv = compileFastCallbackInvoker(rt, l, ["onPlayDisconnect", "accept"], null, 2);
			registerHookOn(ctx, ownerId, "worldLeave", function () {
				var handler = resolveTargetLiveObject(ctx, "net/minecraft/client/multiplayer/ClientPacketListener");
				inv(handler, getMinecraftInstance(ctx));
			});
		});
		ctx.regClass("net/fabricmc/fabric/api/client/networking/v1/ClientPlayConnectionEvents", {
			statics: { JOIN: joinEv, DISCONNECT: discEv, INIT: joinEv }
		});
		ctx.regClass("net/fabricmc/fabric/api/client/networking/v1/ClientPlayConnectionEvents$Join", { isInterface: true });
		ctx.regClass("net/fabricmc/fabric/api/client/networking/v1/ClientPlayConnectionEvents$Disconnect", { isInterface: true });

		var rcvGame = createFabricEvent(function (l) {
			var ownerId = (rt && rt.currentModId) || "__fabric_msg__";
			var inv = compileFastCallbackInvoker(rt, l, ["onReceiveGameMessage", "accept"], null, 2);
			registerHookOn(ctx, ownerId, "chatReceive", function (ev) {
				if (ev && ev.cancelled) { return; }
				inv(makeComponentLiteral(ctx, ev ? ev.message : ""), !!(ev && ev.overlay));
			});
		});
		var rcvAllowGame = createFabricEvent(function (l) {
			var ownerId = (rt && rt.currentModId) || "__fabric_msg__";
			var inv = compileFastCallbackInvoker(rt, l, ["allowReceiveGameMessage", "test"], null, 2);
			registerHookOn(ctx, ownerId, "chatReceive", function (ev) {
				if (ev && ev.cancelled) { return; }
				var ok = inv(makeComponentLiteral(ctx, ev ? ev.message : ""), !!(ev && ev.overlay));
				if (ok === false || ok === 0) { if (ev) { ev.cancelled = true; } }
			});
		});
		var rcvChat = createFabricEvent(function (l) {
			var ownerId = (rt && rt.currentModId) || "__fabric_msg__";
			var inv = compileFastCallbackInvoker(rt, l, ["onReceiveChatMessage", "accept"], null, -1);
			registerHookOn(ctx, ownerId, "chatReceive", function (ev) {
				if (ev && ev.cancelled) { return; }
				inv(makeComponentLiteral(ctx, ev ? ev.message : ""), null, null, null, null);
			});
		});
		var rcvAllowChat = createFabricEvent(function (l) {
			var ownerId = (rt && rt.currentModId) || "__fabric_msg__";
			var inv = compileFastCallbackInvoker(rt, l, ["allowReceiveChatMessage", "test"], null, -1);
			registerHookOn(ctx, ownerId, "chatReceive", function (ev) {
				if (ev && ev.cancelled) { return; }
				var ok = inv(makeComponentLiteral(ctx, ev ? ev.message : ""), null, null, null, null);
				if (ok === false || ok === 0) { if (ev) { ev.cancelled = true; } }
			});
		});
		ctx.regClass("net/fabricmc/fabric/api/client/message/v1/ClientReceiveMessageEvents", {
			statics: { GAME: rcvGame, ALLOW_GAME: rcvAllowGame, CHAT: rcvChat, ALLOW_CHAT: rcvAllowChat }
		});

		var sndAllowChat = createFabricEvent(function (l) {
			var ownerId = (rt && rt.currentModId) || "__fabric_msg__";
			var inv = compileFastCallbackInvoker(rt, l, ["allowSendChatMessage", "test"], "(Ljava/lang/String;)Z", 1);
			registerHookOn(ctx, ownerId, "chatSend", function (ev) {
				if (!ev || ev.cancelled || String(ev.message || "").indexOf("/") === 0) { return; }
				var ok = inv(String(ev.message || ""));
				if (ok === false || ok === 0) { ev.cancelled = true; }
			});
		});
		var sndChat = createFabricEvent(function (l) {
			var ownerId = (rt && rt.currentModId) || "__fabric_msg__";
			var inv = compileFastCallbackInvoker(rt, l, ["onSendChatMessage", "accept"], "(Ljava/lang/String;)V", 1);
			registerHookOn(ctx, ownerId, "chatSend", function (ev) {
				if (!ev || ev.cancelled || String(ev.message || "").indexOf("/") === 0) { return; }
				inv(String(ev.message || ""));
			});
		});
		var sndAllowCmd = createFabricEvent(function (l) {
			var ownerId = (rt && rt.currentModId) || "__fabric_msg__";
			var inv = compileFastCallbackInvoker(rt, l, ["allowSendCommandMessage", "test"], "(Ljava/lang/String;)Z", 1);
			registerHookOn(ctx, ownerId, "chatSend", function (ev) {
				if (!ev || ev.cancelled || String(ev.message || "").indexOf("/") !== 0) { return; }
				var ok = inv(String(ev.message).slice(1));
				if (ok === false || ok === 0) { ev.cancelled = true; }
			});
		});
		var sndCmd = createFabricEvent(function (l) {
			var ownerId = (rt && rt.currentModId) || "__fabric_msg__";
			var inv = compileFastCallbackInvoker(rt, l, ["onSendCommandMessage", "accept"], "(Ljava/lang/String;)V", 1);
			registerHookOn(ctx, ownerId, "chatSend", function (ev) {
				if (!ev || ev.cancelled || String(ev.message || "").indexOf("/") !== 0) { return; }
				inv(String(ev.message).slice(1));
			});
		});
		ctx.regClass("net/fabricmc/fabric/api/client/message/v1/ClientSendMessageEvents", {
			statics: { ALLOW_CHAT: sndAllowChat, CHAT: sndChat, ALLOW_COMMAND: sndAllowCmd, COMMAND: sndCmd }
		});

		var scrBefore = createFabricEvent(function (l) {
			var ownerId = (rt && rt.currentModId) || "__fabric_scr__";
			var inv = compileFastCallbackInvoker(rt, l, ["beforeInit", "accept"], null, 4);
			registerHookOn(ctx, ownerId, "screenInit", function (ev) {
				var win = getWindowInstance(ctx);
				inv(getMinecraftInstance(ctx), (ev && ev.screenObj) || makeScreenObj(ctx, ev && ev.screen, ev && ev.title), win.getGuiScaledWidth(), win.getGuiScaledHeight());
			});
		});
		var scrAfter = createFabricEvent(function (l) {
			var ownerId = (rt && rt.currentModId) || "__fabric_scr__";
			var inv = compileFastCallbackInvoker(rt, l, ["afterInit", "accept"], null, 4);
			registerHookOn(ctx, ownerId, "screenInit", function (ev) {
				var win = getWindowInstance(ctx);
				inv(getMinecraftInstance(ctx), (ev && ev.screenObj) || makeScreenObj(ctx, ev && ev.screen, ev && ev.title), win.getGuiScaledWidth(), win.getGuiScaledHeight());
			});
		});
		ctx.regClass("net/fabricmc/fabric/api/client/screen/v1/ScreenEvents", {
			statics: { BEFORE_INIT: scrBefore, AFTER_INIT: scrAfter }
		});
		var noopScreenEvt = createFabricEvent(function () {});
		ctx._noopScreenEvt = noopScreenEvt;
		ctx._screenExtMethods = makeScreenExtensionMethods(ctx, noopScreenEvt);
		ctx.regClass("net/fabricmc/fabric/impl/client/screen/ScreenExtensions", {
			isInterface: true,
			methods: ctx._screenExtMethods
		});

		ctx.regClass("com/mojang/brigadier/Command", { isInterface: true });
		ctx.regClass("com/mojang/brigadier/arguments/ArgumentType", { isInterface: true });
		ctx.regClass("com/mojang/brigadier/tree/CommandNode", {});
		ctx.regClass("com/mojang/brigadier/tree/LiteralCommandNode", { superName: "com/mojang/brigadier/tree/CommandNode" });
		ctx.regClass("com/mojang/brigadier/tree/ArgumentCommandNode", { superName: "com/mojang/brigadier/tree/CommandNode" });

		// Argument Types
		ctx.regClass("com/mojang/brigadier/arguments/StringArgumentType", {
			interfaces: ["com/mojang/brigadier/arguments/ArgumentType"],
			staticMethods: {
				word: function () { return ctx.makeObj("com/mojang/brigadier/arguments/StringArgumentType", { _kind: "word" }); },
				"word()Lcom/mojang/brigadier/arguments/StringArgumentType;": function () { return ctx.makeObj("com/mojang/brigadier/arguments/StringArgumentType", { _kind: "word" }); },
				string: function () { return ctx.makeObj("com/mojang/brigadier/arguments/StringArgumentType", { _kind: "string" }); },
				"string()Lcom/mojang/brigadier/arguments/StringArgumentType;": function () { return ctx.makeObj("com/mojang/brigadier/arguments/StringArgumentType", { _kind: "string" }); },
				greedyString: function () { return ctx.makeObj("com/mojang/brigadier/arguments/StringArgumentType", { _kind: "greedy" }); },
				"greedyString()Lcom/mojang/brigadier/arguments/StringArgumentType;": function () { return ctx.makeObj("com/mojang/brigadier/arguments/StringArgumentType", { _kind: "greedy" }); },
				getString: function (c, name) { return toJsStr(c.getArgument(name, null)); },
				"getString(Lcom/mojang/brigadier/context/CommandContext;Ljava/lang/String;)Ljava/lang/String;": function (c, name) { return toJsStr(c.getArgument(name, null)); }
			}
		});
		ctx.regClass("com/mojang/brigadier/arguments/IntegerArgumentType", {
			interfaces: ["com/mojang/brigadier/arguments/ArgumentType"],
			staticMethods: {
				integer: function (min, max) { return ctx.makeObj("com/mojang/brigadier/arguments/IntegerArgumentType", { _kind: "int", _min: arguments.length >= 1 ? toInt(min) : -2147483648, _max: arguments.length >= 2 ? toInt(max) : 2147483647 }); },
				"integer()Lcom/mojang/brigadier/arguments/IntegerArgumentType;": function () { return ctx.nativeDefs["com/mojang/brigadier/arguments/IntegerArgumentType"].staticMethods.integer(); },
				"integer(I)Lcom/mojang/brigadier/arguments/IntegerArgumentType;": function (lo) { return ctx.nativeDefs["com/mojang/brigadier/arguments/IntegerArgumentType"].staticMethods.integer(lo); },
				"integer(II)Lcom/mojang/brigadier/arguments/IntegerArgumentType;": function (lo, hi) { return ctx.nativeDefs["com/mojang/brigadier/arguments/IntegerArgumentType"].staticMethods.integer(lo, hi); },
				getInteger: function (c, name) { return toInt(c.getArgument(name, null)); },
				"getInteger(Lcom/mojang/brigadier/context/CommandContext;Ljava/lang/String;)I": function (c, name) { return toInt(c.getArgument(name, null)); }
			}
		});
		ctx.regClass("com/mojang/brigadier/arguments/LongArgumentType", {
			interfaces: ["com/mojang/brigadier/arguments/ArgumentType"],
			staticMethods: {
				longArg: function (min, max) { return ctx.makeObj("com/mojang/brigadier/arguments/LongArgumentType", { _kind: "long", _min: arguments.length >= 1 ? toNum(min) : -9007199254740991, _max: arguments.length >= 2 ? toNum(max) : 9007199254740991 }); },
				getLong: function (c, name) { return makeLong(ctx, c.getArgument(name, null)); },
				"getLong(Lcom/mojang/brigadier/context/CommandContext;Ljava/lang/String;)J": function (c, name) { return makeLong(ctx, c.getArgument(name, null)); }
			}
		});
		ctx.regClass("com/mojang/brigadier/arguments/FloatArgumentType", {
			interfaces: ["com/mojang/brigadier/arguments/ArgumentType"],
			staticMethods: {
				floatArg: function (min, max) { return ctx.makeObj("com/mojang/brigadier/arguments/FloatArgumentType", { _kind: "float", _min: arguments.length >= 1 ? toNum(min) : -3.4028235e38, _max: arguments.length >= 2 ? toNum(max) : 3.4028235e38 }); },
				"floatArg()Lcom/mojang/brigadier/arguments/FloatArgumentType;": function () { return ctx.nativeDefs["com/mojang/brigadier/arguments/FloatArgumentType"].staticMethods.floatArg(); },
				"floatArg(F)Lcom/mojang/brigadier/arguments/FloatArgumentType;": function (lo) { return ctx.nativeDefs["com/mojang/brigadier/arguments/FloatArgumentType"].staticMethods.floatArg(lo); },
				"floatArg(FF)Lcom/mojang/brigadier/arguments/FloatArgumentType;": function (lo, hi) { return ctx.nativeDefs["com/mojang/brigadier/arguments/FloatArgumentType"].staticMethods.floatArg(lo, hi); },
				getFloat: function (c, name) { return Math.fround(toNum(c.getArgument(name, null))); },
				"getFloat(Lcom/mojang/brigadier/context/CommandContext;Ljava/lang/String;)F": function (c, name) { return Math.fround(toNum(c.getArgument(name, null))); }
			}
		});
		ctx.regClass("com/mojang/brigadier/arguments/DoubleArgumentType", {
			interfaces: ["com/mojang/brigadier/arguments/ArgumentType"],
			staticMethods: {
				doubleArg: function (min, max) { return ctx.makeObj("com/mojang/brigadier/arguments/DoubleArgumentType", { _kind: "double", _min: arguments.length >= 1 ? toNum(min) : -Number.MAX_VALUE, _max: arguments.length >= 2 ? toNum(max) : Number.MAX_VALUE }); },
				"doubleArg()Lcom/mojang/brigadier/arguments/DoubleArgumentType;": function () { return ctx.nativeDefs["com/mojang/brigadier/arguments/DoubleArgumentType"].staticMethods.doubleArg(); },
				"doubleArg(D)Lcom/mojang/brigadier/arguments/DoubleArgumentType;": function (lo) { return ctx.nativeDefs["com/mojang/brigadier/arguments/DoubleArgumentType"].staticMethods.doubleArg(lo); },
				"doubleArg(DD)Lcom/mojang/brigadier/arguments/DoubleArgumentType;": function (lo, hi) { return ctx.nativeDefs["com/mojang/brigadier/arguments/DoubleArgumentType"].staticMethods.doubleArg(lo, hi); },
				getDouble: function (c, name) { return toNum(c.getArgument(name, null)); },
				"getDouble(Lcom/mojang/brigadier/context/CommandContext;Ljava/lang/String;)D": function (c, name) { return toNum(c.getArgument(name, null)); }
			}
		});
		ctx.regClass("com/mojang/brigadier/arguments/BoolArgumentType", {
			interfaces: ["com/mojang/brigadier/arguments/ArgumentType"],
			staticMethods: {
				bool: function () { return ctx.makeObj("com/mojang/brigadier/arguments/BoolArgumentType", { _kind: "bool" }); },
				"bool()Lcom/mojang/brigadier/arguments/BoolArgumentType;": function () { return ctx.makeObj("com/mojang/brigadier/arguments/BoolArgumentType", { _kind: "bool" }); },
				getBool: function (c, name) { return toBool(c.getArgument(name, null)); },
				"getBool(Lcom/mojang/brigadier/context/CommandContext;Ljava/lang/String;)Z": function (c, name) { return toBool(c.getArgument(name, null)); }
			}
		});

		// Argument Builders
		var builderMethods = {
			then: function (child) {
				if (!this._children) { this._children = []; }
				if (child) { this._children.push(child); }
				return this;
			},
			"then(Lcom/mojang/brigadier/builder/ArgumentBuilder;)Lcom/mojang/brigadier/builder/ArgumentBuilder;": function (c) { return builderMethods.then.call(this, c); },
			"then(Lcom/mojang/brigadier/tree/CommandNode;)Lcom/mojang/brigadier/builder/ArgumentBuilder;": function (c) { return builderMethods.then.call(this, c); },
			executes: function (cmd) { this._command = cmd; return this; },
			"executes(Lcom/mojang/brigadier/Command;)Lcom/mojang/brigadier/builder/ArgumentBuilder;": function (c) { this._command = c; return this; },
			requires: function (pred) { this._requires = pred; return this; },
			"requires(Ljava/util/function/Predicate;)Lcom/mojang/brigadier/builder/ArgumentBuilder;": function (p) { this._requires = p; return this; },
			redirect: function (target) { this._redirect = target; return this; },
			suggests: RET_THIS,
			build: RET_THIS
		};
		ctx.regClass("com/mojang/brigadier/builder/ArgumentBuilder", { methods: builderMethods });
		ctx.regClass("com/mojang/brigadier/builder/LiteralArgumentBuilder", {
			superName: "com/mojang/brigadier/builder/ArgumentBuilder",
			methods: builderMethods,
			staticMethods: {
				literal: function (name) {
					return ctx.makeObj("com/mojang/brigadier/builder/LiteralArgumentBuilder", {
						_nodeKind: "literal", _literal: toJsStr(name), _children: [], _command: null
					});
				},
				"literal(Ljava/lang/String;)Lcom/mojang/brigadier/builder/LiteralArgumentBuilder;": function (n) {
					return ctx.nativeDefs["com/mojang/brigadier/builder/LiteralArgumentBuilder"].staticMethods.literal(n);
				}
			}
		});
		ctx.regClass("com/mojang/brigadier/builder/RequiredArgumentBuilder", {
			superName: "com/mojang/brigadier/builder/ArgumentBuilder",
			methods: builderMethods,
			staticMethods: {
				argument: function (name, type) {
					return ctx.makeObj("com/mojang/brigadier/builder/RequiredArgumentBuilder", {
						_nodeKind: "argument", _argName: toJsStr(name), _argType: type || null, _children: [], _command: null
					});
				},
				"argument(Ljava/lang/String;Lcom/mojang/brigadier/arguments/ArgumentType;)Lcom/mojang/brigadier/builder/RequiredArgumentBuilder;": function (n, t) {
					return ctx.nativeDefs["com/mojang/brigadier/builder/RequiredArgumentBuilder"].staticMethods.argument(n, t);
				}
			}
		});

		// CommandContext
		ctx.regClass("com/mojang/brigadier/context/CommandContext", {
			methods: {
				getSource: function () { return this._source; },
				"getSource()Ljava/lang/Object;": function () { return this._source; },
				getArgument: function (name) {
					var m = this._args || {};
					return m[toJsStr(name)];
				},
				"getArgument(Ljava/lang/String;Ljava/lang/Class;)Ljava/lang/Object;": function (name) {
					var m = this._args || {};
					return m[toJsStr(name)];
				},
				getInput: function () { return this._input || ""; },
				"getInput()Ljava/lang/String;": function () { return this._input || ""; }
			}
		});

		// Brigadier Command Tokenizer & Matcher
		function readCommandToken(str, pos, kind) {
			while (pos < str.length && str.charCodeAt(pos) <= 32) { pos++; }
			if (pos >= str.length) { return null; }
			if (kind === "greedy") {
				return { value: str.slice(pos), nextPos: str.length };
			}
			var ch = str.charAt(pos);
			if (kind === "string" && (ch === "\"" || ch === "'")) {
				var quote = ch, i = pos + 1, out = "";
				while (i < str.length) {
					var c = str.charAt(i++);
					if (c === "\\" && i < str.length) { out += str.charAt(i++); }
					else if (c === quote) { break; }
					else { out += c; }
				}
				return { value: out, nextPos: i };
			}
			var start = pos;
			while (pos < str.length && str.charCodeAt(pos) > 32) { pos++; }
			return { value: str.slice(start, pos), nextPos: pos };
		}

		function parseArgToken(str, pos, argType) {
			var kind = (argType && argType._kind) || "word";
			var tok = readCommandToken(str, pos, kind);
			if (!tok) { return null; }
			if (kind === "int") {
				if (!/^-?\d+$/.test(tok.value)) { return null; }
				var iv = parseInt(tok.value, 10) | 0;
				if (iv < argType._min || iv > argType._max) { return null; }
				return { value: iv, nextPos: tok.nextPos };
			}
			if (kind === "long") {
				if (!/^-?\d+$/.test(tok.value)) { return null; }
				var lv = parseInt(tok.value, 10);
				if (lv < argType._min || lv > argType._max) { return null; }
				return { value: makeLong(ctx, lv), nextPos: tok.nextPos };
			}
			if (kind === "float" || kind === "double") {
				var fv = parseFloat(tok.value);
				if (isNaN(fv) || fv < argType._min || fv > argType._max) { return null; }
				return { value: kind === "float" ? Math.fround(fv) : fv, nextPos: tok.nextPos };
			}
			if (kind === "bool") {
				var low = tok.value.toLowerCase();
				if (low !== "true" && low !== "false") { return null; }
				return { value: low === "true", nextPos: tok.nextPos };
			}
			return tok;
		}

		function matchBrigadierTree(nodes, input, pos, captured) {
			while (pos < input.length && input.charCodeAt(pos) <= 32) { pos++; }
			// Try literal children first, then argument children
			for (var pass = 0; pass < 2; pass++) {
				for (var i = 0; i < nodes.length; i++) {
					var node = nodes[i];
					if (!node) { continue; }
					if (pass === 0 && node._nodeKind === "literal") {
						var tok = readCommandToken(input, pos, "word");
						if (!tok || tok.value !== node._literal) { continue; }
						var rem = input.slice(tok.nextPos).trim();
						if (!rem && node._command) {
							return { node: node, args: captured };
						}
						if (node._children && node._children.length) {
							var sub = matchBrigadierTree(node._children, input, tok.nextPos, captured);
							if (sub) { return sub; }
						}
					} else if (pass === 1 && node._nodeKind === "argument") {
						var parsed = parseArgToken(input, pos, node._argType);
						if (!parsed) { continue; }
						var nextCap = Object.assign({}, captured);
						nextCap[node._argName] = parsed.value;
						var rem2 = input.slice(parsed.nextPos).trim();
						if (!rem2 && node._command) {
							return { node: node, args: nextCap };
						}
						if (node._children && node._children.length) {
							var sub2 = matchBrigadierTree(node._children, input, parsed.nextPos, nextCap);
							if (sub2) { return sub2; }
						}
					}
				}
			}
			return null;
		}

		function ensureCommandHook() {
			if (ctx._unregCmdHook) { return; }
			ctx._unregCmdHook = registerHookOn(ctx, "__fabric_commands__", "chatSend", function (ev) {
				if (!ev || ev.cancelled) { return; }
				if (ctx.tryExecuteClientCommand(ev.message)) {
					ev.cancelled = true;
				}
			});
		}

		var dispatcherMethods = {
			"<init>": function () { this._roots = []; },
			"<init>()V": function () { this._roots = []; },
			register: function (litBuilder) {
				if (!this._roots) { this._roots = []; }
				if (litBuilder) {
					if (!litBuilder._modId && rt && rt.currentModId) { litBuilder._modId = String(rt.currentModId); }
					this._roots.push(litBuilder);
					if (this === ctx.commandDispatcher) { ensureCommandHook(); }
				}
				return litBuilder;
			},
			"register(Lcom/mojang/brigadier/builder/LiteralArgumentBuilder;)Lcom/mojang/brigadier/tree/LiteralCommandNode;": function (b) {
				return dispatcherMethods.register.call(this, b);
			},
			execute: function (input, source) {
				var raw = toJsStr(input).trim();
				if (raw.charAt(0) === "/") { raw = raw.slice(1).trim(); }
				var matched = matchBrigadierTree(this._roots || [], raw, 0, {});
				if (!matched || !matched.node._command) { return 0; }
				var cmdCtx = ctx.makeObj("com/mojang/brigadier/context/CommandContext", {
					_source: source, _args: matched.args, _input: raw
				});
				var res = invokeJavaCallback(rt, matched.node._command, ["run", "apply"], "(Lcom/mojang/brigadier/context/CommandContext;)I", [cmdCtx]);
				return res === undefined ? 1 : toInt(res);
			},
			"execute(Ljava/lang/String;Ljava/lang/Object;)I": function (i, s) { return dispatcherMethods.execute.call(this, i, s); }
		};
		ctx.regClass("com/mojang/brigadier/CommandDispatcher", { methods: dispatcherMethods });

		ctx.regClass("net/fabricmc/fabric/api/client/command/v2/FabricClientCommandSource", {
			isInterface: true,
			methods: {
				sendFeedback: function (comp) {
					var em = ctx.eagler();
					var txt = componentToText(comp);
					if (em && typeof em.chat === "function") { em.chat(txt); } else { console.log("[cmd] " + txt); }
				},
				"sendFeedback(Lnet/minecraft/network/chat/Component;)V": function (c) { this.sendFeedback(c); },
				sendError: function (comp) {
					var em = ctx.eagler();
					var txt = "\u00a7c" + componentToText(comp);
					if (em && typeof em.chat === "function") { em.chat(txt); } else { console.error("[cmd] " + txt); }
				},
				"sendError(Lnet/minecraft/network/chat/Component;)V": function (c) { this.sendError(c); },
				getPlayer: function () { return getPlayerInstance(ctx); },
				"getPlayer()Lnet/minecraft/client/player/LocalPlayer;": function () { return getPlayerInstance(ctx); },
				getEntity: function () { return getPlayerInstance(ctx); },
				getClient: function () { return getMinecraftInstance(ctx); },
				"getClient()Lnet/minecraft/client/Minecraft;": function () { return getMinecraftInstance(ctx); },
				getWorld: function () { return getLevelInstance(ctx); },
				"getWorld()Lnet/minecraft/client/multiplayer/ClientLevel;": function () { return getLevelInstance(ctx); },
				getPosition: function () { return getPlayerInstance(ctx).position(); }
			}
		});
		ctx.regClass("net/fabricmc/fabric/api/client/command/v2/ClientCommandManager", {
			staticMethods: {
				literal: function (n) { return ctx.nativeDefs["com/mojang/brigadier/builder/LiteralArgumentBuilder"].staticMethods.literal(n); },
				"literal(Ljava/lang/String;)Lcom/mojang/brigadier/builder/LiteralArgumentBuilder;": function (n) { return ctx.nativeDefs["com/mojang/brigadier/builder/LiteralArgumentBuilder"].staticMethods.literal(n); },
				argument: function (n, t) { return ctx.nativeDefs["com/mojang/brigadier/builder/RequiredArgumentBuilder"].staticMethods.argument(n, t); },
				"argument(Ljava/lang/String;Lcom/mojang/brigadier/arguments/ArgumentType;)Lcom/mojang/brigadier/builder/RequiredArgumentBuilder;": function (n, t) { return ctx.nativeDefs["com/mojang/brigadier/builder/RequiredArgumentBuilder"].staticMethods.argument(n, t); }
			}
		});
		ctx.regAlias("net/fabricmc/fabric/api/client/command/v2/ClientCommands", "net/fabricmc/fabric/api/client/command/v2/ClientCommandManager");

		ctx.commandDispatcher = ctx.makeObj("com/mojang/brigadier/CommandDispatcher", { _roots: [] });
		var cmdRegEv = createFabricEvent(function (callback) {
			try {
				invokeJavaCallback(rt, callback, ["register", "accept"], null, [ctx.commandDispatcher, null]);
			} catch (e) { console.error("[jvm-bridge] ClientCommandRegistrationCallback error:", e); }
		});
		ctx.regClass("net/fabricmc/fabric/api/client/command/v2/ClientCommandRegistrationCallback", {
			isInterface: true,
			statics: { EVENT: cmdRegEv }
		});

		ctx.tryExecuteClientCommand = function (rawMsg) {
			var s = String(rawMsg || "").trim();
			if (s.charAt(0) !== "/") { return false; }
			var body = s.slice(1).trim();
			if (!body || !ctx.commandDispatcher || !ctx.commandDispatcher._roots.length) { return false; }
			var firstTok = body.split(/\s+/)[0];
			var knownRoot = false;
			for (var i = 0; i < ctx.commandDispatcher._roots.length; i++) {
				if (ctx.commandDispatcher._roots[i] && ctx.commandDispatcher._roots[i]._literal === firstTok) {
					knownRoot = true;
					break;
				}
			}
			if (!knownRoot) { return false; }
			var src = ctx.makeObj("net/fabricmc/fabric/api/client/command/v2/FabricClientCommandSource");
			try {
				var res = dispatcherMethods.execute.call(ctx.commandDispatcher, body, src);
				if (res === 0) {
					src.sendError(makeComponentLiteral(ctx, "Invalid command syntax: /" + body));
				}
			} catch (e) {
				console.error("[jvm-bridge] command error:", e);
				src.sendError(makeComponentLiteral(ctx, "Command error: " + (e && e.message ? e.message : String(e))));
			}
			return true;
		};
	}

	var MC_COLOR_CODES = {
		"0": "#000000", "1": "#0000aa", "2": "#00aa00", "3": "#00aaaa",
		"4": "#aa0000", "5": "#aa00aa", "6": "#ffaa00", "7": "#aaaaaa",
		"8": "#555555", "9": "#5555ff", "a": "#55ff55", "b": "#55ffff",
		"c": "#ff5555", "d": "#ff55ff", "e": "#ffff55", "f": "#ffffff"
	};

	var MC_SHADOW_CODES = {
		"0": "rgb(0,0,0)", "1": "rgb(0,0,42)", "2": "rgb(0,42,0)", "3": "rgb(0,42,42)",
		"4": "rgb(42,0,0)", "5": "rgb(42,0,42)", "6": "rgb(63,42,0)", "7": "rgb(42,42,42)",
		"8": "rgb(21,21,21)", "9": "rgb(21,21,63)", "a": "rgb(21,63,21)", "b": "rgb(21,63,63)",
		"c": "rgb(63,21,21)", "d": "rgb(63,21,63)", "e": "rgb(63,63,21)", "f": "rgb(63,63,63)"
	};

	var MC_FONT_REGULAR     = "8px \"Minecraft\", \"Minecraftia\", ui-monospace, Menlo, Consolas, monospace";
	var MC_FONT_BOLD        = "bold 8px \"Minecraft\", \"Minecraftia\", ui-monospace, Menlo, Consolas, monospace";
	var MC_FONT_ITALIC      = "italic 8px \"Minecraft\", \"Minecraftia\", ui-monospace, Menlo, Consolas, monospace";
	var MC_FONT_BOLD_ITALIC = "italic bold 8px \"Minecraft\", \"Minecraftia\", ui-monospace, Menlo, Consolas, monospace";

	// Direct-mapped 64-slot CSS color caches (avoid per-frame rgb/rgba string allocations)
	var _argbOpKey = new Int32Array(64), _argbOpPop = new Uint8Array(64), _argbOpVal = new Array(64);
	var _argbTrKey = new Int32Array(64), _argbTrPop = new Uint8Array(64), _argbTrVal = new Array(64);
	var _argbShKey = new Int32Array(64), _argbShPop = new Uint8Array(64), _argbShVal = new Array(64);
	var _argbShTrKey = new Int32Array(64), _argbShTrPop = new Uint8Array(64), _argbShTrVal = new Array(64);

	function argbToCss(colorInt, defaultOpaque) {
		var c = colorInt | 0;
		var slot = (c ^ (c >>> 12) ^ (c >>> 20)) & 63;
		if (defaultOpaque) {
			if (_argbOpPop[slot] && _argbOpKey[slot] === c) { return _argbOpVal[slot]; }
		} else {
			if (_argbTrPop[slot] && _argbTrKey[slot] === c) { return _argbTrVal[slot]; }
		}
		var a = (c >>> 24) & 0xff;
		if (defaultOpaque && (c & 0xfc000000) === 0) { a = 255; }
		var r = (c >>> 16) & 0xff;
		var g = (c >>> 8) & 0xff;
		var b = c & 0xff;
		var css = a >= 255
			? ("rgb(" + r + "," + g + "," + b + ")")
			: ("rgba(" + r + "," + g + "," + b + "," + (a / 255).toFixed(3) + ")");
		if (defaultOpaque) { _argbOpKey[slot] = c; _argbOpPop[slot] = 1; _argbOpVal[slot] = css; }
		else { _argbTrKey[slot] = c; _argbTrPop[slot] = 1; _argbTrVal[slot] = css; }
		return css;
	}

	function argbShadowCss(colorInt, defaultOpaque) {
		var c = colorInt | 0;
		var slot = (c ^ (c >>> 12) ^ (c >>> 20)) & 63;
		if (defaultOpaque) {
			if (_argbShPop[slot] && _argbShKey[slot] === c) { return _argbShVal[slot]; }
		} else {
			if (_argbShTrPop[slot] && _argbShTrKey[slot] === c) { return _argbShTrVal[slot]; }
		}
		var a = (c >>> 24) & 0xff;
		if (defaultOpaque && (c & 0xfc000000) === 0) { a = 255; }
		var r = ((c >>> 16) & 0xff) >> 2;
		var g = ((c >>> 8) & 0xff) >> 2;
		var b = (c & 0xff) >> 2;
		var css = a >= 255
			? ("rgb(" + r + "," + g + "," + b + ")")
			: ("rgba(" + r + "," + g + "," + b + "," + (a / 255).toFixed(3) + ")");
		if (defaultOpaque) { _argbShKey[slot] = c; _argbShPop[slot] = 1; _argbShVal[slot] = css; }
		else { _argbShTrKey[slot] = c; _argbShTrPop[slot] = 1; _argbShTrVal[slot] = css; }
		return css;
	}

	function makeBlockPosObj(ctx, x, y, z) {
		var proto = ctx._bpProto || (ctx._bpProto = ctx.getProto("net/minecraft/core/BlockPos"));
		var o = Object.create(proto);
		o.__cls = "net/minecraft/core/BlockPos";
		o.__class = "net/minecraft/core/BlockPos";
		o.$class = "net/minecraft/core/BlockPos";
		o.x = x | 0;
		o.y = y | 0;
		o.z = z | 0;
		return o;
	}

	var SCREEN_EXT_EVENT_GETTERS = [
		"fabric_getRemoveEvent", "fabric_getBeforeRenderEvent", "fabric_getAfterRenderEvent",
		"fabric_getBeforeTickEvent", "fabric_getAfterTickEvent",
		"fabric_getAllowMouseClickEvent", "fabric_getBeforeMouseClickEvent", "fabric_getAfterMouseClickEvent",
		"fabric_getAllowMouseReleaseEvent", "fabric_getBeforeMouseReleaseEvent", "fabric_getAfterMouseReleaseEvent",
		"fabric_getAllowMouseScrollEvent", "fabric_getBeforeMouseScrollEvent", "fabric_getAfterMouseScrollEvent",
		"fabric_getAllowMouseDragEvent", "fabric_getBeforeMouseDragEvent", "fabric_getAfterMouseDragEvent",
		"fabric_getAllowKeyPressEvent", "fabric_getBeforeKeyPressEvent", "fabric_getAfterKeyPressEvent",
		"fabric_getAllowKeyReleaseEvent", "fabric_getBeforeKeyReleaseEvent", "fabric_getAfterKeyReleaseEvent",
		"fabric_getAllowCharTypeEvent", "fabric_getBeforeCharTypeEvent", "fabric_getAfterCharTypeEvent"
	];

	function makeScreenExtensionMethods(ctx, noopEvt) {
		var methods = {};
		var getEvt = function () { return noopEvt || ctx._noopScreenEvt || null; };
		for (var i = 0; i < SCREEN_EXT_EVENT_GETTERS.length; i++) {
			methods[SCREEN_EXT_EVENT_GETTERS[i]] = getEvt;
		}
		methods.fabric_getButtons = function () { return makeJavaList(ctx, []); };
		return methods;
	}

	function attachScreenExtensions(obj, ctx) {
		var methods = ctx._screenExtMethods || (ctx._screenExtMethods = makeScreenExtensionMethods(ctx, ctx._noopScreenEvt || null));
		var keys = Object.keys(methods);
		for (var i = 0; i < keys.length; i++) {
			obj[keys[i]] = methods[keys[i]];
		}
		return obj;
	}

	function measureMcWidth(str) {
		if (!str) { return 0; }
		var s = typeof str === "string" ? str : String(str);
		var w = 0, len = s.length;
		for (var i = 0; i < len; i++) {
			var c = s.charCodeAt(i);
			if (c === 0x00a7 && i + 1 < len) { i++; continue; }
			if (c === 105 || c === 33 || c === 46 || c === 44 || c === 58 || c === 59 || c === 124) { w += 2; }
			else if (c === 108 || c === 39 || c === 96) { w += 3; }
			else if (c === 73 || c === 116 || c === 32 || c === 91 || c === 93) { w += 4; }
			else if (c === 102 || c === 107 || c === 40 || c === 41 || c === 123 || c === 125) { w += 5; }
			else { w += 6; }
		}
		return w;
	}

	function componentToText(comp) {
		if (comp === null || comp === undefined) { return ""; }
		if (typeof comp === "string") { return comp; }
		if (comp._siblings === null && typeof comp._text === "string") {
			return comp._stylePrefix ? (comp._stylePrefix + comp._text) : comp._text;
		}
		if (typeof comp._formattedString === "function") { return comp._formattedString(); }
		if (typeof comp.getString === "function") { return String(comp.getString()); }
		return toJsStr(comp);
	}

	function makeComponentLiteral(ctx, str) {
		var s = str === null || str === undefined ? "" : (typeof str === "string" ? str : toJsStr(str));
		var proto = ctx._compProto || (ctx._compProto = ctx.getProto("net/minecraft/network/chat/MutableComponent"));
		var o = Object.create(proto);
		o.__cls = "net/minecraft/network/chat/MutableComponent";
		o.__class = "net/minecraft/network/chat/MutableComponent";
		o.$class = "net/minecraft/network/chat/MutableComponent";
		o._text = s;
		o._siblings = null;
		o._stylePrefix = "";
		o._colorInt = null;
		return o;
	}

	function makeScreenObj(ctx, name, title) {
		if (!name) {
			ctx._cachedScreenObj = null;
			ctx._cachedScreenName = "";
			ctx._cachedScreenTitle = "";
			return null;
		}
		var win = getWindowInstance(ctx);
		var w = win.getGuiScaledWidth();
		var h = win.getGuiScaledHeight();
		var t = title || name;
		if (ctx._cachedScreenObj && ctx._cachedScreenName === name && ctx._cachedScreenTitle === t &&
			ctx._cachedScreenW === w && ctx._cachedScreenH === h) {
			return ctx._cachedScreenObj;
		}
		var cls = "net/minecraft/client/gui/screens/Screen";
		var isContainer = false;
		if (name === "TitleScreen") { cls = "net/minecraft/client/gui/screens/TitleScreen"; }
		else if (name === "PauseScreen") { cls = "net/minecraft/client/gui/screens/PauseScreen"; }
		else if (name === "ChatScreen") { cls = "net/minecraft/client/gui/screens/ChatScreen"; }
		else if (/(Inventory|Crafting|Container|Furnace|Smoker|Brewing|Enchantment|Anvil|Grindstone|Loom|Cartography|Stonecutter|Smithing|Merchant|Shulker|Hopper|Dispenser|Beacon|Crafter)Screen$/.test(name)) {
			cls = "net/minecraft/client/gui/screens/inventory/AbstractContainerScreen";
			isContainer = true;
		}
		var imgW = 176, imgH = 166;
		var scr = ctx.makeObj(cls, {
			_screenName: name,
			_title: makeComponentLiteral(ctx, t),
			minecraft: getMinecraftInstance(ctx),
			width: w,
			height: h,
			imageWidth: imgW,
			imageHeight: imgH,
			leftPos: Math.max(0, ((w - imgW) / 2) | 0),
			topPos: Math.max(0, ((h - imgH) / 2) | 0),
			_isContainer: isContainer,
			__interfaces: ["net/fabricmc/fabric/impl/client/screen/ScreenExtensions"]
		});
		attachScreenExtensions(scr, ctx);
		ctx._cachedScreenName = name;
		ctx._cachedScreenTitle = t;
		ctx._cachedScreenW = w;
		ctx._cachedScreenH = h;
		ctx._cachedScreenObj = scr;
		return scr;
	}

	// HUD command buffer opcodes (stride = 7 Float64 slots + 1 string slot)
	var HUD_CMD_STRIDE = 7;
	var CMD_TEXT = 1;
	var CMD_FILL = 2;
	var CMD_FILL_GRAD = 3;
	var CMD_OUTLINE = 4;
	var CMD_PUSH = 5;
	var CMD_POP = 6;
	var CMD_TRANSLATE = 7;
	var CMD_SCALE = 8;

	function pushHudCmd(ctx, op, a, b, c, d, e, f, str) {
		var idx = ctx._cmdCurCount;
		var base = idx * HUD_CMD_STRIDE;
		var num = ctx._cmdCurNum;
		if (base + HUD_CMD_STRIDE > num.length) {
			var nextCap = (num.length / HUD_CMD_STRIDE) * 2;
			if (nextCap < 256) { nextCap = 256; }
			var nextNum = new Float64Array(nextCap * HUD_CMD_STRIDE);
			nextNum.set(num);
			ctx._cmdCurNum = nextNum;
			num = nextNum;
			var nextStr = new Array(nextCap);
			for (var si = 0; si < idx; si++) { nextStr[si] = ctx._cmdCurStr[si]; }
			ctx._cmdCurStr = nextStr;
		}
		num[base] = op;
		num[base + 1] = a;
		num[base + 2] = b;
		num[base + 3] = c;
		num[base + 4] = d;
		num[base + 5] = e;
		num[base + 6] = f;
		if (op === CMD_TEXT) { ctx._cmdCurStr[idx] = str; }
		var h = ctx._cmdCurHash | 0;
		h = Math.imul(h ^ (op | 0), 16777619);
		h = Math.imul(h ^ ((a * 16) | 0), 16777619);
		h = Math.imul(h ^ ((b * 16) | 0), 16777619);
		h = Math.imul(h ^ ((c * 16) | 0), 16777619);
		h = Math.imul(h ^ ((d * 16) | 0), 16777619);
		h = Math.imul(h ^ (e | 0), 16777619);
		h = Math.imul(h ^ (f | 0), 16777619);
		if (op === CMD_TEXT && str) {
			h = Math.imul(h ^ javaStringHash(str), 16777619);
		}
		ctx._cmdCurHash = h;
		ctx._cmdCurCount = idx + 1;
	}

	function hudCmdsEqual(ctx) {
		var count = ctx._cmdCurCount;
		if (count !== ctx._cmdPrevCount || ctx._cmdCurHash !== ctx._cmdPrevHash) { return false; }
		var curN = ctx._cmdCurNum, prevN = ctx._cmdPrevNum;
		var total = count * HUD_CMD_STRIDE;
		if (prevN.length < total) { return false; }
		for (var i = 0; i < total; i++) {
			if (curN[i] !== prevN[i]) { return false; }
		}
		var curS = ctx._cmdCurStr, prevS = ctx._cmdPrevStr;
		for (var j = 0; j < count; j++) {
			if (curN[j * HUD_CMD_STRIDE] === CMD_TEXT && curS[j] !== prevS[j]) { return false; }
		}
		return true;
	}

	function drawStyledMcTextCached(c2d, text, x, y, colorInt, shadow, state) {
		if (!c2d) { return x; }
		var s = typeof text === "string" ? text : String(text || "");
		var curX = Math.floor(typeof x === "number" ? x : toNum(x));
		var curY = Math.floor(typeof y === "number" ? y : toNum(y));
		if (s.length === 0) { return curX | 0; }
		// Fast path: plain text with no section-sign formatting codes (zero char loop, cached font)
		if (s.indexOf("\u00a7") < 0) {
			if (state.font !== MC_FONT_REGULAR) {
				c2d.font = MC_FONT_REGULAR;
				state.font = MC_FONT_REGULAR;
			}
			if (shadow) {
				var sh = argbShadowCss(colorInt, true);
				if (state.fill !== sh) { c2d.fillStyle = sh; state.fill = sh; }
				c2d.fillText(s, curX + 1, curY + 1);
			}
			var fg = argbToCss(colorInt, true);
			if (state.fill !== fg) { c2d.fillStyle = fg; state.fill = fg; }
			c2d.fillText(s, curX, curY);
			return (curX + measureMcWidth(s)) | 0;
		}
		var baseCss = argbToCss(colorInt, true);
		var baseShadow = argbShadowCss(colorInt, true);
		var curCss = baseCss, curShadow = baseShadow;
		var bold = false, italic = false;
		var runStart = 0;
		var len = s.length;

		function flushSlice(endIdx) {
			if (endIdx <= runStart) { return; }
			var run = s.slice(runStart, endIdx);
			var fontStr = bold ? (italic ? MC_FONT_BOLD_ITALIC : MC_FONT_BOLD) : (italic ? MC_FONT_ITALIC : MC_FONT_REGULAR);
			if (state.font !== fontStr) { c2d.font = fontStr; state.font = fontStr; }
			if (shadow) {
				if (state.fill !== curShadow) { c2d.fillStyle = curShadow; state.fill = curShadow; }
				c2d.fillText(run, curX + 1, curY + 1);
			}
			if (state.fill !== curCss) { c2d.fillStyle = curCss; state.fill = curCss; }
			c2d.fillText(run, curX, curY);
			curX += measureMcWidth(run);
		}

		for (var i = 0; i < len; i++) {
			if (s.charCodeAt(i) === 0x00a7 && i + 1 < len) {
				flushSlice(i);
				var code = s.charAt(++i).toLowerCase();
				if (MC_COLOR_CODES[code]) {
					curCss = MC_COLOR_CODES[code];
					curShadow = MC_SHADOW_CODES[code];
					bold = false; italic = false;
				} else if (code === "l") { bold = true; }
				else if (code === "o") { italic = true; }
				else if (code === "r") { curCss = baseCss; curShadow = baseShadow; bold = false; italic = false; }
				runStart = i + 1;
			}
		}
		flushSlice(len);
		return curX | 0;
	}

	var _replayCanvasState = { font: "", fill: "" };

	function replayHudCmds(ctx, c2d) {
		var count = ctx._cmdCurCount;
		var num = ctx._cmdCurNum;
		var strs = ctx._cmdCurStr;
		var st = _replayCanvasState;
		st.font = "";
		st.fill = "";
		c2d.textBaseline = "top";
		c2d.textAlign = "left";
		for (var i = 0; i < count; i++) {
			var base = i * HUD_CMD_STRIDE;
			var op = num[base];
			if (op === CMD_TEXT) {
				drawStyledMcTextCached(c2d, strs[i], num[base + 1], num[base + 2], num[base + 3] | 0, num[base + 4] !== 0, st);
			} else if (op === CMD_FILL) {
				var fCss = argbToCss(num[base + 5] | 0, false);
				if (st.fill !== fCss) { c2d.fillStyle = fCss; st.fill = fCss; }
				c2d.fillRect(num[base + 1], num[base + 2], num[base + 3], num[base + 4]);
			} else if (op === CMD_FILL_GRAD) {
				var gx = num[base + 1], gy = num[base + 2], gw = num[base + 3], gh = num[base + 4];
				var grad = c2d.createLinearGradient(gx, gy, gx, gy + gh);
				grad.addColorStop(0, argbToCss(num[base + 5] | 0, false));
				grad.addColorStop(1, argbToCss(num[base + 6] | 0, false));
				c2d.fillStyle = grad;
				st.fill = "";
				c2d.fillRect(gx, gy, gw, gh);
			} else if (op === CMD_OUTLINE) {
				var ox = num[base + 1], oy = num[base + 2], ow = num[base + 3], oh = num[base + 4];
				var oCss = argbToCss(num[base + 5] | 0, false);
				if (st.fill !== oCss) { c2d.fillStyle = oCss; st.fill = oCss; }
				c2d.fillRect(ox, oy, ow, 1);
				c2d.fillRect(ox, oy + oh - 1, ow, 1);
				var innerH = oh - 2;
				if (innerH > 0) {
					c2d.fillRect(ox, oy + 1, 1, innerH);
					c2d.fillRect(ox + ow - 1, oy + 1, 1, innerH);
				}
			} else if (op === CMD_PUSH) {
				c2d.save();
			} else if (op === CMD_POP) {
				c2d.restore();
				st.font = "";
				st.fill = "";
				c2d.textBaseline = "top";
				c2d.textAlign = "left";
			} else if (op === CMD_TRANSLATE) {
				c2d.translate(num[base + 1], num[base + 2]);
			} else if (op === CMD_SCALE) {
				c2d.scale(num[base + 1], num[base + 2]);
			}
		}
	}

	function clearHudOverlayForCtx(ctx) {
		if (!ctx) { return; }
		var ov = ctx.overlayCanvas;
		var c2d = ctx.overlayCtx;
		if (ov && c2d) {
			if (ctx._overlayVisible || ctx._overlayDirty || ctx._cmdPrevCount > 0) {
				c2d.clearRect(0, 0, ov.width, ov.height);
			}
			if (ov.width !== 0 || ov.height !== 0) {
				ov.width = 0;
				ov.height = 0;
				ctx._ovLayoutVersion = -1;
			}
			if (ov.style && ov.style.display !== "none") {
				ov.style.display = "none";
			}
		}
		if (ctx._cmdCurStr) {
			for (var i = 0; i < ctx._cmdCurCount; i++) { ctx._cmdCurStr[i] = null; }
		}
		if (ctx._cmdPrevStr) {
			for (var j = 0; j < ctx._cmdPrevCount; j++) { ctx._cmdPrevStr[j] = null; }
		}
		ctx._overlayVisible = false;
		ctx._overlayDirty = false;
		ctx._cmdPrevCount = 0;
		ctx._cmdPrevHash = 0;
		ctx._cmdCurCount = 0;
		ctx._lastRenderW = -1;
		ctx._lastRenderH = -1;
		ctx._lastRenderScale = -1;
		ctx._ovLayoutVersion = -1;
	}

	function findGameCanvas() {
		if (typeof document === "undefined") { return null; }
		return document.getElementById("game_canvas") || document.getElementById("game_frame") ||
			(typeof document.querySelector === "function" ? document.querySelector("canvas") : null);
	}

	function attachResizeTracking(ctx, gc) {
		if (!ctx._resizeListenersAttached && typeof window !== "undefined" && typeof window.addEventListener === "function") {
			ctx._resizeListenersAttached = true;
			var onResize = function () { ctx._metricsDirty = true; };
			window.addEventListener("resize", onResize, { passive: true });
			if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
				document.addEventListener("fullscreenchange", onResize, { passive: true });
				document.addEventListener("webkitfullscreenchange", onResize, { passive: true });
			}
		}
		if (gc && ctx._observedCanvas !== gc && typeof ResizeObserver === "function") {
			if (ctx._resizeObserver) {
				try { ctx._resizeObserver.disconnect(); } catch (e) {}
			}
			try {
				ctx._resizeObserver = new ResizeObserver(function () { ctx._metricsDirty = true; });
				ctx._resizeObserver.observe(gc);
				ctx._observedCanvas = gc;
			} catch (e) {
				ctx._observedCanvas = null;
			}
		}
	}

	function computeWindowMetrics(ctx) {
		var m = ctx._metrics;
		var gc = ctx._gameCanvas;
		if (!gc || gc.isConnected === false) {
			gc = findGameCanvas();
			if (gc !== ctx._gameCanvas) {
				ctx._gameCanvas = gc;
				ctx._metricsDirty = true;
			}
		}
		if (gc) {
			attachResizeTracking(ctx, gc);
			var curFbW = (gc.width | 0) || m.cssW || 854;
			var curFbH = (gc.height | 0) || m.cssH || 480;
			if (curFbW !== m.fbW || curFbH !== m.fbH) {
				ctx._metricsDirty = true;
			}
		}
		if (ctx._metricsDirty) {
			var fbW = 854, fbH = 480, cssW = 854, cssH = 480, left = 0, top = 0;
			if (gc) {
				var rect = gc.getBoundingClientRect ? gc.getBoundingClientRect() : null;
				cssW = Math.max(1, Math.round((rect && rect.width) || gc.clientWidth || gc.width || 854));
				cssH = Math.max(1, Math.round((rect && rect.height) || gc.clientHeight || gc.height || 480));
				left = rect ? Math.round(rect.left) : 0;
				top = rect ? Math.round(rect.top) : 0;
				fbW = Math.max(1, (gc.width | 0) || cssW);
				fbH = Math.max(1, (gc.height | 0) || cssH);
			}
			m.canvas = gc;
			m.fbW = fbW;
			m.fbH = fbH;
			m.cssW = cssW;
			m.cssH = cssH;
			m.left = left;
			m.top = top;
			ctx._metricsDirty = false;
			ctx._metricsVersion = (ctx._metricsVersion + 1) | 0;
		}
		var guiScale = 0;
		var em = ctx && ctx.eagler();
		var st = (em && em._liveState) || (ctx && ctx.cachedState) || null;
		if (st && typeof st.guiScale === "number" && st.guiScale > 0) {
			guiScale = st.guiScale | 0;
		} else if (em && typeof em.getGuiScale === "function") {
			try { guiScale = em.getGuiScale() | 0; } catch (e) { guiScale = 0; }
		}
		if (guiScale <= 0) {
			guiScale = 1;
			while (guiScale < 4 && Math.floor(m.fbW / (guiScale + 1)) >= 320 && Math.floor(m.fbH / (guiScale + 1)) >= 240) {
				guiScale++;
			}
		}
		if (m.guiScale !== guiScale || m.guiWidth !== Math.max(1, Math.ceil(m.fbW / guiScale)) || m.guiHeight !== Math.max(1, Math.ceil(m.fbH / guiScale))) {
			m.guiScale = guiScale;
			m.guiWidth = Math.max(1, Math.ceil(m.fbW / guiScale));
			m.guiHeight = Math.max(1, Math.ceil(m.fbH / guiScale));
		}
		return m;
	}

	function ensureOverlayCanvas(ctx) {
		if (typeof document === "undefined" || !document.body) { return null; }
		var m = computeWindowMetrics(ctx);
		var ov = ctx.overlayCanvas;
		if (!ov || (typeof document.body.contains === "function" && !document.body.contains(ov))) {
			ov = document.getElementById("eagler-mod-hud-canvas");
			if (!ov) {
				ov = document.createElement("canvas");
				ov.id = "eagler-mod-hud-canvas";
				ov.style.position = "fixed";
				ov.style.pointerEvents = "none";
				ov.style.zIndex = "25";
				ov.style.background = "transparent";
				ov.style.imageRendering = "pixelated";
				ov.style.display = "none";
				document.body.appendChild(ov);
			}
			ctx.overlayCanvas = ov;
			ctx.overlayCtx = ov.getContext("2d");
			ctx._overlayVisible = ov.style.display !== "none";
			ctx._ovLayoutVersion = -1;
		}
		if (ctx._ovLayoutVersion !== ctx._metricsVersion || ov.width !== m.fbW || ov.height !== m.fbH) {
			if (ov.width !== m.fbW || ov.height !== m.fbH) {
				ov.width = m.fbW;
				ov.height = m.fbH;
				ctx._lastRenderW = -1;
			}
			var leftPx = m.left + "px", topPx = m.top + "px", wPx = m.cssW + "px", hPx = m.cssH + "px";
			if (ov.style.left !== leftPx) { ov.style.left = leftPx; }
			if (ov.style.top !== topPx) { ov.style.top = topPx; }
			if (ov.style.width !== wPx) { ov.style.width = wPx; }
			if (ov.style.height !== hPx) { ov.style.height = hPx; }
			ctx._ovLayoutVersion = ctx._metricsVersion;
		}
		var handle = ctx._overlayHandle;
		handle.canvas = ov;
		handle.ctx2d = ctx.overlayCtx;
		handle.metrics = m;
		return handle;
	}

	function getMinecraftInstance(ctx) {
		if (!ctx.minecraftSingleton) {
			ctx.minecraftSingleton = ctx.makeObj("net/minecraft/client/Minecraft");
			Object.defineProperties(ctx.minecraftSingleton, {
				player: { enumerable: true, configurable: true, get: function () { return getPlayerInstance(ctx); } },
				level: { enumerable: true, configurable: true, get: function () { return getLevelInstance(ctx); } },
				options: { enumerable: true, configurable: true, get: function () { return getOptionsInstance(ctx); } },
				screen: { enumerable: true, configurable: true, get: function () { var s = ctx.getGameState(false); return makeScreenObj(ctx, s.screen, s.screenTitle); } },
				gui: { enumerable: true, configurable: true, get: function () { return getGuiInstance(ctx); } },
				font: { enumerable: true, configurable: true, get: function () { return getFontInstance(ctx); } },
				window: { enumerable: true, configurable: true, get: function () { return getWindowInstance(ctx); } }
			});
		}
		return ctx.minecraftSingleton;
	}

	function getWindowInstance(ctx) {
		if (!ctx.windowSingleton) { ctx.windowSingleton = ctx.makeObj("com/mojang/blaze3d/platform/Window"); }
		return ctx.windowSingleton;
	}

	function getFontInstance(ctx) {
		if (!ctx.fontSingleton) { ctx.fontSingleton = ctx.makeObj("net/minecraft/client/gui/Font", { lineHeight: 9 }); }
		return ctx.fontSingleton;
	}

	function getGuiInstance(ctx) {
		if (!ctx.guiSingleton) { ctx.guiSingleton = ctx.makeObj("net/minecraft/client/gui/Gui"); }
		return ctx.guiSingleton;
	}

	function getOptionsInstance(ctx) {
		if (!ctx.optionsSingleton) { ctx.optionsSingleton = ctx.makeObj("net/minecraft/client/Options"); }
		return ctx.optionsSingleton;
	}

	function getDeltaTrackerInstance(ctx, tickDelta) {
		if (!ctx.deltaTrackerSingleton) {
			ctx.deltaTrackerSingleton = ctx.makeObj("net/minecraft/client/DeltaTracker", { _partial: 0, _ticks: 1 });
		}
		if (typeof tickDelta === "number" && !isNaN(tickDelta)) {
			ctx.deltaTrackerSingleton._partial = Math.max(0, Math.min(1, tickDelta));
		}
		return ctx.deltaTrackerSingleton;
	}

	function getGuiGraphicsInstance(ctx) {
		if (!ctx.guiGraphicsSingleton) {
			ctx.guiGraphicsSingleton = ctx.makeObj("net/minecraft/client/gui/GuiGraphics", {
				_ctx: ctx, _ctx2d: null, _recording: false, _guiWidth: 427, _guiHeight: 240, _guiScale: 2
			});
		}
		return ctx.guiGraphicsSingleton;
	}

	function getPoseStackInstance(ctx, gg) {
		if (!ctx.poseStackSingleton) {
			ctx.poseStackSingleton = ctx.makeObj("com/mojang/blaze3d/vertex/PoseStack", { _ctx: ctx, _gg: null, _ctx2d: null });
		}
		ctx.poseStackSingleton._gg = gg;
		ctx.poseStackSingleton._ctx2d = gg ? gg._ctx2d : null;
		return ctx.poseStackSingleton;
	}

	function getCameraInstance(ctx) {
		if (!ctx.cameraSingleton) {
			ctx.cameraSingleton = ctx.makeObj("net/minecraft/client/Camera");
		}
		return ctx.cameraSingleton;
	}

	function getOrCreatePlayerInstance(ctx) {
		if (!ctx.playerSingleton) {
			ctx.playerSingleton = ctx.makeObj("net/minecraft/client/player/LocalPlayer");
			Object.defineProperties(ctx.playerSingleton, {
				experienceLevel: { enumerable: true, configurable: true, get: function () { var p = ctx.getGameState(false).player; return p ? (p.xpLevel | 0) : 0; } },
				experienceProgress: { enumerable: true, configurable: true, get: function () { var p = ctx.getGameState(false).player; return p && typeof p.xpProgress === "number" ? p.xpProgress : 0; } },
				tickCount: { enumerable: true, configurable: true, get: function () { return ctx.getGameState(false).tick | 0; } }
			});
		}
		return ctx.playerSingleton;
	}

	function getPlayerInstance(ctx) {
		var st = ctx.getGameState(false);
		if (!st || !st.inWorld || !st.player) { return null; }
		return getOrCreatePlayerInstance(ctx);
	}

	function getServerPlayerInstance(ctx) {
		if (!ctx._serverPlayerSingleton) {
			ctx._serverPlayerSingleton = ctx.makeObj("net/minecraft/server/level/ServerPlayer", {});
		}
		return ctx._serverPlayerSingleton;
	}

	function getLevelInstance(ctx) {
		var st = ctx.getGameState(false);
		if (!st || !st.inWorld || !st.world) { return null; }
		if (!ctx.levelSingleton) {
			ctx.levelSingleton = ctx.makeObj("net/minecraft/client/multiplayer/ClientLevel", { isClientSide: true });
		}
		return ctx.levelSingleton;
	}

	function installMinecraftBridge(ctx) {
		var rt = ctx.rt;

		var cfSpecs = [
			["BLACK", "0", 0x000000, true], ["DARK_BLUE", "1", 0x0000aa, true],
			["DARK_GREEN", "2", 0x00aa00, true], ["DARK_AQUA", "3", 0x00aaaa, true],
			["DARK_RED", "4", 0xaa0000, true], ["DARK_PURPLE", "5", 0xaa00aa, true],
			["GOLD", "6", 0xffaa00, true], ["GRAY", "7", 0xaaaaaa, true],
			["DARK_GRAY", "8", 0x555555, true], ["BLUE", "9", 0x5555ff, true],
			["GREEN", "a", 0x55ff55, true], ["AQUA", "b", 0x55ffff, true],
			["RED", "c", 0xff5555, true], ["LIGHT_PURPLE", "d", 0xff55ff, true],
			["YELLOW", "e", 0xffff55, true], ["WHITE", "f", 0xffffff, true],
			["OBFUSCATED", "k", null, false], ["BOLD", "l", null, false],
			["STRIKETHROUGH", "m", null, false], ["UNDERLINE", "n", null, false],
			["ITALIC", "o", null, false], ["RESET", "r", null, false]
		];
		var cfStatics = {};
		var cfList = [];
		var cfMethods = {
			getChar: function () { return this._code.charCodeAt(0); }, "getChar()C": function () { return this._code.charCodeAt(0); },
			getColor: function () { return this._color === null ? null : ctx.nativeDefs["java/lang/Integer"].staticMethods.valueOf(this._color); },
			"getColor()Ljava/lang/Integer;": function () { return this.getColor(); },
			getName: function () { return this._enumName.toLowerCase(); }, "getName()Ljava/lang/String;": function () { return this._enumName.toLowerCase(); },
			isColor: function () { return !!this._isColor; }, "isColor()Z": function () { return !!this._isColor; },
			isFormat: function () { return !this._isColor && this._code !== "r"; }, "isFormat()Z": function () { return !this._isColor && this._code !== "r"; },
			toString: function () { return "\u00a7" + this._code; }, "toString()Ljava/lang/String;": function () { return "\u00a7" + this._code; }
		};
		ctx.regClass("net/minecraft/ChatFormatting", {
			superName: "java/lang/Enum",
			statics: cfStatics,
			methods: cfMethods,
			staticMethods: {
				values: function () { return makeObjectArray(rt, "Lnet/minecraft/ChatFormatting;", cfList); },
				valueOf: function (n) { return cfStatics[toJsStr(n)] || cfStatics.WHITE; },
				stripFormatting: function (s) { return s === null || s === undefined ? null : toJsStr(s).replace(/\u00a7[0-9a-fk-or]/gi, ""); },
				"stripFormatting(Ljava/lang/String;)Ljava/lang/String;": function (s) { return s === null || s === undefined ? null : toJsStr(s).replace(/\u00a7[0-9a-fk-or]/gi, ""); },
				getByCode: function (c) {
					var ch = String.fromCharCode(toCharCode(c)).toLowerCase();
					for (var i = 0; i < cfList.length; i++) { if (cfList[i]._code === ch) { return cfList[i]; } }
					return null;
				},
				getByName: function (n) { return n ? (cfStatics[toJsStr(n).toUpperCase()] || null) : null; }
			}
		});
		for (var ci = 0; ci < cfSpecs.length; ci++) {
			var sp = cfSpecs[ci];
			var cfObj = ctx.makeObj("net/minecraft/ChatFormatting", {
				_enumName: sp[0], _ordinal: ci, _code: sp[1], _color: sp[2], _isColor: sp[3]
			});
			cfStatics[sp[0]] = cfObj;
			ctx.setStaticField("net/minecraft/ChatFormatting", sp[0], cfObj);
			cfList.push(cfObj);
		}
		ctx.regAlias("net/minecraft/network/chat/ChatFormatting", "net/minecraft/ChatFormatting");

		var styleEmpty = null;
		var styleMethods = {
			withColor: function (c) {
				var col = (c && typeof c === "object" && typeof c._color === "number") ? c._color : toInt(c);
				return ctx.makeObj("net/minecraft/network/chat/Style", { _color: col, _bold: this._bold, _italic: this._italic, _code: (c && c._code) || this._code });
			},
			withBold: function (b) { return ctx.makeObj("net/minecraft/network/chat/Style", { _color: this._color, _bold: toBool(b), _italic: this._italic, _code: this._code }); },
			withItalic: function (b) { return ctx.makeObj("net/minecraft/network/chat/Style", { _color: this._color, _bold: this._bold, _italic: toBool(b), _code: this._code }); },
			applyFormat: function (cf) {
				if (!cf || !cf._code) { return this; }
				return ctx.makeObj("net/minecraft/network/chat/Style", { _color: cf._color != null ? cf._color : this._color, _bold: cf._code === "l" ? true : this._bold, _italic: cf._code === "o" ? true : this._italic, _code: cf._code });
			}
		};
		var styleFields = {};
		ctx.regClass("net/minecraft/network/chat/Style", { statics: styleFields, methods: styleMethods });
		styleEmpty = ctx.makeObj("net/minecraft/network/chat/Style", { _color: null, _bold: false, _italic: false, _code: "" });
		ctx.setStaticField("net/minecraft/network/chat/Style", "EMPTY", styleEmpty);

		var compMethods = {
			getString: function (maxLen) {
				var out = String(this._text || "");
				var sibs = this._siblings;
				if (sibs && sibs.length > 0) {
					for (var i = 0; i < sibs.length; i++) { out += sibs[i].getString(); }
				}
				if (arguments.length >= 1 && typeof maxLen === "number") { return out.slice(0, toInt(maxLen)); }
				return out;
			},
			"getString()Ljava/lang/String;": function () { return compMethods.getString.call(this); },
			"getString(I)Ljava/lang/String;": function (m) { return compMethods.getString.call(this, m); },
			_formattedString: function () {
				var pre = this._stylePrefix || "";
				var out = pre ? (pre + String(this._text || "")) : String(this._text || "");
				var sibs = this._siblings;
				if (sibs && sibs.length > 0) {
					for (var i = 0; i < sibs.length; i++) {
						out += (typeof sibs[i]._formattedString === "function" ? sibs[i]._formattedString() : sibs[i].getString());
					}
				}
				return out;
			},
			copy: function () {
				var o = makeComponentLiteral(ctx, this._text || "");
				o._siblings = this._siblings ? this._siblings.slice() : null;
				o._stylePrefix = this._stylePrefix || "";
				o._colorInt = this._colorInt != null ? this._colorInt : null;
				return o;
			},
			"copy()Lnet/minecraft/network/chat/MutableComponent;": function () { return compMethods.copy.call(this); },
			plainCopy: function () { return makeComponentLiteral(ctx, compMethods.getString.call(this)); },
			getStyle: function () { return this._style || styleEmpty; },
			getSiblings: function () {
				if (!this._siblings) { this._siblings = []; }
				return ctx.makeObj("java/util/ArrayList", { _arr: this._siblings });
			},
			toString: function () { return compMethods.getString.call(this); },
			"toString()Ljava/lang/String;": function () { return compMethods.getString.call(this); }
		};
		var compStatics = {
			literal: function (s) { return makeComponentLiteral(ctx, s); },
			"literal(Ljava/lang/String;)Lnet/minecraft/network/chat/MutableComponent;": function (s) { return makeComponentLiteral(ctx, s); },
			translatable: function (key, args) {
				var k = toJsStr(key);
				var a = unwrapArray(args);
				if (a && a.length) {
					var i = 0;
					k = k.replace(/%[sd]/g, function () { return i < a.length ? javaToString(rt, a[i++]) : ""; });
				}
				return makeComponentLiteral(ctx, k);
			},
			"translatable(Ljava/lang/String;)Lnet/minecraft/network/chat/MutableComponent;": function (k) { return makeComponentLiteral(ctx, k); },
			"translatable(Ljava/lang/String;[Ljava/lang/Object;)Lnet/minecraft/network/chat/MutableComponent;": function (k, a) { return compStatics.translatable(k, a); },
			empty: function () { return makeComponentLiteral(ctx, ""); },
			"empty()Lnet/minecraft/network/chat/MutableComponent;": function () { return makeComponentLiteral(ctx, ""); },
			nullToEmpty: function (s) { return makeComponentLiteral(ctx, s === null || s === undefined ? "" : s); },
			"nullToEmpty(Ljava/lang/String;)Lnet/minecraft/network/chat/Component;": function (s) { return makeComponentLiteral(ctx, s === null || s === undefined ? "" : s); },
			keybind: function (k) { return makeComponentLiteral(ctx, k); }
		};
		ctx.regClass("net/minecraft/network/chat/Component", { isInterface: true, methods: compMethods, staticMethods: compStatics });

		var mutCompMethods = Object.assign({}, compMethods, {
			append: function (x) {
				if (!this._siblings) { this._siblings = []; }
				if (isJavaString(x)) { this._siblings.push(makeComponentLiteral(ctx, toJsStr(x))); }
				else if (x) { this._siblings.push(x); }
				return this;
			},
			"append(Ljava/lang/String;)Lnet/minecraft/network/chat/MutableComponent;": function (s) { return mutCompMethods.append.call(this, s); },
			"append(Lnet/minecraft/network/chat/Component;)Lnet/minecraft/network/chat/MutableComponent;": function (c) { return mutCompMethods.append.call(this, c); },
			withStyle: function (arg) {
				if (arg && typeof arg === "object") {
					if (arg._code) {
						this._stylePrefix = (this._stylePrefix || "") + "\u00a7" + arg._code;
						if (typeof arg._color === "number") { this._colorInt = arg._color; }
					} else if (Array.isArray(arg) || Array.isArray(arg.data)) {
						var arr = unwrapArray(arg);
						for (var i = 0; i < arr.length; i++) {
							if (arr[i] && arr[i]._code) {
								this._stylePrefix = (this._stylePrefix || "") + "\u00a7" + arr[i]._code;
								if (typeof arr[i]._color === "number") { this._colorInt = arr[i]._color; }
							}
						}
					} else if (getClassNameOf(arg) === "net/minecraft/network/chat/Style") {
						this._style = arg;
						if (arg._code) { this._stylePrefix = (this._stylePrefix || "") + "\u00a7" + arg._code; }
						if (typeof arg._color === "number") { this._colorInt = arg._color; }
					} else {
						var st2 = invokeJavaCallback(rt, arg, "apply", "(Ljava/lang/Object;)Ljava/lang/Object;", [this._style || styleEmpty]);
						if (st2 && getClassNameOf(st2) === "net/minecraft/network/chat/Style") {
							this._style = st2;
							if (typeof st2._color === "number") { this._colorInt = st2._color; }
						}
					}
				}
				return this;
			},
			"withStyle(Lnet/minecraft/ChatFormatting;)Lnet/minecraft/network/chat/MutableComponent;": function (cf) { return mutCompMethods.withStyle.call(this, cf); },
			"withStyle([Lnet/minecraft/ChatFormatting;)Lnet/minecraft/network/chat/MutableComponent;": function (cfs) { return mutCompMethods.withStyle.call(this, cfs); },
			"withStyle(Ljava/util/function/UnaryOperator;)Lnet/minecraft/network/chat/MutableComponent;": function (op) { return mutCompMethods.withStyle.call(this, op); },
			"withStyle(Lnet/minecraft/network/chat/Style;)Lnet/minecraft/network/chat/MutableComponent;": function (st) { return mutCompMethods.withStyle.call(this, st); },
			withColor: function (rgb) { this._colorInt = toInt(rgb); return this; },
			"withColor(I)Lnet/minecraft/network/chat/MutableComponent;": function (rgb) { this._colorInt = toInt(rgb); return this; },
			setStyle: function (st) { this._style = st; return this; }
		});
		ctx.regClass("net/minecraft/network/chat/MutableComponent", {
			interfaces: ["net/minecraft/network/chat/Component"],
			methods: mutCompMethods,
			staticMethods: compStatics
		});

		function makeIdentifier(ns, path) {
			var proto = ctx._idProto || (ctx._idProto = ctx.getProto("net/minecraft/resources/Identifier"));
			var o = Object.create(proto);
			o.__cls = "net/minecraft/resources/Identifier";
			o.__class = "net/minecraft/resources/Identifier";
			o.$class = "net/minecraft/resources/Identifier";
			o._ns = String(ns || "minecraft");
			o._path = String(path || "");
			return o;
		}
		function parseIdentifier(raw) {
			if (raw === null || raw === undefined) { return null; }
			var s = toJsStr(raw);
			var idx = s.indexOf(":");
			if (idx >= 0) { return makeIdentifier(s.slice(0, idx) || "minecraft", s.slice(idx + 1)); }
			return makeIdentifier("minecraft", s);
		}
		var idMethods = {
			"<init>": function (a, b) {
				if (arguments.length >= 2) { this._ns = toJsStr(a); this._path = toJsStr(b); }
				else { var p = parseIdentifier(a); this._ns = p._ns; this._path = p._path; }
			},
			"<init>(Ljava/lang/String;Ljava/lang/String;)V": function (ns, p) { this._ns = toJsStr(ns); this._path = toJsStr(p); },
			"<init>(Ljava/lang/String;)V": function (s) { var p = parseIdentifier(s); this._ns = p._ns; this._path = p._path; },
			getNamespace: function () { return this._ns || "minecraft"; }, "getNamespace()Ljava/lang/String;": function () { return this._ns || "minecraft"; },
			getPath: function () { return this._path || ""; }, "getPath()Ljava/lang/String;": function () { return this._path || ""; },
			toString: function () { return (this._ns || "minecraft") + ":" + (this._path || ""); },
			"toString()Ljava/lang/String;": function () { return (this._ns || "minecraft") + ":" + (this._path || ""); },
			equals: function (o) { return !!(o && o._ns === this._ns && o._path === this._path); },
			"equals(Ljava/lang/Object;)Z": function (o) { return !!(o && o._ns === this._ns && o._path === this._path); },
			hashCode: function () { return javaStringHash((this._ns || "minecraft") + ":" + (this._path || "")); },
			"hashCode()I": function () { return javaStringHash((this._ns || "minecraft") + ":" + (this._path || "")); },
			compareTo: function (o) { var a = this.toString(), b = o ? o.toString() : ""; return a < b ? -1 : (a > b ? 1 : 0); },
			withPrefix: function (pre) { return makeIdentifier(this._ns, toJsStr(pre) + (this._path || "")); },
			withSuffix: function (suf) { return makeIdentifier(this._ns, (this._path || "") + toJsStr(suf)); },
			withPath: function (p) { return makeIdentifier(this._ns, toJsStr(p)); }
		};
		var idStatics = {
			fromNamespaceAndPath: function (ns, p) { return makeIdentifier(toJsStr(ns), toJsStr(p)); },
			"fromNamespaceAndPath(Ljava/lang/String;Ljava/lang/String;)Lnet/minecraft/resources/Identifier;": function (ns, p) { return makeIdentifier(toJsStr(ns), toJsStr(p)); },
			"fromNamespaceAndPath(Ljava/lang/String;Ljava/lang/String;)Lnet/minecraft/resources/ResourceLocation;": function (ns, p) { return makeIdentifier(toJsStr(ns), toJsStr(p)); },
			of: function (ns, p) { return arguments.length >= 2 ? makeIdentifier(toJsStr(ns), toJsStr(p)) : parseIdentifier(ns); },
			parse: parseIdentifier,
			"parse(Ljava/lang/String;)Lnet/minecraft/resources/Identifier;": parseIdentifier,
			"parse(Ljava/lang/String;)Lnet/minecraft/resources/ResourceLocation;": parseIdentifier,
			tryParse: parseIdentifier,
			"tryParse(Ljava/lang/String;)Lnet/minecraft/resources/Identifier;": parseIdentifier,
			"tryParse(Ljava/lang/String;)Lnet/minecraft/resources/ResourceLocation;": parseIdentifier,
			withDefaultNamespace: function (p) { return makeIdentifier("minecraft", toJsStr(p)); },
			"withDefaultNamespace(Ljava/lang/String;)Lnet/minecraft/resources/Identifier;": function (p) { return makeIdentifier("minecraft", toJsStr(p)); },
			"withDefaultNamespace(Ljava/lang/String;)Lnet/minecraft/resources/ResourceLocation;": function (p) { return makeIdentifier("minecraft", toJsStr(p)); },
			tryBuild: function (ns, p) { return makeIdentifier(toJsStr(ns), toJsStr(p)); }
		};
		ctx.regClass("net/minecraft/resources/Identifier", {
			interfaces: ["java/lang/Comparable"],
			statics: { CODEC: { __cls: "com/mojang/serialization/Codec" } },
			methods: idMethods,
			staticMethods: idStatics
		});
		ctx.regAlias("net/minecraft/resources/ResourceLocation", "net/minecraft/resources/Identifier");

		var packTypeStatics = {};
		var packTypeList = [];
		ctx.regClass("net/minecraft/server/packs/PackType", {
			superName: "java/lang/Enum",
			statics: packTypeStatics,
			methods: {
				getDirectory: function () { return this._dir || "assets"; },
				"getDirectory()Ljava/lang/String;": function () { return this._dir || "assets"; }
			},
			staticMethods: {
				values: function () { return makeObjectArray(rt, "Lnet/minecraft/server/packs/PackType;", packTypeList); }
			}
		});
		var packTypeClient = ctx.makeObj("net/minecraft/server/packs/PackType", { _enumName: "CLIENT_RESOURCES", _ordinal: 0, _dir: "assets" });
		var packTypeServer = ctx.makeObj("net/minecraft/server/packs/PackType", { _enumName: "SERVER_DATA", _ordinal: 1, _dir: "data" });
		packTypeStatics.CLIENT_RESOURCES = packTypeClient;
		packTypeStatics.SERVER_DATA = packTypeServer;
		ctx.setStaticField("net/minecraft/server/packs/PackType", "CLIENT_RESOURCES", packTypeClient);
		ctx.setStaticField("net/minecraft/server/packs/PackType", "SERVER_DATA", packTypeServer);
		packTypeList.push(packTypeClient, packTypeServer);
		ctx.regClass("net/minecraft/util/StringRepresentable$EnumCodec", {
			interfaces: ["com/mojang/serialization/Codec"],
			methods: {
				xmap: RET_THIS, comapFlatMap: RET_THIS, flatXmap: RET_THIS,
				listOf: RET_THIS, fieldOf: RET_THIS, optionalFieldOf: RET_THIS,
				byName: function (n, def) { return def !== undefined ? def : null; }
			}
		});
		ctx.regClass("net/minecraft/util/StringRepresentable", {
			isInterface: true,
			staticMethods: {
				fromEnum: function () { return ctx.makeObj("net/minecraft/util/StringRepresentable$EnumCodec", {}); },
				fromEnumWithMapping: function () { return ctx.makeObj("net/minecraft/util/StringRepresentable$EnumCodec", {}); },
				fromValues: function () { return ctx.makeObj("net/minecraft/util/StringRepresentable$EnumCodec", {}); }
			}
		});
		ctx.regClass("net/minecraft/network/chat/TextColor", {
			methods: {
				getValue: function () { return this._val | 0; }, "getValue()I": function () { return this._val | 0; },
				serialize: function () { return "#" + ((this._val | 0) & 0xffffff).toString(16).padStart(6, "0"); }
			},
			staticMethods: {
				fromRgb: function (v) { return ctx.makeObj("net/minecraft/network/chat/TextColor", { _val: toInt(v) & 0xffffff }); },
				fromLegacyFormat: function (cf) { return ctx.makeObj("net/minecraft/network/chat/TextColor", { _val: (cf && typeof cf._color === "number") ? cf._color : 0xffffff }); },
				parseColor: function (s) {
					var str = toJsStr(s || "#ffffff").replace(/^#/, "");
					var n = parseInt(str, 16);
					return ctx.makeObj("net/minecraft/network/chat/TextColor", { _val: isNaN(n) ? 0xffffff : (n & 0xffffff) });
				}
			}
		});
		var mobCatNames = ["MONSTER", "CREATURE", "AMBIENT", "AXOLOTLS", "UNDERGROUND_WATER_CREATURE", "WATER_CREATURE", "WATER_AMBIENT", "MISC"];
		var mobCatStatics = {};
		var mobCatList = [];
		ctx.regClass("net/minecraft/world/entity/MobCategory", {
			superName: "java/lang/Enum",
			statics: mobCatStatics,
			methods: { getName: function () { return (this._enumName || "misc").toLowerCase(); }, getMaxInstancesPerChunk: function () { return 70; }, isFriendly: function () { return this._enumName !== "MONSTER"; } },
			staticMethods: { values: function () { return makeObjectArray(rt, "Lnet/minecraft/world/entity/MobCategory;", mobCatList); } }
		});
		for (var mci = 0; mci < mobCatNames.length; mci++) {
			var mcObj = ctx.makeObj("net/minecraft/world/entity/MobCategory", { _enumName: mobCatNames[mci], _ordinal: mci });
			mobCatStatics[mobCatNames[mci]] = mcObj;
			ctx.setStaticField("net/minecraft/world/entity/MobCategory", mobCatNames[mci], mcObj);
			mobCatList.push(mcObj);
		}
		var eqNames = ["MAINHAND", "OFFHAND", "FEET", "LEGS", "CHEST", "HEAD", "BODY", "SADDLE"];
		var eqStatics = {};
		var eqList = [];
		ctx.regClass("net/minecraft/world/entity/EquipmentSlot", {
			superName: "java/lang/Enum",
			statics: eqStatics,
			methods: { getName: function () { return (this._enumName || "mainhand").toLowerCase(); }, getIndex: function () { return this._ordinal | 0; } },
			staticMethods: { values: function () { return makeObjectArray(rt, "Lnet/minecraft/world/entity/EquipmentSlot;", eqList); } }
		});
		for (var eqi = 0; eqi < eqNames.length; eqi++) {
			var eqObj = ctx.makeObj("net/minecraft/world/entity/EquipmentSlot", { _enumName: eqNames[eqi], _ordinal: eqi });
			eqStatics[eqNames[eqi]] = eqObj;
			ctx.setStaticField("net/minecraft/world/entity/EquipmentSlot", eqNames[eqi], eqObj);
			eqList.push(eqObj);
		}
		ctx.regClass("net/minecraft/world/phys/AABB", {
			methods: {
				"<init>": function (x1, y1, z1, x2, y2, z2) {
					this.minX = toNum(x1); this.minY = toNum(y1); this.minZ = toNum(z1);
					this.maxX = toNum(x2); this.maxY = toNum(y2); this.maxZ = toNum(z2);
				},
				inflate: function (dx, dy, dz) {
					var a = toNum(dx), b = arguments.length >= 2 ? toNum(dy) : a, c = arguments.length >= 3 ? toNum(dz) : a;
					return ctx.makeObj("net/minecraft/world/phys/AABB", { minX: this.minX - a, minY: this.minY - b, minZ: this.minZ - c, maxX: this.maxX + a, maxY: this.maxY + b, maxZ: this.maxZ + c });
				},
				getXsize: function () { return this.maxX - this.minX; },
				getYsize: function () { return this.maxY - this.minY; },
				getZsize: function () { return this.maxZ - this.minZ; }
			}
		});
		ctx.regClass("net/minecraft/world/SimpleContainer", {
			methods: {
				"<init>": function (sz) { this._items = new Array(Math.max(0, toInt(sz))); },
				getContainerSize: function () { return (this._items || []).length; },
				getItem: function (i) { return (this._items && this._items[toInt(i)]) || ctx.emptyItemStack; },
				setItem: function (i, st) { if (this._items) { this._items[toInt(i)] = st; } },
				isEmpty: function () { return true; }
			}
		});
		ctx.regClass("net/minecraft/client/gui/components/debug/DebugEntryCategory", {
			methods: { "<init>": function (label, order) { this._label = label; this._order = toNum(order); } }
		});
		ctx.regClass("net/minecraft/client/gui/components/debug/DebugEntryNoop", { methods: { "<init>": NOOP_FN } });
		var debugEntriesById = ctx.makeObj("java/util/LinkedHashMap", { _entries: [] });
		var debugProfilesMap = ctx.makeObj("java/util/LinkedHashMap", { _entries: [] });
		ctx.regClass("net/minecraft/client/gui/components/debug/DebugScreenEntries", {
			statics: { PROFILES: debugProfilesMap, ENTRIES_BY_ID: debugEntriesById },
			staticMethods: {
				register: function (id, entry) {
					if (id && entry) { rt.invokeInterface(debugEntriesById, "java/util/Map", "put", "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;", [id, entry]); }
					return id;
				},
				getEntry: function (id) {
					return id ? rt.invokeInterface(debugEntriesById, "java/util/Map", "get", "(Ljava/lang/Object;)Ljava/lang/Object;", [id]) : null;
				}
			}
		});
		ctx.setDynamicStaticFields("net/minecraft/client/gui/components/debug/DebugScreenEntries", function (prop) {
			return parseIdentifier("minecraft:" + String(prop).toLowerCase());
		}, { PROFILES: debugProfilesMap, ENTRIES_BY_ID: debugEntriesById });
		ctx.regClass("net/minecraft/client/gui/components/debug/DebugScreenEntryList", {
			methods: {
				isOverlayVisible: function () { return !!(ctx.getGameState(false) && ctx.getGameState(false).debugOverlay); },
				"isOverlayVisible()Z": function () { return this.isOverlayVisible(); },
				setOverlayVisible: NOOP_FN,
				isCurrentlyEnabled: function () { return false; },
				getCurrentlyEnabled: function () { return ctx.makeObj("java/util/HashSet", { _arr: [] }); }
			}
		});
		ctx.regClass("net/minecraft/client/gui/components/DebugScreenOverlay", {
			fields: { minecraft: { get: function () { return getMinecraftInstance(ctx); } } },
			methods: {
				showDebugScreen: function () { return !!(ctx.getGameState(false) && ctx.getGameState(false).debugOverlay); },
				"showDebugScreen()Z": function () { return this.showDebugScreen(); },
				isOverlayVisible: function () { return this.showDebugScreen(); },
				reset: NOOP_FN
			}
		});
		ctx.regClass("net/minecraft/client/renderer/fog/FogData", {
			methods: { "<init>": function () { this.environmentalStart = 0; this.environmentalEnd = 192; this.renderDistanceStart = 0; this.renderDistanceEnd = 192; this.skyEnd = 192; this.cloudEnd = 192; } }
		});
		ctx.regClass("net/minecraft/client/resources/sounds/SoundInstance", {
			isInterface: true,
			methods: {
				getLocation: function () { return this._id || parseIdentifier("minecraft:empty"); },
				getIdentifier: function () { return this._id || parseIdentifier("minecraft:empty"); },
				getVolume: function () { return Math.fround(this._volume != null ? this._volume : 1.0); },
				getPitch: function () { return Math.fround(this._pitch != null ? this._pitch : 1.0); }
			}
		});
		ctx.regClass("net/minecraft/network/chat/ComponentSerialization", {
			statics: { CODEC: { __cls: "com/mojang/serialization/Codec" }, FLAT_CODEC: { __cls: "com/mojang/serialization/Codec" } }
		});
		ctx.regClass("net/minecraft/core/BlockPos$MutableBlockPos", {
			superName: "net/minecraft/core/BlockPos",
			methods: {
				"<init>": function (x, y, z) { this.x = toInt(x); this.y = toInt(y); this.z = toInt(z); },
				set: function (x, y, z) {
					if (arguments.length === 1 && x && typeof x === "object") {
						this.x = toInt(x.x); this.y = toInt(x.y); this.z = toInt(x.z);
					} else {
						this.x = toInt(x); this.y = toInt(y); this.z = toInt(z);
					}
					return this;
				},
				setX: function (x) { this.x = toInt(x); return this; },
				setY: function (y) { this.y = toInt(y); return this; },
				setZ: function (z) { this.z = toInt(z); return this; },
				move: function (a, b, c) {
					if (arguments.length >= 3) {
						this.x = (this.x + toInt(a)) | 0; this.y = (this.y + toInt(b)) | 0; this.z = (this.z + toInt(c)) | 0;
					} else if (a && typeof a === "object") {
						var dist = arguments.length >= 2 ? toInt(b) : 1;
						this.x = (this.x + toInt(a.x || a._stepX || 0) * dist) | 0;
						this.y = (this.y + toInt(a.y || a._stepY || 0) * dist) | 0;
						this.z = (this.z + toInt(a.z || a._stepZ || 0) * dist) | 0;
					}
					return this;
				},
				immutable: function () { return makeBlockPosObj(ctx, this.x, this.y, this.z); },
				mutable: RET_THIS
			}
		});
		var dirSpecs = [["DOWN", 0, 0, -1, 0], ["UP", 1, 0, 1, 0], ["NORTH", 2, 0, 0, -1], ["SOUTH", 3, 0, 0, 1], ["WEST", 4, -1, 0, 0], ["EAST", 5, 1, 0, 0]];
		var dirStatics = {};
		var dirList = [];
		ctx.regClass("net/minecraft/core/Direction", {
			superName: "java/lang/Enum",
			statics: dirStatics,
			methods: {
				getName: function () { return (this._enumName || "north").toLowerCase(); },
				get3DDataValue: function () { return this._ordinal | 0; },
				getStepX: function () { return this._stepX | 0; },
				getStepY: function () { return this._stepY | 0; },
				getStepZ: function () { return this._stepZ | 0; }
			},
			staticMethods: { values: function () { return makeObjectArray(rt, "Lnet/minecraft/core/Direction;", dirList); } }
		});
		for (var di = 0; di < dirSpecs.length; di++) {
			var dObj = ctx.makeObj("net/minecraft/core/Direction", {
				_enumName: dirSpecs[di][0], _ordinal: dirSpecs[di][1],
				_stepX: dirSpecs[di][2], _stepY: dirSpecs[di][3], _stepZ: dirSpecs[di][4]
			});
			dirStatics[dirSpecs[di][0]] = dObj;
			ctx.setStaticField("net/minecraft/core/Direction", dirSpecs[di][0], dObj);
			dirList.push(dObj);
		}
		var axisNames = ["X", "Y", "Z"];
		var axisStatics = {};
		var axisList = [];
		ctx.regClass("net/minecraft/core/Direction$Axis", {
			superName: "java/lang/Enum",
			interfaces: ["net/minecraft/util/StringRepresentable"],
			statics: axisStatics,
			methods: {
				getName: function () { return (this._enumName || "x").toLowerCase(); },
				getSerializedName: function () { return (this._enumName || "x").toLowerCase(); },
				isVertical: function () { return this._enumName === "Y"; },
				isHorizontal: function () { return this._enumName !== "Y"; }
			},
			staticMethods: {
				values: function () { return makeObjectArray(rt, "Lnet/minecraft/core/Direction$Axis;", axisList); },
				valueOf: function (n) { return axisStatics[toJsStr(n)] || axisList[0]; },
				byName: function (n) { return axisStatics[toJsStr(n).toUpperCase()] || null; }
			}
		});
		for (var axi = 0; axi < axisNames.length; axi++) {
			var axObj = ctx.makeObj("net/minecraft/core/Direction$Axis", { _enumName: axisNames[axi], _ordinal: axi });
			axisStatics[axisNames[axi]] = axObj;
			ctx.setStaticField("net/minecraft/core/Direction$Axis", axisNames[axi], axObj);
			axisList.push(axObj);
		}
		var planeNames = ["HORIZONTAL", "VERTICAL"];
		var planeStatics = {};
		var planeList = [];
		ctx.regClass("net/minecraft/core/Direction$Plane", {
			superName: "java/lang/Enum",
			interfaces: ["java/lang/Iterable", "java/util/function/Predicate"],
			statics: planeStatics,
			methods: {
				test: function (d) { return !!d && (this._enumName === "VERTICAL" ? ((d._stepY | 0) !== 0) : ((d._stepY | 0) === 0)); },
				iterator: function () {
					var faces = this._enumName === "VERTICAL" ? [dirStatics.UP, dirStatics.DOWN] : [dirStatics.NORTH, dirStatics.EAST, dirStatics.SOUTH, dirStatics.WEST];
					return ctx.makeObj("java/util/Iterator", { _arr: faces, _idx: 0 });
				},
				stream: function () {
					var faces = this._enumName === "VERTICAL" ? [dirStatics.UP, dirStatics.DOWN] : [dirStatics.NORTH, dirStatics.EAST, dirStatics.SOUTH, dirStatics.WEST];
					return ctx.makeObj("java/util/stream/Stream", { _arr: faces.slice() });
				},
				length: function () { return this._enumName === "VERTICAL" ? 2 : 4; },
				getRandomDirection: function () { return this._enumName === "VERTICAL" ? dirStatics.UP : dirStatics.NORTH; }
			},
			staticMethods: {
				values: function () { return makeObjectArray(rt, "Lnet/minecraft/core/Direction$Plane;", planeList); },
				valueOf: function (n) { return planeStatics[toJsStr(n)] || planeList[0]; }
			}
		});
		for (var pli = 0; pli < planeNames.length; pli++) {
			var plObj = ctx.makeObj("net/minecraft/core/Direction$Plane", { _enumName: planeNames[pli], _ordinal: pli });
			planeStatics[planeNames[pli]] = plObj;
			ctx.setStaticField("net/minecraft/core/Direction$Plane", planeNames[pli], plObj);
			planeList.push(plObj);
		}
		var langInst = null;
		ctx.regClass("net/minecraft/locale/Language", {
			methods: {
				getOrDefault: function (k, def) { return arguments.length >= 2 && def !== undefined ? toJsStr(def) : toJsStr(k); },
				has: function () { return false; },
				isDefaultRightToLeft: function () { return false; }
			},
			staticMethods: { getInstance: function () { return langInst; } }
		});
		langInst = ctx.makeObj("net/minecraft/locale/Language", {});
		ctx.regClass("net/minecraft/client/resources/language/I18n", {
			staticMethods: {
				get: function (k) { return toJsStr(k); },
				exists: function () { return false; }
			}
		});
		function guavaDurationMs(dur, unit) {
			if (dur && typeof dur === "object" && typeof dur.toMillis === "function") {
				return toNum(dur.toMillis());
			}
			var n = toNum(dur);
			if (!(n > 0)) { return 0; }
			if (unit && typeof unit === "object") {
				if (typeof unit.toMillis === "function") { return toNum(unit.toMillis(n)); }
				var uName = String(unit._enumName || unit.name || "");
				if (uName === "NANOSECONDS") { return n / 1e6; }
				if (uName === "MICROSECONDS") { return n / 1e3; }
				if (uName === "MILLISECONDS") { return n; }
				if (uName === "SECONDS") { return n * 1000; }
				if (uName === "MINUTES") { return n * 60000; }
				if (uName === "HOURS") { return n * 3600000; }
				if (uName === "DAYS") { return n * 86400000; }
			}
			return n;
		}
		function guavaCacheMap(self) {
			return self._map || (self._map = ctx.makeObj("java/util/LinkedHashMap", { _entries: [] }));
		}
		function guavaCachePrune(self, now) {
			var m = self._map;
			if (!m || !m._entries || m._entries.length === 0) { return; }
			var expMs = self._expireMs | 0;
			if (expMs > 0) {
				var pruneInterval = expMs < 1000 ? expMs : 1000;
				if (!self._lastPruneMs || (now - self._lastPruneMs) >= pruneInterval) {
					self._lastPruneMs = now;
					var es = m._entries;
					for (var i = es.length - 1; i >= 0; i--) {
						var e = es[i];
						var t = e[3];
						if (t !== undefined && (now - t) > expMs) {
							ctx._mapDeleteEntry(m, e[0], e);
						}
					}
				}
			}
			var maxSz = self._maxSize | 0;
			if (maxSz > 0) {
				while (m._entries.length > maxSz) {
					var oldest = m._entries[0];
					ctx._mapDeleteEntry(m, oldest[0], oldest);
				}
			}
		}
		ctx.regClass("com/google/common/cache/Cache", {
			isInterface: true,
			methods: {
				getIfPresent: function (k) {
					var m = guavaCacheMap(this);
					var e = ctx._mapFindEntry(m, k);
					if (!e) { return null; }
					if ((this._expireMs | 0) > 0) {
						var t = e[3];
						if (t !== undefined) {
							var now = Date.now();
							if ((now - t) > this._expireMs) {
								ctx._mapDeleteEntry(m, e[0], e);
								return null;
							}
							if (this._expireOnAccess) { e[3] = now; }
						}
					}
					return e[1] !== undefined ? e[1] : null;
				},
				put: function (k, v) {
					var m = guavaCacheMap(this);
					var hm = ctx.nativeDefs["java/util/LinkedHashMap"].methods;
					hm.put.call(m, k, v);
					var now = (this._expireMs | 0) > 0 ? Date.now() : 0;
					if (now > 0) {
						var e = ctx._mapFindEntry(m, k);
						if (e) { e[3] = now; }
					}
					if ((this._maxSize | 0) > 0 || now > 0) { guavaCachePrune(this, now); }
				},
				invalidate: function (k) {
					if (this._map) { ctx.nativeDefs["java/util/LinkedHashMap"].methods.remove.call(this._map, k); }
				},
				invalidateAll: function () {
					if (this._map) { ctx.nativeDefs["java/util/LinkedHashMap"].methods.clear.call(this._map); }
				},
				asMap: function () { return guavaCacheMap(this); },
				size: function () { return makeLong(ctx, this._map ? ctx.nativeDefs["java/util/LinkedHashMap"].methods.size.call(this._map) : 0); }
			}
		});
		ctx.regClass("com/google/common/cache/CacheBuilder", {
			methods: {
				maximumSize: function (n) { this._maxSize = Math.max(0, toInt(n)); return this; },
				expireAfterWrite: function (d, u) { this._expireMs = Math.max(0, guavaDurationMs(d, u) | 0); this._expireOnAccess = false; return this; },
				expireAfterAccess: function (d, u) { this._expireMs = Math.max(0, guavaDurationMs(d, u) | 0); this._expireOnAccess = true; return this; },
				weakKeys: RET_THIS,
				weakValues: RET_THIS, concurrencyLevel: RET_THIS,
				build: function () {
					return ctx.makeObj("com/google/common/cache/Cache", {
						_map: ctx.makeObj("java/util/LinkedHashMap", { _entries: [] }),
						_maxSize: this._maxSize || 0,
						_expireMs: this._expireMs || 0,
						_expireOnAccess: !!this._expireOnAccess,
						_lastPruneMs: 0
					});
				}
			},
			staticMethods: { newBuilder: function () { return ctx.makeObj("com/google/common/cache/CacheBuilder", {}); } }
		});

		function makeResourceKey(regId, locId) {
			var rId = regId && regId._id ? regId._id : (regId && regId._ns ? regId : parseIdentifier(regId || "minecraft:root"));
			var lId = locId && locId._ns ? locId : parseIdentifier(locId || "minecraft:overworld");
			return ctx.makeObj("net/minecraft/resources/ResourceKey", { _registry: rId, _id: lId });
		}
		ctx.regClass("net/minecraft/resources/ResourceKey", {
			methods: {
				identifier: function () { return this._id || parseIdentifier("minecraft:overworld"); },
				"identifier()Lnet/minecraft/resources/Identifier;": function () { return this.identifier(); },
				location: function () { return this.identifier(); },
				"location()Lnet/minecraft/resources/ResourceLocation;": function () { return this.identifier(); },
				registry: function () { return this._registry || parseIdentifier("minecraft:root"); },
				"registry()Lnet/minecraft/resources/Identifier;": function () { return this.registry(); },
				registryKey: function () { return makeResourceKey("minecraft:root", this.registry()); },
				isFor: function (regKey) { return !!(regKey && javaEquals(rt, this.registry(), regKey.identifier ? regKey.identifier() : regKey)); },
				equals: function (o) { return !!(o && o.__cls === "net/minecraft/resources/ResourceKey" && javaEquals(rt, this.registry(), o.registry()) && javaEquals(rt, this.identifier(), o.identifier())); },
				hashCode: function () { return javaStringHash(this.toString()); },
				toString: function () { return "ResourceKey[" + this.registry().toString() + " / " + this.identifier().toString() + "]"; }
			},
			staticMethods: {
				create: function (regKey, loc) { return makeResourceKey(regKey, loc); },
				"create(Lnet/minecraft/resources/ResourceKey;Lnet/minecraft/resources/Identifier;)Lnet/minecraft/resources/ResourceKey;": function (r, l) { return makeResourceKey(r, l); },
				"create(Lnet/minecraft/resources/ResourceKey;Lnet/minecraft/resources/ResourceLocation;)Lnet/minecraft/resources/ResourceKey;": function (r, l) { return makeResourceKey(r, l); },
				createRegistryKey: function (loc) { return makeResourceKey("minecraft:root", loc); },
				"createRegistryKey(Lnet/minecraft/resources/Identifier;)Lnet/minecraft/resources/ResourceKey;": function (l) { return makeResourceKey("minecraft:root", l); },
				"createRegistryKey(Lnet/minecraft/resources/ResourceLocation;)Lnet/minecraft/resources/ResourceKey;": function (l) { return makeResourceKey("minecraft:root", l); },
				codec: function () { return { __cls: "com/mojang/serialization/Codec" }; },
				streamCodec: function () { return { __cls: "net/minecraft/network/codec/StreamCodec" }; }
			}
		});
		ctx.regClass("net/minecraft/tags/TagKey", {
			methods: {
				location: function () { return this._id || parseIdentifier("minecraft:empty"); },
				identifier: function () { return this._id || parseIdentifier("minecraft:empty"); },
				registry: function () { return this._registry || makeResourceKey("minecraft:root", "minecraft:block"); },
				equals: function (o) { return !!(o && o.__cls === "net/minecraft/tags/TagKey" && javaEquals(rt, this._id, o._id)); },
				hashCode: function () { return javaStringHash(this.toString()); },
				toString: function () { return "TagKey[" + javaToString(rt, this._registry) + " / " + javaToString(rt, this._id) + "]"; }
			},
			staticMethods: {
				create: function (regKey, loc) { return ctx.makeObj("net/minecraft/tags/TagKey", { _registry: regKey, _id: loc }); },
				codec: function () { return { __cls: "com/mojang/serialization/Codec" }; },
				hashedCodec: function () { return { __cls: "com/mojang/serialization/Codec" }; }
			}
		});
		var holderMethods = {
			value: function () { return this._val !== undefined ? this._val : null; },
			"value()Ljava/lang/Object;": function () { return this.value(); },
			isBound: function () { return this._val !== undefined && this._val !== null; },
			"isBound()Z": function () { return this.isBound(); },
			is: function (x) { return !!(x && (x === this || javaEquals(rt, this._key, x) || javaEquals(rt, this._id, x))); },
			unwrapKey: function () { return this._key ? ctx.nativeDefs["java/util/Optional"].staticMethods.of(this._key) : ctx.nativeDefs["java/util/Optional"].staticMethods.empty(); },
			key: function () { return this._key || makeResourceKey("minecraft:root", this._id || "minecraft:unknown"); },
			getRegisteredName: function () { return this._key ? this._key.identifier().toString() : (this._id ? javaToString(rt, this._id) : "minecraft:unknown"); },
			tags: function () { return ctx.makeObj("java/util/stream/Stream", { _arr: [] }); }
		};
		ctx.regClass("net/minecraft/core/Holder", {
			isInterface: true,
			methods: holderMethods,
			staticMethods: {
				direct: function (v) { return ctx.makeObj("net/minecraft/core/Holder$Direct", { _val: v }); }
			}
		});
		ctx.regClass("net/minecraft/core/Holder$Direct", {
			interfaces: ["net/minecraft/core/Holder"],
			methods: Object.assign({ "<init>": function (v) { this._val = v; } }, holderMethods)
		});
		ctx.regClass("net/minecraft/core/Holder$Reference", {
			interfaces: ["net/minecraft/core/Holder"],
			methods: holderMethods,
			staticMethods: {
				createStandAlone: function (_o, key) { return ctx.makeObj("net/minecraft/core/Holder$Reference", { _key: key }); },
				createIntrusive: function (_o, val) { return ctx.makeObj("net/minecraft/core/Holder$Reference", { _val: val }); }
			}
		});
		ctx.regClass("net/minecraft/core/HolderSet", {
			isInterface: true,
			interfaces: ["java/lang/Iterable"],
			methods: {
				stream: function () { return ctx.makeObj("java/util/stream/Stream", { _arr: this._arr || [] }); },
				size: function () { return (this._arr || []).length; },
				contains: function () { return false; },
				iterator: function () { return ctx.makeObj("java/util/ArrayList", { _arr: this._arr || [] }).iterator(); }
			},
			staticMethods: {
				direct: function (arr) { return ctx.makeObj("net/minecraft/core/HolderSet$Direct", { _arr: unwrapArray(arr) || [] }); },
				empty: function () { return ctx.makeObj("net/minecraft/core/HolderSet$Direct", { _arr: [] }); }
			}
		});
		ctx.regClass("net/minecraft/core/HolderSet$Direct", { interfaces: ["net/minecraft/core/HolderSet", "java/lang/Iterable"] });
		ctx.regClass("net/minecraft/core/HolderSet$Named", { interfaces: ["net/minecraft/core/HolderSet", "java/lang/Iterable"] });
		ctx.regClass("net/minecraft/core/HolderGetter", {
			isInterface: true,
			methods: {
				get: function () { return ctx.nativeDefs["java/util/Optional"].staticMethods.empty(); },
				getOrThrow: function (k) { return ctx.makeObj("net/minecraft/core/Holder$Reference", { _key: k }); }
			}
		});
		ctx.regClass("net/minecraft/core/HolderLookup", { isInterface: true, interfaces: ["net/minecraft/core/HolderGetter"] });
		ctx.regClass("net/minecraft/core/HolderLookup$RegistryLookup", {
			isInterface: true,
			interfaces: ["net/minecraft/core/HolderLookup", "net/minecraft/core/HolderGetter"],
			methods: {
				key: function () { return this._key || makeResourceKey("minecraft:root", "minecraft:block"); },
				listElements: function () { return ctx.makeObj("java/util/stream/Stream", { _arr: [] }); },
				listTags: function () { return ctx.makeObj("java/util/stream/Stream", { _arr: [] }); }
			}
		});
		ctx.regClass("net/minecraft/core/HolderLookup$Provider", {
			isInterface: true,
			methods: {
				lookup: function (rk) { return ctx.nativeDefs["java/util/Optional"].staticMethods.of(ctx.makeObj("net/minecraft/core/HolderLookup$RegistryLookup", { _key: rk })); },
				lookupOrThrow: function (rk) { return ctx.makeObj("net/minecraft/core/HolderLookup$RegistryLookup", { _key: rk }); },
				listRegistries: function () { return ctx.makeObj("java/util/stream/Stream", { _arr: [] }); }
			}
		});

		// Full MC 26.3 Registry / WritableRegistry / MappedRegistry / DefaultedRegistry / Registries / BuiltInRegistries
		function regKeyOf(self) {
			if (self && self._key) { return self._key; }
			var nm = (self && self._regName) ? String(self._regName).toLowerCase() : "unknown";
			return makeResourceKey("minecraft:root", nm.indexOf(":") >= 0 ? nm : ("minecraft:" + nm));
		}
		var mcRegMethods = {
			key: function () { return regKeyOf(this); },
			"key()Lnet/minecraft/resources/ResourceKey;": function () { return regKeyOf(this); },
			getMap: function () { return this._map || (this._map = ctx.makeObj("java/util/LinkedHashMap", { _entries: [] })); },
			get: function (k) {
				var id = k && k._id ? k._id : k;
				var m = this._map || (this._map = ctx.makeObj("java/util/LinkedHashMap", { _entries: [] }));
				var v = ctx.nativeDefs["java/util/LinkedHashMap"].methods.get.call(m, id);
				if (v == null && k && k.__cls === "net/minecraft/resources/ResourceKey") {
					return ctx.nativeDefs["java/util/Optional"].staticMethods.empty();
				}
				return v;
			},
			"get(Lnet/minecraft/resources/Identifier;)Ljava/util/Optional;": function (k) {
				var v = mcRegMethods.getValue.call(this, k);
				if (v == null) { return ctx.nativeDefs["java/util/Optional"].staticMethods.empty(); }
				return ctx.nativeDefs["java/util/Optional"].staticMethods.of(
					ctx.makeObj("net/minecraft/core/Holder$Reference", { _key: makeResourceKey(regKeyOf(this), k), _val: v })
				);
			},
			"get(Lnet/minecraft/resources/ResourceKey;)Ljava/util/Optional;": function (k) {
				var v = mcRegMethods.getValue.call(this, k);
				if (v == null) { return ctx.nativeDefs["java/util/Optional"].staticMethods.empty(); }
				return ctx.nativeDefs["java/util/Optional"].staticMethods.of(
					ctx.makeObj("net/minecraft/core/Holder$Reference", { _key: k, _val: v })
				);
			},
			"get(I)Ljava/util/Optional;": function () { return ctx.nativeDefs["java/util/Optional"].staticMethods.empty(); },
			getValue: function (k) {
				var id = k && k._id ? k._id : k;
				var m = this._map || (this._map = ctx.makeObj("java/util/LinkedHashMap", { _entries: [] }));
				return ctx.nativeDefs["java/util/LinkedHashMap"].methods.get.call(m, id);
			},
			getOptional: function (k) {
				var v = mcRegMethods.getValue.call(this, k);
				return v != null ? ctx.nativeDefs["java/util/Optional"].staticMethods.of(v) : ctx.nativeDefs["java/util/Optional"].staticMethods.empty();
			},
			getKey: function (v) {
				if (v && v._id) { return parseIdentifier(v._id); }
				if (this._map && this._map._entries) {
					for (var i = 0; i < this._map._entries.length; i++) {
						if (this._map._entries[i][1] === v) { return this._map._entries[i][0]; }
					}
				}
				return null;
			},
			getResourceKey: function (v) {
				var id = mcRegMethods.getKey.call(this, v);
				return id ? ctx.nativeDefs["java/util/Optional"].staticMethods.of(makeResourceKey(regKeyOf(this), id)) : ctx.nativeDefs["java/util/Optional"].staticMethods.empty();
			},
			containsKey: function (k) {
				var id = k && k._id ? k._id : k;
				var m = this._map;
				return !!(m && ctx.nativeDefs["java/util/LinkedHashMap"].methods.containsKey.call(m, id));
			},
			keySet: function () {
				var m = this._map || (this._map = ctx.makeObj("java/util/LinkedHashMap", { _entries: [] }));
				return ctx.nativeDefs["java/util/LinkedHashMap"].methods.keySet.call(m);
			},
			registryKeySet: function () {
				var m = this._map || (this._map = ctx.makeObj("java/util/LinkedHashMap", { _entries: [] }));
				var rk = regKeyOf(this);
				var entries = m._entries || [];
				var out = new Array(entries.length);
				for (var i = 0; i < entries.length; i++) {
					var k = Array.isArray(entries[i]) ? entries[i][0] : entries[i]._key;
					out[i] = (k && k.__cls === "net/minecraft/resources/ResourceKey") ? k : makeResourceKey(rk, k);
				}
				return ctx.makeObj("java/util/LinkedHashSet", { _arr: out, _items: out });
			},
			entrySet: function () {
				var m = this._map || (this._map = ctx.makeObj("java/util/LinkedHashMap", { _entries: [] }));
				var rk = regKeyOf(this);
				var entries = m._entries || [];
				var out = new Array(entries.length);
				for (var i = 0; i < entries.length; i++) {
					var ek = Array.isArray(entries[i]) ? entries[i][0] : entries[i]._key;
					var ev = Array.isArray(entries[i]) ? entries[i][1] : entries[i]._val;
					var rKey = (ek && ek.__cls === "net/minecraft/resources/ResourceKey") ? ek : makeResourceKey(rk, ek);
					out[i] = ctx.makeObj("java/util/AbstractMap$SimpleEntry", { _key: rKey, _val: ev });
				}
				return ctx.makeObj("java/util/LinkedHashSet", { _arr: out, _items: out });
			},
			iterator: function () {
				var m = this._map || (this._map = ctx.makeObj("java/util/LinkedHashMap", { _entries: [] }));
				return ctx.nativeDefs["java/util/LinkedHashMap"].methods.values.call(m).iterator();
			},
			stream: function () {
				var m = this._map || (this._map = ctx.makeObj("java/util/LinkedHashMap", { _entries: [] }));
				return ctx.makeObj("java/util/stream/Stream", { _arr: ctx.nativeDefs["java/util/LinkedHashMap"].methods.values.call(m)._arr || [] });
			},
			size: function () { return (this._map && this._map._entries) ? this._map._entries.length : 0; },
			wrapAsHolder: function (v) { return ctx.makeObj("net/minecraft/core/Holder$Reference", { _val: v, _key: makeResourceKey(regKeyOf(this), (v && v._id) || "minecraft:unknown") }); },
			getHolder: function (k) { return ctx.nativeDefs["java/util/Optional"].staticMethods.of(ctx.makeObj("net/minecraft/core/Holder$Reference", { _key: k && k.__cls === "net/minecraft/resources/ResourceKey" ? k : makeResourceKey(regKeyOf(this), k), _val: mcRegMethods.getValue.call(this, k) })); },
			createIntrusiveHolder: function (v) { return mcRegMethods.wrapAsHolder.call(this, v); },
			listElements: function () { return ctx.makeObj("java/util/stream/Stream", { _arr: [] }); },
			getOrCreateTag: function (tag) { return ctx.makeObj("net/minecraft/core/HolderSet$Named", { _tag: tag, _arr: [] }); },
			getOrThrow: function (k) {
				if (k && k.__cls === "net/minecraft/tags/TagKey") { return ctx.makeObj("net/minecraft/core/HolderSet$Named", { _tag: k, _arr: [] }); }
				return ctx.makeObj("net/minecraft/core/Holder$Reference", { _key: k, _val: mcRegMethods.getValue.call(this, k) });
			},
			"getOrThrow(Lnet/minecraft/tags/TagKey;)Lnet/minecraft/core/HolderSet$Named;": function (tag) {
				return ctx.makeObj("net/minecraft/core/HolderSet$Named", { _tag: tag, _arr: [] });
			},
			getTag: function () { return ctx.nativeDefs["java/util/Optional"].staticMethods.empty(); },
			byNameCodec: function () { return { __cls: "com/mojang/serialization/Codec" }; },
			holderByNameCodec: function () { return { __cls: "com/mojang/serialization/Codec" }; },
			freeze: RET_THIS,
			getAttributes: function () { return ctx.makeObj("java/util/HashSet", { _arr: [] }); },
			getEntryAddedEvent: function () { return this._addedEv || (this._addedEv = ctx.makeObj("net/fabricmc/fabric/api/event/Event", { _listeners: [], _fastListeners: [] })); },
			getEntryRemovedEvent: function () { return this._removedEv || (this._removedEv = ctx.makeObj("net/fabricmc/fabric/api/event/Event", { _listeners: [], _fastListeners: [] })); }
		};
		var mcRegStatics = {
			register: function (reg, idOrKey, val) {
				var id = idOrKey && idOrKey._id ? idOrKey._id : (isJavaString(idOrKey) ? parseIdentifier(idOrKey) : idOrKey);
				if (reg) {
					var m = reg._map || (reg._map = ctx.makeObj("java/util/LinkedHashMap", { _entries: [] }));
					ctx.nativeDefs["java/util/LinkedHashMap"].methods.put.call(m, id, val);
					if (val && typeof val === "object" && !val._key) {
						val._key = (idOrKey && idOrKey.__cls === "net/minecraft/resources/ResourceKey")
							? idOrKey : makeResourceKey(regKeyOf(reg), id);
					}
				}
				return val;
			},
			registerForHolder: function (reg, idOrKey, val) {
				mcRegStatics.register(reg, idOrKey, val);
				var rk = (idOrKey && idOrKey.__cls === "net/minecraft/resources/ResourceKey") ? idOrKey : makeResourceKey(regKeyOf(reg), idOrKey);
				return ctx.makeObj("net/minecraft/core/Holder$Reference", { _key: rk, _val: val });
			}
		};
		ctx.regClass("net/minecraft/core/Registry", {
			isInterface: true,
			interfaces: ["java/lang/Iterable", "net/minecraft/core/HolderLookup$RegistryLookup", "net/fabricmc/fabric/api/event/registry/FabricRegistry"],
			methods: mcRegMethods,
			staticMethods: mcRegStatics
		});
		ctx.regClass("net/minecraft/core/WritableRegistry", {
			isInterface: true,
			interfaces: ["net/minecraft/core/Registry", "java/lang/Iterable", "net/fabricmc/fabric/api/event/registry/FabricRegistry"],
			methods: Object.assign({
				register: function (rk, val) {
					mcRegStatics.register(this, rk, val);
					return ctx.makeObj("net/minecraft/core/Holder$Reference", { _key: rk, _val: val });
				},
				isEmpty: function () { return mcRegMethods.size.call(this) === 0; }
			}, mcRegMethods)
		});
		ctx.regClass("net/minecraft/core/MappedRegistry", {
			interfaces: ["net/minecraft/core/WritableRegistry", "net/minecraft/core/Registry", "java/lang/Iterable", "net/fabricmc/fabric/api/event/registry/FabricRegistry"],
			methods: Object.assign({ "<init>": function (rk) { this._key = rk; this._map = ctx.makeObj("java/util/LinkedHashMap", { _entries: [] }); } }, mcRegMethods)
		});
		ctx.regClass("net/minecraft/core/DefaultedRegistry", {
			isInterface: true,
			interfaces: ["net/minecraft/core/Registry", "net/minecraft/core/WritableRegistry", "java/lang/Iterable", "net/fabricmc/fabric/api/event/registry/FabricRegistry"],
			methods: Object.assign({ getDefaultKey: function () { return parseIdentifier("minecraft:air"); } }, mcRegMethods)
		});
		ctx.regClass("net/minecraft/core/DefaultedMappedRegistry", {
			superName: "net/minecraft/core/MappedRegistry",
			interfaces: ["net/minecraft/core/DefaultedRegistry", "net/minecraft/core/WritableRegistry", "net/minecraft/core/Registry", "java/lang/Iterable", "net/fabricmc/fabric/api/event/registry/FabricRegistry"]
		});

		ctx.regClass("net/minecraft/core/registries/Registries", {
			staticMethods: {
				elementsDirPath: function (rk) { return rk && rk._id ? rk._id.getPath() : "unknown"; },
				tagsDirPath: function (rk) { return "tags/" + (rk && rk._id ? rk._id.getPath() : "unknown"); }
			}
		});
		var knownRegNames = [
			"BLOCK", "ITEM", "FLUID", "ENTITY_TYPE", "BLOCK_ENTITY_TYPE", "BIOME",
			"FEATURE", "FEATURE_TYPE", "CONFIGURED_FEATURE", "PLACED_FEATURE",
			"CREATIVE_MODE_TAB", "PARTICLE_TYPE", "SOUND_EVENT", "MOB_EFFECT", "POTION",
			"MENU", "RECIPE_TYPE", "RECIPE_SERIALIZER", "DATA_COMPONENT_TYPE", "ATTRIBUTE",
			"DIMENSION", "DIMENSION_TYPE", "LEVEL_STEM", "NOISE_SETTINGS", "DAMAGE_TYPE",
			"ENCHANTMENT", "GAME_RULE", "TRUNK_PLACER_TYPE", "FOLIAGE_PLACER_TYPE",
			"TREE_DECORATOR_TYPE", "WORLD_CARVER", "CONFIGURED_CARVER", "STRUCTURE",
			"STRUCTURE_SET", "TEMPLATE_POOL", "DENSITY_FUNCTION", "NOISE",
			"LOOT_FUNCTION_TYPE", "LOOT_CONDITION_TYPE", "LOOT_POOL_ENTRY_TYPE",
			"VILLAGER_PROFESSION", "VILLAGER_TYPE", "POINT_OF_INTEREST_TYPE",
			"BIOME_SOURCE", "CHUNK_GENERATOR", "MATERIAL_CONDITION", "MATERIAL_RULE",
			"PLACEMENT_MODIFIER_TYPE", "BLOCK_STATE_PROVIDER_TYPE", "BLOCK_PREDICATE_TYPE",
			"JUKEBOX_SONG", "CONSUME_EFFECT_TYPE", "CUSTOM_STAT", "STAT_TYPE", "BLOCK_TYPE"
		];
		var regSeed = {};
		for (var rki = 0; rki < knownRegNames.length; rki++) {
			regSeed[knownRegNames[rki]] = makeResourceKey("minecraft:root", "minecraft:" + knownRegNames[rki].toLowerCase());
		}
		ctx.setDynamicStaticFields("net/minecraft/core/registries/Registries", function (prop) {
			return makeResourceKey("minecraft:root", "minecraft:" + String(prop).toLowerCase());
		}, regSeed);

		function makeBuiltInRegistryObj(rkName) {
			var rk = makeResourceKey("minecraft:root", "minecraft:" + String(rkName).toLowerCase());
			return ctx.makeObj("net/minecraft/core/DefaultedMappedRegistry", {
				_regName: rkName,
				_key: rk,
				_map: ctx.makeObj("java/util/LinkedHashMap", { _entries: [] })
			});
		}
		ctx.regClass("net/minecraft/core/registries/BuiltInRegistries", {
			staticMethods: {
				acquireBootstrapRegistrationLookup: function (reg) {
					return reg || ctx.makeObj("net/minecraft/core/DefaultedMappedRegistry", { _regName: "BOOTSTRAP", _map: ctx.makeObj("java/util/LinkedHashMap", { _entries: [] }) });
				}
			}
		});
		var builtInSeed = {};
		var rootReg = makeBuiltInRegistryObj("REGISTRY");
		var loadersMap = ctx.makeObj("java/util/LinkedHashMap", { _entries: [] });
		var lhmPut = ctx.nativeDefs["java/util/LinkedHashMap"].methods.put;
		for (var bri = 0; bri < knownRegNames.length; bri++) {
			var rkN = knownRegNames[bri];
			var regInst = makeBuiltInRegistryObj(rkN);
			builtInSeed[rkN] = regInst;
			var regIdObj = parseIdentifier("minecraft:" + rkN.toLowerCase());
			lhmPut.call(rootReg._map, regIdObj, regInst);
			lhmPut.call(loadersMap, regIdObj, {});
		}
		builtInSeed.REGISTRY = rootReg;
		builtInSeed.LOADERS = loadersMap;
		ctx.setDynamicStaticFields("net/minecraft/core/registries/BuiltInRegistries", function (prop) {
			var regInst = makeBuiltInRegistryObj(prop);
			var regIdObj = parseIdentifier("minecraft:" + String(prop).toLowerCase());
			lhmPut.call(rootReg._map, regIdObj, regInst);
			lhmPut.call(loadersMap, regIdObj, {});
			return regInst;
		}, builtInSeed, true);

		function makeBlockPos(x, y, z) {
			var proto = ctx._bpProto || (ctx._bpProto = ctx.getProto("net/minecraft/core/BlockPos"));
			var o = Object.create(proto);
			o.__cls = "net/minecraft/core/BlockPos";
			o.__class = "net/minecraft/core/BlockPos";
			o.$class = "net/minecraft/core/BlockPos";
			o.x = x | 0;
			o.y = y | 0;
			o.z = z | 0;
			return o;
		}
		var bpMethods = {
			"<init>": function (x, y, z) { this.x = Math.floor(toNum(x)) | 0; this.y = Math.floor(toNum(y)) | 0; this.z = Math.floor(toNum(z)) | 0; },
			"<init>(III)V": function (x, y, z) { this.x = toInt(x); this.y = toInt(y); this.z = toInt(z); },
			"<init>(DDD)V": function (x, y, z) { this.x = Math.floor(toNum(x)) | 0; this.y = Math.floor(toNum(y)) | 0; this.z = Math.floor(toNum(z)) | 0; },
			getX: function () { return this.x | 0; }, "getX()I": function () { return this.x | 0; },
			getY: function () { return this.y | 0; }, "getY()I": function () { return this.y | 0; },
			getZ: function () { return this.z | 0; }, "getZ()I": function () { return this.z | 0; },
			above: function (n) { return makeBlockPos(this.x, this.y + (arguments.length ? toInt(n) : 1), this.z); },
			"above()Lnet/minecraft/core/BlockPos;": function () { return makeBlockPos(this.x, this.y + 1, this.z); },
			"above(I)Lnet/minecraft/core/BlockPos;": function (n) { return makeBlockPos(this.x, this.y + toInt(n), this.z); },
			below: function (n) { return makeBlockPos(this.x, this.y - (arguments.length ? toInt(n) : 1), this.z); },
			"below()Lnet/minecraft/core/BlockPos;": function () { return makeBlockPos(this.x, this.y - 1, this.z); },
			"below(I)Lnet/minecraft/core/BlockPos;": function (n) { return makeBlockPos(this.x, this.y - toInt(n), this.z); },
			north: function (n) { return makeBlockPos(this.x, this.y, this.z - (arguments.length ? toInt(n) : 1)); },
			"north()Lnet/minecraft/core/BlockPos;": function () { return makeBlockPos(this.x, this.y, this.z - 1); },
			"north(I)Lnet/minecraft/core/BlockPos;": function (n) { return makeBlockPos(this.x, this.y, this.z - toInt(n)); },
			south: function (n) { return makeBlockPos(this.x, this.y, this.z + (arguments.length ? toInt(n) : 1)); },
			"south()Lnet/minecraft/core/BlockPos;": function () { return makeBlockPos(this.x, this.y, this.z + 1); },
			"south(I)Lnet/minecraft/core/BlockPos;": function (n) { return makeBlockPos(this.x, this.y, this.z + toInt(n)); },
			east: function (n) { return makeBlockPos(this.x + (arguments.length ? toInt(n) : 1), this.y, this.z); },
			"east()Lnet/minecraft/core/BlockPos;": function () { return makeBlockPos(this.x + 1, this.y, this.z); },
			"east(I)Lnet/minecraft/core/BlockPos;": function (n) { return makeBlockPos(this.x + toInt(n), this.y, this.z); },
			west: function (n) { return makeBlockPos(this.x - (arguments.length ? toInt(n) : 1), this.y, this.z); },
			"west()Lnet/minecraft/core/BlockPos;": function () { return makeBlockPos(this.x - 1, this.y, this.z); },
			"west(I)Lnet/minecraft/core/BlockPos;": function (n) { return makeBlockPos(this.x - toInt(n), this.y, this.z); },
			offset: function (a, b, c) {
				if (arguments.length >= 3) { return makeBlockPos(this.x + toInt(a), this.y + toInt(b), this.z + toInt(c)); }
				return makeBlockPos(this.x + (a ? a.x | 0 : 0), this.y + (a ? a.y | 0 : 0), this.z + (a ? a.z | 0 : 0));
			},
			"offset(III)Lnet/minecraft/core/BlockPos;": function (dx, dy, dz) { return makeBlockPos(this.x + toInt(dx), this.y + toInt(dy), this.z + toInt(dz)); },
			"offset(Lnet/minecraft/core/Vec3i;)Lnet/minecraft/core/BlockPos;": function (v) { return makeBlockPos(this.x + (v.x | 0), this.y + (v.y | 0), this.z + (v.z | 0)); },
			subtract: function (v) { return makeBlockPos(this.x - (v.x | 0), this.y - (v.y | 0), this.z - (v.z | 0)); },
			distSqr: function (v) {
				var dx = (this.x | 0) - (v.x | 0), dy = (this.y | 0) - (v.y | 0), dz = (this.z | 0) - (v.z | 0);
				return dx * dx + dy * dy + dz * dz;
			},
			"distSqr(Lnet/minecraft/core/Vec3i;)D": function (v) { return bpMethods.distSqr.call(this, v); },
			distToCenterSqr: function (x, y, z) {
				var dx = (this.x + 0.5) - toNum(x), dy = (this.y + 0.5) - toNum(y), dz = (this.z + 0.5) - toNum(z);
				return dx * dx + dy * dy + dz * dz;
			},
			distManhattan: function (v) { return Math.abs((this.x | 0) - (v.x | 0)) + Math.abs((this.y | 0) - (v.y | 0)) + Math.abs((this.z | 0) - (v.z | 0)); },
			immutable: RET_THIS,
			toShortString: function () { return (this.x | 0) + ", " + (this.y | 0) + ", " + (this.z | 0); },
			toString: function () { return "BlockPos{x=" + (this.x | 0) + ", y=" + (this.y | 0) + ", z=" + (this.z | 0) + "}"; },
			equals: function (o) { return !!(o && (o.x | 0) === (this.x | 0) && (o.y | 0) === (this.y | 0) && (o.z | 0) === (this.z | 0)); },
			hashCode: function () { return (((this.y + this.z * 31) * 31) + this.x) | 0; }
		};
		var bpFields = {};
		ctx.regClass("net/minecraft/core/Vec3i", { methods: bpMethods });
		ctx.regClass("net/minecraft/core/BlockPos", {
			superName: "net/minecraft/core/Vec3i",
			statics: bpFields,
			methods: bpMethods,
			staticMethods: {
				containing: function (a, b, c) {
					if (arguments.length >= 3) { return makeBlockPos(Math.floor(toNum(a)), Math.floor(toNum(b)), Math.floor(toNum(c))); }
					return makeBlockPos(Math.floor(toNum(a.x)), Math.floor(toNum(a.y)), Math.floor(toNum(a.z)));
				},
				"containing(DDD)Lnet/minecraft/core/BlockPos;": function (x, y, z) { return makeBlockPos(Math.floor(toNum(x)), Math.floor(toNum(y)), Math.floor(toNum(z))); }
			}
		});
		ctx.setStaticField("net/minecraft/core/BlockPos", "ZERO", makeBlockPos(0, 0, 0));

		function makeVec3(x, y, z) {
			var proto = ctx._vec3Proto || (ctx._vec3Proto = ctx.getProto("net/minecraft/world/phys/Vec3"));
			var o = Object.create(proto);
			o.__cls = "net/minecraft/world/phys/Vec3";
			o.__class = "net/minecraft/world/phys/Vec3";
			o.$class = "net/minecraft/world/phys/Vec3";
			o.x = typeof x === "number" ? x : toNum(x);
			o.y = typeof y === "number" ? y : toNum(y);
			o.z = typeof z === "number" ? z : toNum(z);
			return o;
		}
		var vec3Methods = {
			"<init>": function (x, y, z) { this.x = toNum(x); this.y = toNum(y); this.z = toNum(z); },
			"<init>(DDD)V": function (x, y, z) { this.x = toNum(x); this.y = toNum(y); this.z = toNum(z); },
			x: function () { return this.x; }, "x()D": function () { return this.x; },
			y: function () { return this.y; }, "y()D": function () { return this.y; },
			z: function () { return this.z; }, "z()D": function () { return this.z; },
			length: function () { return Math.sqrt(this.x * this.x + this.y * this.y + this.z * this.z); },
			"length()D": function () { return this.length(); },
			lengthSqr: function () { return this.x * this.x + this.y * this.y + this.z * this.z; },
			horizontalDistance: function () { return Math.sqrt(this.x * this.x + this.z * this.z); },
			distanceTo: function (v) { var dx = v.x - this.x, dy = v.y - this.y, dz = v.z - this.z; return Math.sqrt(dx * dx + dy * dy + dz * dz); },
			"distanceTo(Lnet/minecraft/world/phys/Vec3;)D": function (v) { return this.distanceTo(v); },
			distanceToSqr: function (a, b, c) {
				var dx = (arguments.length >= 3 ? toNum(a) : a.x) - this.x;
				var dy = (arguments.length >= 3 ? toNum(b) : a.y) - this.y;
				var dz = (arguments.length >= 3 ? toNum(c) : a.z) - this.z;
				return dx * dx + dy * dy + dz * dz;
			},
			normalize: function () { var l = this.length(); return l < 1e-4 ? vec3Fields.ZERO : makeVec3(this.x / l, this.y / l, this.z / l); },
			"normalize()Lnet/minecraft/world/phys/Vec3;": function () { return this.normalize(); },
			add: function (a, b, c) {
				if (arguments.length >= 3) { return makeVec3(this.x + toNum(a), this.y + toNum(b), this.z + toNum(c)); }
				return makeVec3(this.x + a.x, this.y + a.y, this.z + a.z);
			},
			"add(DDD)Lnet/minecraft/world/phys/Vec3;": function (x, y, z) { return makeVec3(this.x + toNum(x), this.y + toNum(y), this.z + toNum(z)); },
			"add(Lnet/minecraft/world/phys/Vec3;)Lnet/minecraft/world/phys/Vec3;": function (v) { return makeVec3(this.x + v.x, this.y + v.y, this.z + v.z); },
			subtract: function (a, b, c) {
				if (arguments.length >= 3) { return makeVec3(this.x - toNum(a), this.y - toNum(b), this.z - toNum(c)); }
				return makeVec3(this.x - a.x, this.y - a.y, this.z - a.z);
			},
			"subtract(DDD)Lnet/minecraft/world/phys/Vec3;": function (x, y, z) { return makeVec3(this.x - toNum(x), this.y - toNum(y), this.z - toNum(z)); },
			"subtract(Lnet/minecraft/world/phys/Vec3;)Lnet/minecraft/world/phys/Vec3;": function (v) { return makeVec3(this.x - v.x, this.y - v.y, this.z - v.z); },
			scale: function (f) { var s = toNum(f); return makeVec3(this.x * s, this.y * s, this.z * s); },
			"scale(D)Lnet/minecraft/world/phys/Vec3;": function (f) { return this.scale(f); },
			multiply: function (a, b, c) {
				if (arguments.length >= 3) { return makeVec3(this.x * toNum(a), this.y * toNum(b), this.z * toNum(c)); }
				return makeVec3(this.x * a.x, this.y * a.y, this.z * a.z);
			},
			dot: function (v) { return this.x * v.x + this.y * v.y + this.z * v.z; },
			"dot(Lnet/minecraft/world/phys/Vec3;)D": function (v) { return this.dot(v); },
			cross: function (v) { return makeVec3(this.y * v.z - this.z * v.y, this.z * v.x - this.x * v.z, this.x * v.y - this.y * v.x); },
			"cross(Lnet/minecraft/world/phys/Vec3;)Lnet/minecraft/world/phys/Vec3;": function (v) { return this.cross(v); },
			lerp: function (v, t) { var d = toNum(t); return makeVec3(this.x + (v.x - this.x) * d, this.y + (v.y - this.y) * d, this.z + (v.z - this.z) * d); },
			reverse: function () { return makeVec3(-this.x, -this.y, -this.z); },
			toString: function () { return "(" + this.x + ", " + this.y + ", " + this.z + ")"; },
			equals: function (o) { return !!(o && o.x === this.x && o.y === this.y && o.z === this.z); },
			hashCode: function () { return ((this.x * 31 + this.y) * 31 + this.z) | 0; }
		};
		var vec3Fields = {};
		ctx.regClass("net/minecraft/world/phys/Vec3", { statics: vec3Fields, methods: vec3Methods });
		ctx.setStaticField("net/minecraft/world/phys/Vec3", "ZERO", makeVec3(0, 0, 0));
		ctx._vec3Scratch = makeVec3(0, 0, 0);

		var mthStatics = {
			clamp: function (v, lo, hi) { return Math.max(toNum(lo), Math.min(toNum(hi), toNum(v))); },
			"clamp(III)I": function (v, lo, hi) { return Math.max(toInt(lo), Math.min(toInt(hi), toInt(v))) | 0; },
			"clamp(JJJ)J": function (v, lo, hi) { return makeLong(ctx, Math.max(toNum(lo), Math.min(toNum(hi), toNum(v)))); },
			"clamp(FFF)F": function (v, lo, hi) { return Math.fround(Math.max(toNum(lo), Math.min(toNum(hi), toNum(v)))); },
			"clamp(DDD)D": function (v, lo, hi) { return Math.max(toNum(lo), Math.min(toNum(hi), toNum(v))); },
			lerp: function (t, a, b) { return toNum(a) + toNum(t) * (toNum(b) - toNum(a)); },
			"lerp(FFF)F": function (t, a, b) { return Math.fround(toNum(a) + toNum(t) * (toNum(b) - toNum(a))); },
			"lerp(DDD)D": function (t, a, b) { return toNum(a) + toNum(t) * (toNum(b) - toNum(a)); },
			clampedLerp: function (a, b, t) { var cl = Math.max(0, Math.min(1, toNum(t))); return toNum(a) + cl * (toNum(b) - toNum(a)); },
			inverseLerp: function (v, a, b) { return (toNum(v) - toNum(a)) / (toNum(b) - toNum(a)); },
			floor: function (v) { return Math.floor(toNum(v)) | 0; },
			"floor(F)I": function (v) { return Math.floor(toNum(v)) | 0; },
			"floor(D)I": function (v) { return Math.floor(toNum(v)) | 0; },
			lfloor: function (v) { return makeLong(ctx, Math.floor(toNum(v))); },
			ceil: function (v) { return Math.ceil(toNum(v)) | 0; },
			"ceil(F)I": function (v) { return Math.ceil(toNum(v)) | 0; },
			"ceil(D)I": function (v) { return Math.ceil(toNum(v)) | 0; },
			wrapDegrees: function (deg) {
				var d = toNum(deg) % 360.0;
				if (d >= 180.0) { d -= 360.0; }
				if (d < -180.0) { d += 360.0; }
				return d;
			},
			"wrapDegrees(F)F": function (d) { return Math.fround(mthStatics.wrapDegrees(d)); },
			"wrapDegrees(D)D": function (d) { return mthStatics.wrapDegrees(d); },
			"wrapDegrees(I)I": function (d) { return Math.trunc(mthStatics.wrapDegrees(d)) | 0; },
			degreesDifference: function (a, b) { return mthStatics.wrapDegrees(toNum(b) - toNum(a)); },
			sin: function (x) { return Math.fround(Math.sin(toNum(x))); },
			"sin(F)F": function (x) { return Math.fround(Math.sin(toNum(x))); },
			cos: function (x) { return Math.fround(Math.cos(toNum(x))); },
			"cos(F)F": function (x) { return Math.fround(Math.cos(toNum(x))); },
			sqrt: function (x) { return Math.fround(Math.sqrt(toNum(x))); },
			"sqrt(F)F": function (x) { return Math.fround(Math.sqrt(toNum(x))); },
			abs: function (x) { return Math.abs(toNum(x)); },
			"abs(F)F": function (x) { return Math.fround(Math.abs(toNum(x))); },
			"abs(I)I": function (x) { return Math.abs(toInt(x)) | 0; },
			atan2: function (y, x) { return Math.atan2(toNum(y), toNum(x)); },
			positiveModulo: function (a, b) { var x = toNum(a), y = toNum(b); return ((x % y) + y) % y; },
			sign: function (x) { var n = toNum(x); return n > 0 ? 1 : (n < 0 ? -1 : 0); },
			equal: function (a, b) { return Math.abs(toNum(b) - toNum(a)) < 1e-5; }
		};
		ctx.regClass("net/minecraft/util/Mth", {
			statics: { PI: Math.PI, HALF_PI: Math.PI / 2, TWO_PI: Math.PI * 2, DEG_TO_RAD: Math.PI / 180, RAD_TO_DEG: 180 / Math.PI, EPSILON: 1e-5 },
			staticMethods: mthStatics
		});

		var icTypeStatics = {};
		ctx.regClass("com/mojang/blaze3d/platform/InputConstants$Type", {
			superName: "java/lang/Enum",
			statics: icTypeStatics,
			methods: {
				getOrCreate: function (code) {
					return ctx.makeObj("com/mojang/blaze3d/platform/InputConstants$Key", {
						_type: this._enumName || "KEYSYM", _code: toInt(code)
					});
				},
				"getOrCreate(I)Lcom/mojang/blaze3d/platform/InputConstants$Key;": function (c) { return this.getOrCreate(c); }
			}
		});
		icTypeStatics.KEYSYM = ctx.makeObj("com/mojang/blaze3d/platform/InputConstants$Type", { _enumName: "KEYSYM", _ordinal: 0 });
		icTypeStatics.SCANCODE = ctx.makeObj("com/mojang/blaze3d/platform/InputConstants$Type", { _enumName: "SCANCODE", _ordinal: 1 });
		icTypeStatics.MOUSE = ctx.makeObj("com/mojang/blaze3d/platform/InputConstants$Type", { _enumName: "MOUSE", _ordinal: 2 });
		ctx.setStaticField("com/mojang/blaze3d/platform/InputConstants$Type", "KEYSYM", icTypeStatics.KEYSYM);
		ctx.setStaticField("com/mojang/blaze3d/platform/InputConstants$Type", "SCANCODE", icTypeStatics.SCANCODE);
		ctx.setStaticField("com/mojang/blaze3d/platform/InputConstants$Type", "MOUSE", icTypeStatics.MOUSE);

		ctx.regClass("com/mojang/blaze3d/platform/InputConstants$Key", {
			methods: {
				getValue: function () { return this._code | 0; }, "getValue()I": function () { return this._code | 0; },
				getType: function () { return icTypeStatics[this._type] || icTypeStatics.KEYSYM; },
				getName: function () { return glfwKeyName(this._code | 0); }, "getName()Ljava/lang/String;": function () { return glfwKeyName(this._code | 0); },
				getDisplayName: function () {
					var defComp = makeComponentLiteral(ctx, glfwKeyName(this._code | 0));
					if (hasRegisteredHooks(ctx, "keyDisplayName")) {
						var ev = { keyObj: this, key: this._code | 0, value: defComp, returnValue: undefined, cancelled: false };
						fireHooks(ctx, "keyDisplayName", ev);
						if (ev.returnValue !== undefined && ev.returnValue !== null) { return ev.returnValue; }
					}
					return defComp;
				},
				"getDisplayName()Lnet/minecraft/network/chat/Component;": function () { return this.getDisplayName(); },
				toString: function () { return glfwKeyName(this._code | 0); },
				equals: function (o) { return !!(o && o._type === this._type && (o._code | 0) === (this._code | 0)); }
			}
		});

		var icStatics = Object.assign({}, GLFW_KEYS, {
			UNKNOWN: ctx.makeObj("com/mojang/blaze3d/platform/InputConstants$Key", { _type: "KEYSYM", _code: -1 })
		});
		// Also alias KEY_A..KEY_Z without GLFW_ prefix as InputConstants uses KEY_* constants!
		var gkNames = Object.keys(GLFW_KEYS);
		for (var gi = 0; gi < gkNames.length; gi++) {
			var kn = gkNames[gi];
			if (kn.indexOf("GLFW_") === 0) { icStatics[kn.slice(5)] = GLFW_KEYS[kn]; }
		}
		function checkInputKeyDown(k) {
			InputState.attachDomListeners();
			var down = k >= 0 && k < 512 && InputState.keyDownBits[k] !== 0;
			if (hasRegisteredHooks(ctx, "isKeyDown")) {
				var ev = { key: k, value: down, returnValue: undefined, cancelled: false };
				fireHooks(ctx, "isKeyDown", ev);
				if (ev.cancelled || ev.returnValue !== undefined) { return !!ev.returnValue; }
			}
			return down;
		}
		ctx.regClass("com/mojang/blaze3d/platform/InputConstants", {
			statics: icStatics,
			staticMethods: {
				isKeyDown: function (a, b) {
					var k = arguments.length >= 2 ? toInt(b) : toInt(a);
					return checkInputKeyDown(k);
				},
				"isKeyDown(I)Z": function (key) { return checkInputKeyDown(toInt(key)); },
				"isKeyDown(JI)Z": function (_w, key) { return checkInputKeyDown(toInt(key)); },
				"isKeyDown(Lcom/mojang/blaze3d/platform/Window;I)Z": function (_w, key) { return checkInputKeyDown(toInt(key)); },
				getKey: function (a, b) {
					if (isJavaString(a)) { return ctx.makeObj("com/mojang/blaze3d/platform/InputConstants$Key", { _type: "KEYSYM", _code: -1, _name: toJsStr(a) }); }
					return ctx.makeObj("com/mojang/blaze3d/platform/InputConstants$Key", { _type: "KEYSYM", _code: toInt(a) });
				},
				"getKey(II)Lcom/mojang/blaze3d/platform/InputConstants$Key;": function (k) { return ctx.makeObj("com/mojang/blaze3d/platform/InputConstants$Key", { _type: "KEYSYM", _code: toInt(k) }); }
			}
		});
		ctx.regClass("org/lwjgl/glfw/GLFW", {
			statics: GLFW_KEYS,
			staticMethods: {
				glfwGetKey: function (_win, key) {
					InputState.attachDomListeners();
					var k = toInt(key);
					return (k >= 0 && k < 512 && InputState.keyDownBits[k] !== 0) ? 1 : 0;
				},
				"glfwGetKey(JI)I": function (_w, key) {
					var k = toInt(key);
					return (k >= 0 && k < 512 && InputState.keyDownBits[k] !== 0) ? 1 : 0;
				},
				glfwGetMouseButton: function (_win, btn) {
					InputState.attachDomListeners();
					var b = toInt(btn);
					return (b >= 0 && b < 16 && InputState.mouseDownBits[b] !== 0) ? 1 : 0;
				},
				"glfwGetMouseButton(JI)I": function (_w, btn) {
					var b = toInt(btn);
					return (b >= 0 && b < 16 && InputState.mouseDownBits[b] !== 0) ? 1 : 0;
				},
				glfwGetTime: function () { return (typeof performance !== "undefined" ? performance.now() : Date.now()) / 1000.0; },
				"glfwGetTime()D": function () { return (typeof performance !== "undefined" ? performance.now() : Date.now()) / 1000.0; }
			}
		});
		ctx.regClass("org/lwjgl/Version", {
			statics: {
				VERSION_MAJOR: 3,
				VERSION_MINOR: 4,
				VERSION_REVISION: 3
			},
			staticMethods: {
				getVersion: function () { return "3.4.3 build 1"; },
				"getVersion()Ljava/lang/String;": function () { return "3.4.3 build 1"; }
			}
		});

		var kmMethods = {
			"<init>": function (name, a, b, c) {
				this._name = toJsStr(name);
				if (arguments.length >= 4) {
					this._keyType = (a && a._enumName) ? a._enumName : "KEYSYM";
					this._keyCode = toInt(b);
					this._category = toJsStr(c);
				} else {
					this._keyType = "KEYSYM";
					this._keyCode = toInt(a);
					this._category = toJsStr(b || "key.categories.misc");
				}
				this._down = false;
				this._clickCount = 0;
				this._modId = (rt && rt.currentModId) ? String(rt.currentModId) : "";
				if (InputState.registeredMappings.indexOf(this) < 0) {
					InputState.registeredMappings.push(this);
				}
				InputState.attachDomListeners();
			},
			"<init>(Ljava/lang/String;ILjava/lang/String;)V": function (n, k, c) { kmMethods["<init>"].call(this, n, k, c); },
			"<init>(Ljava/lang/String;Lcom/mojang/blaze3d/platform/InputConstants$Type;ILjava/lang/String;)V": function (n, t, k, c) { kmMethods["<init>"].call(this, n, t, k, c); },
			"<init>(Ljava/lang/String;ILnet/minecraft/client/KeyMapping$Category;)V": function (n, k, c) { kmMethods["<init>"].call(this, n, k, c); },
			"<init>(Ljava/lang/String;Lcom/mojang/blaze3d/platform/InputConstants$Type;ILnet/minecraft/client/KeyMapping$Category;)V": function (n, t, k, c) { kmMethods["<init>"].call(this, n, t, k, c); },
			isDown: function () {
				if (this._down) { return true; }
				var code = this._keyCode | 0;
				if (this._keyType === "MOUSE") {
					return code >= 0 && code < 16 && InputState.mouseDownBits[code] !== 0;
				}
				return code >= 0 && code < 512 && InputState.keyDownBits[code] !== 0;
			},
			"isDown()Z": function () { return kmMethods.isDown.call(this); },
			setDown: function (v) { this._down = toBool(v); },
			"setDown(Z)V": function (v) { this._down = toBool(v); },
			consumeClick: function () {
				var c = this._clickCount | 0;
				if (c > 0) { this._clickCount = (c - 1) | 0; return true; }
				return false;
			},
			"consumeClick()Z": function () { return kmMethods.consumeClick.call(this); },
			getName: function () { return this._name || ""; }, "getName()Ljava/lang/String;": function () { return this._name || ""; },
			getCategory: function () { return this._category || "key.categories.misc"; },
			"getCategory()Ljava/lang/String;": function () { return this._category || "key.categories.misc"; },
			getDefaultKey: function () { return ctx.makeObj("com/mojang/blaze3d/platform/InputConstants$Key", { _type: this._keyType || "KEYSYM", _code: this._keyCode | 0 }); },
			"getDefaultKey()Lcom/mojang/blaze3d/platform/InputConstants$Key;": function () { return kmMethods.getDefaultKey.call(this); },
			getTranslatedKeyMessage: function () { return makeComponentLiteral(ctx, glfwKeyName(this._keyCode | 0)); },
			matches: function (key, scan) { return (this._keyType === "KEYSYM" || !this._keyType) && (this._keyCode | 0) === toInt(key); },
			"matches(II)Z": function (k, s) { return kmMethods.matches.call(this, k, s); },
			matchesMouse: function (btn) { return this._keyType === "MOUSE" && (this._keyCode | 0) === toInt(btn); },
			isUnbound: function () { return (this._keyCode | 0) < 0; },
			same: function (other) { return !!(other && other._keyCode === this._keyCode && other._keyType === this._keyType); }
		};
		var kmCatStatics = {};
		var kmCatSortOrder = ctx.makeObj("java/util/ArrayList", { _items: [] });
		kmCatStatics.SORT_ORDER = kmCatSortOrder;
		ctx.regClass("net/minecraft/client/KeyMapping$Category", {
			superName: "java/lang/Record",
			statics: kmCatStatics,
			methods: {
				"<init>": function (id) { this._id = id; },
				id: function () { return this._id || null; },
				"id()Lnet/minecraft/resources/Identifier;": function () { return this._id || null; },
				label: function () {
					var id = this._id;
					var key = id ? ("key.category." + (id._ns || "minecraft") + "." + (id._path || "misc")) : "key.categories.misc";
					return compStatics.translatable(key);
				},
				"label()Lnet/minecraft/network/chat/Component;": function () {
					var id = this._id;
					var key = id ? ("key.category." + (id._ns || "minecraft") + "." + (id._path || "misc")) : "key.categories.misc";
					return compStatics.translatable(key);
				},
				toString: function () { return javaToString(rt, this._id); }
			},
			staticMethods: {
				register: function (id) {
					var obj = ctx.makeObj("net/minecraft/client/KeyMapping$Category", { _id: id });
					kmCatSortOrder._items.push(obj);
					return obj;
				},
				"register(Lnet/minecraft/resources/Identifier;)Lnet/minecraft/client/KeyMapping$Category;": function (id) {
					var obj = ctx.makeObj("net/minecraft/client/KeyMapping$Category", { _id: id });
					kmCatSortOrder._items.push(obj);
					return obj;
				}
			}
		});
		ctx.setStaticField("net/minecraft/client/KeyMapping$Category", "SORT_ORDER", kmCatSortOrder);
		var kmCatNames = ["MOVEMENT", "MISC", "MULTIPLAYER", "GAMEPLAY", "INVENTORY", "CREATIVE", "SPECTATOR", "DEBUG"];
		for (var kci = 0; kci < kmCatNames.length; kci++) {
			var kco = ctx.makeObj("net/minecraft/client/KeyMapping$Category", { _id: makeIdentifier("minecraft", kmCatNames[kci].toLowerCase()) });
			kmCatStatics[kmCatNames[kci]] = kco;
			kmCatSortOrder._items.push(kco);
			ctx.setStaticField("net/minecraft/client/KeyMapping$Category", kmCatNames[kci], kco);
		}
		ctx.regClass("net/minecraft/client/KeyMapping", { methods: kmMethods });

		ctx.regClass("com/mojang/blaze3d/platform/Window", {
			methods: {
				getGuiScaledWidth: function () { return computeWindowMetrics(ctx).guiWidth; },
				"getGuiScaledWidth()I": function () { return computeWindowMetrics(ctx).guiWidth; },
				getGuiScaledHeight: function () { return computeWindowMetrics(ctx).guiHeight; },
				"getGuiScaledHeight()I": function () { return computeWindowMetrics(ctx).guiHeight; },
				getWidth: function () { return computeWindowMetrics(ctx).fbW; },
				"getWidth()I": function () { return computeWindowMetrics(ctx).fbW; },
				getHeight: function () { return computeWindowMetrics(ctx).fbH; },
				"getHeight()I": function () { return computeWindowMetrics(ctx).fbH; },
				getScreenWidth: function () { return computeWindowMetrics(ctx).cssW; },
				getScreenHeight: function () { return computeWindowMetrics(ctx).cssH; },
				getGuiScale: function () { return computeWindowMetrics(ctx).guiScale; },
				"getGuiScale()I": function () { return computeWindowMetrics(ctx).guiScale; },
				"getGuiScale()D": function () { return computeWindowMetrics(ctx).guiScale; },
				getWindow: function () { return makeLong(ctx, 1); },
				"getWindow()J": function () { return makeLong(ctx, 1); }
			}
		});
		ctx.regClass("net/minecraft/client/DeltaTracker", {
			isInterface: true,
			methods: {
				getGameTimeDeltaPartialTick: function () { return Math.fround(this._partial || 0); },
				"getGameTimeDeltaPartialTick(Z)F": function () { return Math.fround(this._partial || 0); },
				getGameTimeDeltaTicks: function () { return Math.fround(this._ticks || 1); },
				"getGameTimeDeltaTicks()F": function () { return Math.fround(this._ticks || 1); },
				getRealtimeDeltaTicks: function () { return Math.fround(this._ticks || 1); },
				valueOf: function () { return Math.fround(this._partial || 0); }
			}
		});
		ctx.regClass("net/minecraft/client/DeltaTracker$Timer", { superName: "net/minecraft/client/DeltaTracker" });

		ctx.regClass("net/minecraft/world/food/FoodData", {
			methods: {
				getFoodLevel: function () { var p = ctx.getGameState(false).player; return p ? (p.food | 0) : 20; },
				"getFoodLevel()I": function () { return this.getFoodLevel(); },
				getSaturationLevel: function () { var p = ctx.getGameState(false).player; return Math.fround(p && typeof p.saturation === "number" ? p.saturation : 5.0); },
				"getSaturationLevel()F": function () { return this.getSaturationLevel(); },
				getExhaustionLevel: function () { return 0; },
				"getExhaustionLevel()F": function () { return 0; },
				needsFood: function () { return this.getFoodLevel() < 20; }
			}
		});
		ctx.regClass("net/minecraft/world/item/Item", {
			interfaces: ["net/minecraft/world/level/ItemLike"],
			methods: {
				"<init>": function (p) { this._props = p; },
				asItem: RET_THIS,
				builtInRegistryHolder: function () {
					return ctx.makeObj("net/minecraft/core/Holder$Reference", {
						_key: this._key || makeResourceKey("minecraft:item", this._id || "minecraft:air"),
						_val: this
					});
				},
				toString: function () { return this._id || "minecraft:air"; },
				"toString()Ljava/lang/String;": function () { return this._id || "minecraft:air"; }
			}
		});
		var airItem = ctx.makeObj("net/minecraft/world/item/Item", { _id: "minecraft:air" });
		var itemStackStatics = {};
		ctx.regClass("net/minecraft/world/item/ItemStack", {
			statics: itemStackStatics,
			methods: {
				isEmpty: function () { return !this._count || this._count <= 0 || this._id === "minecraft:air"; },
				"isEmpty()Z": function () { return this.isEmpty(); },
				getCount: function () { return this._count | 0; }, "getCount()I": function () { return this._count | 0; },
				getMaxStackSize: function () { return 64; },
				getDamageValue: function () { return this._damage | 0; }, "getDamageValue()I": function () { return this._damage | 0; },
				getMaxDamage: function () { return this._maxDamage | 0; }, "getMaxDamage()I": function () { return this._maxDamage | 0; },
				isDamageableItem: function () { return (this._maxDamage | 0) > 0; },
				isDamaged: function () { return (this._damage | 0) > 0; },
				getHoverName: function () { return makeComponentLiteral(ctx, this._name || "Air"); },
				"getHoverName()Lnet/minecraft/network/chat/Component;": function () { return this.getHoverName(); },
				getDisplayName: function () { return this.getHoverName(); },
				getItem: function () { return this._item || airItem; },
				"getItem()Lnet/minecraft/world/item/Item;": function () { return this.getItem(); },
				copy: function () { return ctx.makeObj("net/minecraft/world/item/ItemStack", { _id: this._id, _name: this._name, _count: this._count, _damage: this._damage, _maxDamage: this._maxDamage, _item: this._item }); },
				toString: function () { return (this._count | 0) + " " + (this._id || "minecraft:air"); },
				"toString()Ljava/lang/String;": function () { return this.toString(); }
			}
		});
		ctx.emptyItemStack = ctx.makeObj("net/minecraft/world/item/ItemStack", { _id: "minecraft:air", _name: "Air", _count: 0, _damage: 0, _maxDamage: 0, _item: airItem });
		itemStackStatics.EMPTY = ctx.emptyItemStack;
		ctx.setStaticField("net/minecraft/world/item/ItemStack", "EMPTY", ctx.emptyItemStack);

		function playerState() { var st = ctx.getGameState(false); return (st && st.player) || null; }
		var entityMethods = {
			getX: function () { var p = playerState(); return p ? toNum(p.x) : 0; }, "getX()D": function () { return entityMethods.getX.call(this); },
			getY: function () { var p = playerState(); return p ? toNum(p.y) : 0; }, "getY()D": function () { return entityMethods.getY.call(this); },
			getZ: function () { var p = playerState(); return p ? toNum(p.z) : 0; }, "getZ()D": function () { return entityMethods.getZ.call(this); },
			getBlockX: function () { return Math.floor(entityMethods.getX.call(this)) | 0; },
			getBlockY: function () { return Math.floor(entityMethods.getY.call(this)) | 0; },
			getBlockZ: function () { return Math.floor(entityMethods.getZ.call(this)) | 0; },
			blockPosition: function () { var p = playerState(); return makeBlockPos(p ? Math.floor(toNum(p.x)) : 0, p ? Math.floor(toNum(p.y)) : 0, p ? Math.floor(toNum(p.z)) : 0); },
			"blockPosition()Lnet/minecraft/core/BlockPos;": function () { return entityMethods.blockPosition.call(this); },
			position: function () { var p = playerState(); return makeVec3(p ? toNum(p.x) : 0, p ? toNum(p.y) : 0, p ? toNum(p.z) : 0); },
			"position()Lnet/minecraft/world/phys/Vec3;": function () { return entityMethods.position.call(this); },
			getEyePosition: function () { var p = playerState(); return makeVec3(p ? toNum(p.x) : 0, (p ? toNum(p.y) : 0) + 1.62, p ? toNum(p.z) : 0); },
			getYRot: function () { var p = playerState(); return Math.fround(ctx.yawLocal !== null ? ctx.yawLocal : (p ? toNum(p.yaw) : 0)); },
			"getYRot()F": function () { return entityMethods.getYRot.call(this); },
			getXRot: function () { var p = playerState(); return Math.fround(ctx.pitchLocal !== null ? ctx.pitchLocal : (p ? toNum(p.pitch) : 0)); },
			"getXRot()F": function () { return entityMethods.getXRot.call(this); },
			setYRot: function (yaw) {
				var y = Math.fround(toNum(yaw));
				ctx.yawLocal = y;
				var em = ctx.eagler();
				if (em && typeof em.setRotation === "function") { em.setRotation(y, entityMethods.getXRot.call(this)); }
				if (ctx.cachedState && ctx.cachedState.player) { ctx.cachedState.player.yaw = y; }
			},
			"setYRot(F)V": function (y) { entityMethods.setYRot.call(this, y); },
			setXRot: function (pitch) {
				var pt = Math.fround(Math.max(-90, Math.min(90, toNum(pitch))));
				ctx.pitchLocal = pt;
				var em = ctx.eagler();
				if (em && typeof em.setRotation === "function") { em.setRotation(entityMethods.getYRot.call(this), pt); }
				if (ctx.cachedState && ctx.cachedState.player) { ctx.cachedState.player.pitch = pt; }
			},
			"setXRot(F)V": function (p) { entityMethods.setXRot.call(this, p); },
			isSprinting: function () { var p = playerState(); return ctx.sprintingLocal !== null ? ctx.sprintingLocal : !!(p && p.sprinting); },
			"isSprinting()Z": function () { return entityMethods.isSprinting.call(this); },
			setSprinting: function (v) {
				var b = toBool(v);
				ctx.sprintingLocal = b;
				var em = ctx.eagler();
				if (em && typeof em.setSprinting === "function") { em.setSprinting(b); }
				if (ctx.cachedState && ctx.cachedState.player) { ctx.cachedState.player.sprinting = b; }
			},
			"setSprinting(Z)V": function (v) { entityMethods.setSprinting.call(this, v); },
			isShiftKeyDown: function () { var p = playerState(); return !!(p && p.crouching) || InputState.keyDownBits[340] !== 0; },
			"isShiftKeyDown()Z": function () { return entityMethods.isShiftKeyDown.call(this); },
			isCrouching: function () { var p = playerState(); return !!(p && p.crouching); },
			"isCrouching()Z": function () { return entityMethods.isCrouching.call(this); },
			onGround: function () { var p = playerState(); return !!(p && p.onGround); },
			"onGround()Z": function () { return entityMethods.onGround.call(this); },
			isOnGround: function () { return entityMethods.onGround.call(this); },
			"isOnGround()Z": function () { return entityMethods.onGround.call(this); },
			isInWater: function () { var p = playerState(); return !!(p && p.inWater); },
			"isInWater()Z": function () { return entityMethods.isInWater.call(this); },
			isUnderWater: function () { var p = playerState(); return !!(p && (p.underWater || p.inWater)); },
			"isUnderWater()Z": function () { return entityMethods.isUnderWater.call(this); },
			getDeltaMovement: function () {
				var p = playerState();
				return makeVec3(p && p.vx || 0, p && p.vy || 0, p && p.vz || 0);
			},
			"getDeltaMovement()Lnet/minecraft/world/phys/Vec3;": function () { return entityMethods.getDeltaMovement.call(this); },
			getName: function () { var st = ctx.getGameState(false); return makeComponentLiteral(ctx, (st && st.player && st.player.name) || (st && st.username) || "Player"); },
			"getName()Lnet/minecraft/network/chat/Component;": function () { return entityMethods.getName.call(this); },
			getDisplayName: function () { return entityMethods.getName.call(this); },
			getScoreboardName: function () { var st = ctx.getGameState(false); return (st && st.player && st.player.name) || (st && st.username) || "Player"; },
			"getScoreboardName()Ljava/lang/String;": function () { return entityMethods.getScoreboardName.call(this); },
			getUUID: function () {
				var name = entityMethods.getScoreboardName.call(this);
				if (ctx._cachedUuidObj && ctx._cachedUuidName === name) { return ctx._cachedUuidObj; }
				var u = ctx.nativeDefs["java/util/UUID"].staticMethods.nameUUIDFromBytes(VFS.encodeUtf8("OfflinePlayer:" + name));
				ctx._cachedUuidName = name;
				ctx._cachedUuidObj = u;
				ctx._cachedUuidStr = u.toString();
				return u;
			},
			"getUUID()Ljava/util/UUID;": function () { return entityMethods.getUUID.call(this); },
			getStringUUID: function () {
				var name = entityMethods.getScoreboardName.call(this);
				if (ctx._cachedUuidStr && ctx._cachedUuidName === name) { return ctx._cachedUuidStr; }
				return entityMethods.getUUID.call(this).toString();
			},
			"getStringUUID()Ljava/lang/String;": function () { return entityMethods.getStringUUID.call(this); },
			sendSystemMessage: function (comp) {
				var em = ctx.eagler(), txt = componentToText(comp);
				if (em && typeof em.chat === "function") { em.chat(txt); } else { console.log("[chat] " + txt); }
			},
			"sendSystemMessage(Lnet/minecraft/network/chat/Component;)V": function (c) { entityMethods.sendSystemMessage.call(this, c); },
			level: function () { return getLevelInstance(ctx); },
			isAlive: function () { var p = playerState(); return !p || toNum(p.health) > 0; }
		};
		var livingMethods = {
			getHealth: function () { var p = playerState(); return Math.fround(p ? toNum(p.health) : 20); },
			"getHealth()F": function () { return livingMethods.getHealth.call(this); },
			getMaxHealth: function () { var p = playerState(); return Math.fround(p ? toNum(p.maxHealth) : 20); },
			"getMaxHealth()F": function () { return livingMethods.getMaxHealth.call(this); },
			getAbsorptionAmount: function () { var p = playerState(); return Math.fround(p && typeof p.absorption === "number" ? p.absorption : 0); },
			"getAbsorptionAmount()F": function () { return livingMethods.getAbsorptionAmount.call(this); },
			isFallFlying: function () { var p = playerState(); return !!(p && p.fallFlying); },
			"isFallFlying()Z": function () { return livingMethods.isFallFlying.call(this); },
			getArmorValue: function () { var p = playerState(); return p && typeof p.armor === "number" ? (p.armor | 0) : 0; },
			"getArmorValue()I": function () { return livingMethods.getArmorValue.call(this); },
			getMainHandItem: function () { return ctx.emptyItemStack; },
			"getMainHandItem()Lnet/minecraft/world/item/ItemStack;": function () { return ctx.emptyItemStack; },
			getOffhandItem: function () { return ctx.emptyItemStack; },
			"getOffhandItem()Lnet/minecraft/world/item/ItemStack;": function () { return ctx.emptyItemStack; },
			aiStep: NOOP_FN
		};
		var playerMethods = {
			getFoodData: function () {
				if (!ctx.foodDataSingleton) { ctx.foodDataSingleton = ctx.makeObj("net/minecraft/world/food/FoodData"); }
				return ctx.foodDataSingleton;
			},
			"getFoodData()Lnet/minecraft/world/food/FoodData;": function () { return playerMethods.getFoodData.call(this); },
			displayClientMessage: function (comp, actionBar) {
				var em = ctx.eagler(), txt = componentToText(comp);
				if (toBool(actionBar)) {
					if (em && typeof em.actionBar === "function") { em.actionBar(txt); } else { console.log("[actionBar] " + txt); }
				} else {
					if (em && typeof em.chat === "function") { em.chat(txt); } else { console.log("[chat] " + txt); }
				}
			},
			"displayClientMessage(Lnet/minecraft/network/chat/Component;Z)V": function (c, ab) { playerMethods.displayClientMessage.call(this, c, ab); },
			isCreative: function () { var p = playerState(); return !!(p && p.gameMode === "creative"); },
			isSpectator: function () { var p = playerState(); return !!(p && p.gameMode === "spectator"); }
		};
		ctx.regClass("net/minecraft/world/entity/Entity", {
			fields: {
				tickCount: { get: function () { return ctx.getGameState(false).tick | 0; } }
			},
			methods: entityMethods
		});
		ctx.regClass("net/minecraft/world/entity/LivingEntity", { superName: "net/minecraft/world/entity/Entity", methods: livingMethods });
		ctx.regClass("net/minecraft/world/entity/player/Player", {
			superName: "net/minecraft/world/entity/LivingEntity",
			fields: {
				experienceLevel: { get: function () { var p = ctx.getGameState(false).player; return p ? (p.xpLevel | 0) : 0; } },
				experienceProgress: { get: function () { var p = ctx.getGameState(false).player; return p && typeof p.xpProgress === "number" ? Math.fround(p.xpProgress) : 0; } }
			},
			methods: playerMethods
		});
		ctx.regClass("net/minecraft/client/player/AbstractClientPlayer", { superName: "net/minecraft/world/entity/player/Player" });
		ctx.regClass("net/minecraft/client/player/LocalPlayer", { superName: "net/minecraft/client/player/AbstractClientPlayer" });

		var levelMethods = {
			getGameTime: function () { var w = ctx.getGameState(false).world; return makeLong(ctx, w ? w.gameTime : 0); },
			"getGameTime()J": function () { return levelMethods.getGameTime.call(this); },
			getDayTime: function () { var w = ctx.getGameState(false).world; return makeLong(ctx, w ? (w.clockTime != null ? w.clockTime : w.gameTime) : 0); },
			"getDayTime()J": function () { return levelMethods.getDayTime.call(this); },
			isRaining: function () { var w = ctx.getGameState(false).world; return !!(w && w.raining); },
			"isRaining()Z": function () { return levelMethods.isRaining.call(this); },
			isThundering: function () { var w = ctx.getGameState(false).world; return !!(w && w.thundering); },
			"isThundering()Z": function () { return levelMethods.isThundering.call(this); },
			dimension: function () {
				var w = ctx.getGameState(false).world;
				var dimStr = (w && w.dimension) || "minecraft:overworld";
				var cached = ctx._dimKeyCache[dimStr];
				if (!cached) {
					cached = ctx.makeObj("net/minecraft/resources/ResourceKey", { _id: parseIdentifier(dimStr) });
					ctx._dimKeyCache[dimStr] = cached;
				}
				return cached;
			},
			"dimension()Lnet/minecraft/resources/ResourceKey;": function () { return levelMethods.dimension.call(this); },
			isClientSide: function () { return true; }, "isClientSide()Z": RET_TRUE,
			players: function () {
				var p = getPlayerInstance(ctx);
				return ctx.makeObj("java/util/ArrayList", { _arr: p ? [p] : [] });
			},
			"players()Ljava/util/List;": function () { return levelMethods.players.call(this); },
			isDay: function () { var t = toNum(levelMethods.getDayTime.call(this)) % 24000; return t < 12000; },
			isNight: function () { return !levelMethods.isDay.call(this); }
		};
		ctx.regClass("net/minecraft/world/level/Level", { fields: { isClientSide: 1 }, methods: levelMethods });
		ctx.regClass("net/minecraft/client/multiplayer/ClientLevel", { superName: "net/minecraft/world/level/Level", fields: { isClientSide: 1 }, methods: levelMethods });

		ctx.regClass("net/minecraft/client/OptionInstance", {
			methods: {
				get: function () { return typeof this._getter === "function" ? this._getter() : this._val; },
				"get()Ljava/lang/Object;": function () { return this.get(); },
				set: function (v) { if (typeof this._setter === "function") { this._setter(v); } else { this._val = v; } },
				"set(Ljava/lang/Object;)V": function (v) { this.set(v); }
			}
		});

		function makeOption(getter, setter) {
			return ctx.makeObj("net/minecraft/client/OptionInstance", { _getter: getter, _setter: setter });
		}
		var fovOpt = makeOption(
			function () {
				var em = ctx.eagler();
				var v = (em && typeof em.getFov === "function") ? (em.getFov() | 0) : (ctx.getGameState(false).fov | 0 || 70);
				return ctx.nativeDefs["java/lang/Integer"].staticMethods.valueOf(v);
			},
			function (val) {
				var n = Math.max(30, Math.min(110, Math.round(toNum(val)) | 0));
				var em = ctx.eagler();
				if (em && typeof em.setFov === "function") { em.setFov(n); }
				if (ctx.cachedState) { ctx.cachedState.fov = n; }
			}
		);
		var gammaOpt = makeOption(
			function () {
				var em = ctx.eagler();
				var v = (em && typeof em.getGamma === "function") ? toNum(em.getGamma()) : toNum(ctx.getGameState(false).gamma);
				return ctx.nativeDefs["java/lang/Double"].staticMethods.valueOf(v);
			},
			function (val) {
				var n = toNum(val);
				var em = ctx.eagler();
				if (em && typeof em.setGamma === "function") { em.setGamma(n); }
				if (ctx.cachedState) { ctx.cachedState.gamma = n; }
			}
		);
		var rdOpt = makeOption(
			function () { return ctx.nativeDefs["java/lang/Integer"].staticMethods.valueOf(ctx.getGameState(false).renderDistance | 0 || 8); },
			function (val) { if (ctx.cachedState) { ctx.cachedState.renderDistance = toInt(val); } }
		);
		var bobOpt = makeOption(
			function () { return ctx.nativeDefs["java/lang/Boolean"].staticMethods.valueOf(ctx.bobViewLocal); },
			function (val) { ctx.bobViewLocal = toBool(val); }
		);
		var guiScaleOpt = makeOption(
			function () { return ctx.nativeDefs["java/lang/Integer"].staticMethods.valueOf(computeWindowMetrics(ctx).guiScale); },
			function () {}
		);

		function makeDefaultKey(name, type, code) {
			var km = ctx.makeObj("net/minecraft/client/KeyMapping", {
				_name: name, _keyType: type, _keyCode: code, _category: "key.categories.movement", _down: false, _clickCount: 0
			});
			InputState.registeredMappings.push(km);
			return km;
		}
		var optFields = {
			keyUp: makeDefaultKey("key.forward", "KEYSYM", 87),
			keyDown: makeDefaultKey("key.back", "KEYSYM", 83),
			keyLeft: makeDefaultKey("key.left", "KEYSYM", 65),
			keyRight: makeDefaultKey("key.right", "KEYSYM", 68),
			keyJump: makeDefaultKey("key.jump", "KEYSYM", 32),
			keyShift: makeDefaultKey("key.sneak", "KEYSYM", 340),
			keySprint: makeDefaultKey("key.sprint", "KEYSYM", 341),
			keyAttack: makeDefaultKey("key.attack", "MOUSE", 0),
			keyUse: makeDefaultKey("key.use", "MOUSE", 1),
			keyChat: makeDefaultKey("key.chat", "KEYSYM", 84),
			keyCommand: makeDefaultKey("key.command", "KEYSYM", 47),
			keyInventory: makeDefaultKey("key.inventory", "KEYSYM", 69)
		};
		var hideGuiAccessor = {
			enumerable: true,
			configurable: true,
			get: function () { return ctx.hideGuiLocal ? 1 : 0; },
			set: function (v) { ctx.hideGuiLocal = toBool(v); }
		};
		var optFieldDefs = Object.assign({}, optFields, { hideGui: hideGuiAccessor });
		ctx.regClass("net/minecraft/client/Options", {
			fields: optFieldDefs,
			methods: {
				fov: function () { return fovOpt; }, "fov()Lnet/minecraft/client/OptionInstance;": function () { return fovOpt; },
				gamma: function () { return gammaOpt; }, "gamma()Lnet/minecraft/client/OptionInstance;": function () { return gammaOpt; },
				renderDistance: function () { return rdOpt; }, "renderDistance()Lnet/minecraft/client/OptionInstance;": function () { return rdOpt; },
				bobView: function () { return bobOpt; }, "bobView()Lnet/minecraft/client/OptionInstance;": function () { return bobOpt; },
				guiScale: function () { return guiScaleOpt; }, "guiScale()Lnet/minecraft/client/OptionInstance;": function () { return guiScaleOpt; }
			}
		});
		// Ensure singleton options has the key fields and live hideGui accessor directly attached
		var optsSingle = getOptionsInstance(ctx);
		Object.assign(optsSingle, optFields);
		Object.defineProperty(optsSingle, "hideGui", hideGuiAccessor);

		ctx.regClass("net/minecraft/client/gui/Font", {
			fields: { lineHeight: 9 },
			methods: {
				width: function (text) { return measureMcWidth(componentToText(text)); },
				"width(Ljava/lang/String;)I": function (s) { return measureMcWidth(toJsStr(s)); },
				"width(Lnet/minecraft/network/chat/FormattedText;)I": function (c) { return measureMcWidth(componentToText(c)); },
				"width(Lnet/minecraft/network/chat/Component;)I": function (c) { return measureMcWidth(componentToText(c)); },
				"width(Lnet/minecraft/util/FormattedCharSequence;)I": function (c) { return measureMcWidth(componentToText(c)); }
			}
		});

		ctx.regClass("com/mojang/blaze3d/vertex/PoseStack", {
			methods: {
				pushPose: function () {
					if (this._gg && this._gg._recording) { pushHudCmd(this._ctx, CMD_PUSH, 0, 0, 0, 0, 0, 0, ""); }
					else if (this._ctx2d) { this._ctx2d.save(); }
				},
				"pushPose()V": function () { this.pushPose(); },
				popPose: function () {
					if (this._gg && this._gg._recording) { pushHudCmd(this._ctx, CMD_POP, 0, 0, 0, 0, 0, 0, ""); }
					else if (this._ctx2d) { this._ctx2d.restore(); }
				},
				"popPose()V": function () { this.popPose(); },
				translate: function (x, y) {
					var tx = toNum(x), ty = toNum(y);
					if (this._gg && this._gg._recording) { pushHudCmd(this._ctx, CMD_TRANSLATE, tx, ty, 0, 0, 0, 0, ""); }
					else if (this._ctx2d) { this._ctx2d.translate(tx, ty); }
				},
				"translate(DDD)V": function (x, y) { this.translate(x, y); },
				"translate(FFF)V": function (x, y) { this.translate(x, y); },
				scale: function (sx, sy) {
					var fsx = toNum(sx), fsy = toNum(sy);
					if (this._gg && this._gg._recording) { pushHudCmd(this._ctx, CMD_SCALE, fsx, fsy, 0, 0, 0, 0, ""); }
					else if (this._ctx2d) { this._ctx2d.scale(fsx, fsy); }
				},
				"scale(FFF)V": function (sx, sy) { this.scale(sx, sy); },
				pushMatrix: function () { this.pushPose(); },
				popMatrix: function () { this.popPose(); }
			}
		});

		var _immCanvasState = { font: "", fill: "" };

		function ggDrawStringImpl(font, text, x, y, color, shadow) {
			var str = componentToText(text);
			var rawCol = toInt(color);
			var col = (text && typeof text === "object" && typeof text._colorInt === "number" && (rawCol === -1 || rawCol === 0xffffff))
				? (0xff000000 | text._colorInt) : rawCol;
			var sh = arguments.length >= 6 ? toBool(shadow) : true;
			var ix = Math.floor(toNum(x));
			var iy = Math.floor(toNum(y));
			if (this._recording) {
				pushHudCmd(this._ctx, CMD_TEXT, ix, iy, col, sh ? 1 : 0, 0, 0, str);
				return (ix + measureMcWidth(str)) | 0;
			}
			var c2d = this._ctx2d;
			if (!c2d) { return ix | 0; }
			_immCanvasState.font = "";
			_immCanvasState.fill = "";
			c2d.textBaseline = "top";
			c2d.textAlign = "left";
			return drawStyledMcTextCached(c2d, str, ix, iy, col, sh, _immCanvasState);
		}

		var ggMethods = {
			drawString: ggDrawStringImpl,
			"drawString(Lnet/minecraft/client/gui/Font;Ljava/lang/String;III)I": function (f, s, x, y, c) { return ggDrawStringImpl.call(this, f, s, x, y, c, true); },
			"drawString(Lnet/minecraft/client/gui/Font;Ljava/lang/String;IIIZ)I": ggDrawStringImpl,
			"drawString(Lnet/minecraft/client/gui/Font;Lnet/minecraft/network/chat/Component;III)I": function (f, s, x, y, c) { return ggDrawStringImpl.call(this, f, s, x, y, c, true); },
			"drawString(Lnet/minecraft/client/gui/Font;Lnet/minecraft/network/chat/Component;IIIZ)I": ggDrawStringImpl,
			"drawString(Lnet/minecraft/client/gui/Font;Lnet/minecraft/util/FormattedCharSequence;III)I": function (f, s, x, y, c) { return ggDrawStringImpl.call(this, f, s, x, y, c, true); },
			"drawString(Lnet/minecraft/client/gui/Font;Lnet/minecraft/util/FormattedCharSequence;IIIZ)I": ggDrawStringImpl,
			text: ggDrawStringImpl,
			"text(Lnet/minecraft/client/gui/Font;Ljava/lang/String;III)V": function (f, s, x, y, c) { ggDrawStringImpl.call(this, f, s, x, y, c, true); },
			"text(Lnet/minecraft/client/gui/Font;Ljava/lang/String;IIIZ)V": function (f, s, x, y, c, sh) { ggDrawStringImpl.call(this, f, s, x, y, c, sh); },
			"text(Lnet/minecraft/client/gui/Font;Lnet/minecraft/network/chat/Component;III)V": function (f, s, x, y, c) { ggDrawStringImpl.call(this, f, s, x, y, c, true); },
			"text(Lnet/minecraft/client/gui/Font;Lnet/minecraft/network/chat/Component;IIIZ)V": function (f, s, x, y, c, sh) { ggDrawStringImpl.call(this, f, s, x, y, c, sh); },
			"text(Lnet/minecraft/client/gui/Font;Lnet/minecraft/util/FormattedCharSequence;III)V": function (f, s, x, y, c) { ggDrawStringImpl.call(this, f, s, x, y, c, true); },
			"text(Lnet/minecraft/client/gui/Font;Lnet/minecraft/util/FormattedCharSequence;IIIZ)V": function (f, s, x, y, c, sh) { ggDrawStringImpl.call(this, f, s, x, y, c, sh); },
			drawCenteredString: function (font, text, centerX, y, color) {
				var str = componentToText(text);
				var w = measureMcWidth(str);
				return ggDrawStringImpl.call(this, font, text, Math.floor(toNum(centerX) - w / 2), y, color, true);
			},
			"drawCenteredString(Lnet/minecraft/client/gui/Font;Ljava/lang/String;III)V": function (f, s, cx, y, c) { ggMethods.drawCenteredString.call(this, f, s, cx, y, c); },
			"drawCenteredString(Lnet/minecraft/client/gui/Font;Lnet/minecraft/network/chat/Component;III)V": function (f, s, cx, y, c) { ggMethods.drawCenteredString.call(this, f, s, cx, y, c); },
			centeredText: function (font, text, centerX, y, color) { ggMethods.drawCenteredString.call(this, font, text, centerX, y, color); },
			"centeredText(Lnet/minecraft/client/gui/Font;Ljava/lang/String;III)V": function (f, s, cx, y, c) { ggMethods.drawCenteredString.call(this, f, s, cx, y, c); },
			"centeredText(Lnet/minecraft/client/gui/Font;Lnet/minecraft/network/chat/Component;III)V": function (f, s, cx, y, c) { ggMethods.drawCenteredString.call(this, f, s, cx, y, c); },
			"centeredText(Lnet/minecraft/client/gui/Font;Lnet/minecraft/util/FormattedCharSequence;III)V": function (f, s, cx, y, c) { ggMethods.drawCenteredString.call(this, f, s, cx, y, c); },
			fill: function (a, b, c, d, e, f) {
				var x1, y1, x2, y2, col;
				if (typeof a === "object" && a !== null) { x1 = toInt(b); y1 = toInt(c); x2 = toInt(d); y2 = toInt(e); col = toInt(f); }
				else if (arguments.length >= 6) { x1 = toInt(a); y1 = toInt(b); x2 = toInt(c); y2 = toInt(d); col = toInt(f); }
				else { x1 = toInt(a); y1 = toInt(b); x2 = toInt(c); y2 = toInt(d); col = toInt(e); }
				if (x1 > x2) { var tx = x1; x1 = x2; x2 = tx; }
				if (y1 > y2) { var ty = y1; y1 = y2; y2 = ty; }
				if (this._recording) {
					pushHudCmd(this._ctx, CMD_FILL, x1, y1, x2 - x1, y2 - y1, col, 0, "");
					return;
				}
				var c2d = this._ctx2d;
				if (!c2d) { return; }
				c2d.fillStyle = argbToCss(col, false);
				c2d.fillRect(x1, y1, x2 - x1, y2 - y1);
			},
			"fill(IIIII)V": function (x1, y1, x2, y2, col) { ggMethods.fill.call(this, x1, y1, x2, y2, col); },
			"fill(IIIIII)V": function (x1, y1, x2, y2, z, col) { ggMethods.fill.call(this, x1, y1, x2, y2, z, col); },
			fillGradient: function (a, b, c, d, e, f, g) {
				var x1 = toInt(a), y1 = toInt(b), x2 = toInt(c), y2 = toInt(d);
				var cFrom = arguments.length >= 7 ? toInt(f) : toInt(e);
				var cTo = arguments.length >= 7 ? toInt(g) : toInt(f);
				if (x1 > x2) { var tx = x1; x1 = x2; x2 = tx; }
				if (y1 > y2) { var ty = y1; y1 = y2; y2 = ty; }
				if (this._recording) {
					pushHudCmd(this._ctx, CMD_FILL_GRAD, x1, y1, x2 - x1, y2 - y1, cFrom, cTo, "");
					return;
				}
				var c2d = this._ctx2d;
				if (!c2d) { return; }
				var grad = c2d.createLinearGradient(x1, y1, x1, y2);
				grad.addColorStop(0, argbToCss(cFrom, false));
				grad.addColorStop(1, argbToCss(cTo, false));
				c2d.fillStyle = grad;
				c2d.fillRect(x1, y1, x2 - x1, y2 - y1);
			},
			"fillGradient(IIIIII)V": function (x1, y1, x2, y2, cf, ct) { ggMethods.fillGradient.call(this, x1, y1, x2, y2, cf, ct); },
			"fillGradient(IIIIIII)V": function (x1, y1, x2, y2, z, cf, ct) { ggMethods.fillGradient.call(this, x1, y1, x2, y2, z, cf, ct); },
			renderOutline: function (x, y, w, h, color) {
				var ix = toInt(x), iy = toInt(y), iw = toInt(w), ih = toInt(h), col = toInt(color);
				if (this._recording) {
					pushHudCmd(this._ctx, CMD_OUTLINE, ix, iy, iw, ih, col, 0, "");
					return;
				}
				var c2d = this._ctx2d;
				if (!c2d) { return; }
				c2d.fillStyle = argbToCss(col, false);
				c2d.fillRect(ix, iy, iw, 1);
				c2d.fillRect(ix, iy + ih - 1, iw, 1);
				c2d.fillRect(ix, iy + 1, 1, Math.max(0, ih - 2));
				c2d.fillRect(ix + iw - 1, iy + 1, 1, Math.max(0, ih - 2));
			},
			"renderOutline(IIIII)V": function (x, y, w, h, c) { ggMethods.renderOutline.call(this, x, y, w, h, c); },
			outline: function (x, y, w, h, c) { ggMethods.renderOutline.call(this, x, y, w, h, c); },
			"outline(IIIII)V": function (x, y, w, h, c) { ggMethods.renderOutline.call(this, x, y, w, h, c); },
			hLine: function (x1, x2, y, col) { ggMethods.fill.call(this, x1, y, toInt(x2) + 1, toInt(y) + 1, col); },
			vLine: function (x, y1, y2, col) { ggMethods.fill.call(this, x, y1, toInt(x) + 1, toInt(y2) + 1, col); },
			guiWidth: function () { return this._guiWidth || computeWindowMetrics(ctx).guiWidth; },
			"guiWidth()I": function () { return ggMethods.guiWidth.call(this); },
			guiHeight: function () { return this._guiHeight || computeWindowMetrics(ctx).guiHeight; },
			"guiHeight()I": function () { return ggMethods.guiHeight.call(this); },
			pose: function () { return getPoseStackInstance(ctx, this); },
			"pose()Lcom/mojang/blaze3d/vertex/PoseStack;": function () { return getPoseStackInstance(ctx, this); }
		};
		ctx.regClass("net/minecraft/client/gui/GuiGraphics", { methods: ggMethods });
		ctx.regAlias("net/minecraft/client/gui/GuiGraphicsExtractor", "net/minecraft/client/gui/GuiGraphics");

		ctx.regClass("net/minecraft/client/gui/components/ChatComponent", {
			fields: { minecraft: { get: function () { return getMinecraftInstance(ctx); } } },
			methods: {
				addMessage: function (comp) {
					var em = ctx.eagler(), txt = componentToText(comp);
					if (em && typeof em.chat === "function") { em.chat(txt); } else { console.log("[chat] " + txt); }
				},
				"addMessage(Lnet/minecraft/network/chat/Component;)V": function (c) { this.addMessage(c); },
				addClientSystemMessage: function (comp) { this.addMessage(comp); },
				clearMessages: NOOP_FN
			}
		});
		ctx.regClass("net/minecraft/client/gui/components/BossHealthOverlay", {
			fields: { minecraft: { get: function () { return getMinecraftInstance(ctx); } } },
			methods: { extractRenderState: NOOP_FN, render: NOOP_FN }
		});
		ctx.regClass("net/minecraft/client/gui/components/PlayerTabOverlay", {
			fields: { minecraft: { get: function () { return getMinecraftInstance(ctx); } } },
			methods: { extractRenderState: NOOP_FN, render: NOOP_FN }
		});
		ctx.regClass("net/minecraft/client/gui/Gui", {
			fields: {
				minecraft: { get: function () { return getMinecraftInstance(ctx); } },
				hud: { get: RET_THIS }
			},
			methods: {
				setOverlayMessage: function (comp) {
					var em = ctx.eagler(), txt = componentToText(comp);
					if (em && typeof em.actionBar === "function") { em.actionBar(txt); } else { console.log("[actionBar] " + txt); }
				},
				"setOverlayMessage(Lnet/minecraft/network/chat/Component;Z)V": function (c) { this.setOverlayMessage(c); },
				getChat: function () {
					if (!ctx.chatComponentSingleton) { ctx.chatComponentSingleton = ctx.makeObj("net/minecraft/client/gui/components/ChatComponent"); }
					return ctx.chatComponentSingleton;
				},
				"getChat()Lnet/minecraft/client/gui/components/ChatComponent;": function () { return this.getChat(); },
				getCameraPlayer: function () { return getPlayerInstance(ctx); },
				"getCameraPlayer()Lnet/minecraft/world/entity/player/Player;": function () { return getPlayerInstance(ctx); },
				getDebugOverlay: function () {
					if (!ctx._debugOverlaySingleton) { ctx._debugOverlaySingleton = ctx.makeObj("net/minecraft/client/gui/components/DebugScreenOverlay", {}); }
					return ctx._debugOverlaySingleton;
				},
				getGuiTicks: function () { return ctx.getGameState(false).tick | 0; },
				"getGuiTicks()I": function () { return ctx.getGameState(false).tick | 0; },
				render: NOOP_FN
			}
		});
		ctx.regAlias("net/minecraft/client/gui/Hud", "net/minecraft/client/gui/Gui");

		var screenMethods = {
			"<init>": function (title) { this._title = title || makeComponentLiteral(ctx, ""); },
			"<init>(Lnet/minecraft/network/chat/Component;)V": function (t) { this._title = t || makeComponentLiteral(ctx, ""); },
			getTitle: function () { return this._title || makeComponentLiteral(ctx, this._screenName || ""); },
			"getTitle()Lnet/minecraft/network/chat/Component;": function () { return this.getTitle(); },
			children: function () { return this._children || (this._children = makeJavaList(ctx, [])); },
			"children()Ljava/util/List;": function () { return this.children(); },
			init: NOOP_FN, render: NOOP_FN, tick: NOOP_FN, onClose: NOOP_FN, removed: NOOP_FN,
			isPauseScreen: function () { return this._screenName === "PauseScreen"; }
		};
		ctx.regClass("net/minecraft/client/gui/screens/Screen", {
			interfaces: ["net/fabricmc/fabric/impl/client/screen/ScreenExtensions"],
			fields: { minecraft: { get: function () { return getMinecraftInstance(ctx); } } },
			methods: screenMethods
		});
		ctx.regClass("net/minecraft/client/gui/screens/TitleScreen", { superName: "net/minecraft/client/gui/screens/Screen" });
		ctx.regClass("net/minecraft/client/gui/screens/PauseScreen", { superName: "net/minecraft/client/gui/screens/Screen" });
		ctx.regClass("net/minecraft/client/gui/screens/ChatScreen", { superName: "net/minecraft/client/gui/screens/Screen" });
		ctx.regClass("net/minecraft/client/gui/screens/inventory/AbstractContainerScreen", {
			superName: "net/minecraft/client/gui/screens/Screen",
			methods: {
				getMenu: function () {
					if (!this._menu) { this._menu = ctx.makeObj("net/minecraft/world/inventory/AbstractContainerMenu", { slots: makeJavaList(ctx, []) }); }
					return this._menu;
				},
				extractContents: NOOP_FN,
				extractLabels: NOOP_FN
			}
		});
		ctx.regClass("net/minecraft/client/renderer/GameRenderer", { methods: { getFov: function () { return ctx.getGameState(false).fov || 70; } } });
		ctx.regClass("net/minecraft/client/Camera", {});
		ctx.regClass("net/minecraft/client/KeyboardHandler", {});
		ctx.regClass("net/minecraft/client/MouseHandler", {});

		ctx.regClass("net/minecraft/client/input/KeyEvent", {
			methods: {
				key: function () { return this.key | 0; }, "key()I": function () { return this.key | 0; },
				scancode: function () { return this.scancode | 0; }, "scancode()I": function () { return this.scancode | 0; },
				modifiers: function () { return this.modifiers | 0; }, "modifiers()I": function () { return this.modifiers | 0; }
			}
		});
		ctx.regClass("net/minecraft/client/input/MouseButtonInfo", {
			methods: {
				button: function () { return this.button | 0; }, "button()I": function () { return this.button | 0; },
				modifiers: function () { return this.modifiers | 0; }, "modifiers()I": function () { return this.modifiers | 0; }
			}
		});
		ctx.regClass("net/minecraft/client/input/MouseButtonEvent", {
			methods: {
				x: function () { return toNum(this.x); }, "x()D": function () { return toNum(this.x); },
				y: function () { return toNum(this.y); }, "y()D": function () { return toNum(this.y); },
				button: function () { return this.button | 0; }, "button()I": function () { return this.button | 0; },
				modifiers: function () { return this.modifiers | 0; }, "modifiers()I": function () { return this.modifiers | 0; },
				buttonInfo: function () { return this._info || ctx.makeObj("net/minecraft/client/input/MouseButtonInfo", { button: this.button | 0, modifiers: this.modifiers | 0 }); }
			}
		});

		ctx.regClass("net/minecraft/world/level/biome/Biome$ClimateSettings", {
			methods: {
				hasPrecipitation: function () { return !!this.hasPrecipitation; },
				temperature: function () { return Math.fround(this.temperature || 0.8); },
				downfall: function () { return Math.fround(this.downfall || 0.4); }
			}
		});
		var defaultClimate = ctx.makeObj("net/minecraft/world/level/biome/Biome$ClimateSettings", { hasPrecipitation: true, temperature: 0.8, downfall: 0.4 });
		ctx.regClass("net/minecraft/world/level/biome/Biome", {
			fields: { climateSettings: defaultClimate },
			methods: {
				getClimateSettings: function () { return this.climateSettings || defaultClimate; },
				getBaseTemperature: function () { return Math.fround((this.climateSettings && this.climateSettings.temperature) || 0.8); }
			}
		});
		ctx.regClass("net/minecraft/world/level/material/Fluid", {
			methods: { isSame: function (o) { return o === this; } }
		});
		ctx.regClass("net/minecraft/world/level/material/FlowingFluid", {
			superName: "net/minecraft/world/level/material/Fluid"
		});
		var emptyFluid = ctx.makeObj("net/minecraft/world/level/material/FlowingFluid", { _id: "minecraft:empty" });
		var waterFluid = ctx.makeObj("net/minecraft/world/level/material/FlowingFluid", { _id: "minecraft:water" });
		var lavaFluid = ctx.makeObj("net/minecraft/world/level/material/FlowingFluid", { _id: "minecraft:lava" });
		ctx.regClass("net/minecraft/world/level/material/Fluids", {
			statics: { EMPTY: emptyFluid, WATER: waterFluid, FLOWING_WATER: waterFluid, LAVA: lavaFluid, FLOWING_LAVA: lavaFluid }
		});
		ctx.regClass("net/minecraft/world/level/ItemLike", {
			isInterface: true,
			methods: { asItem: function () { return airItem; } }
		});
		ctx.regClass("net/minecraft/world/level/block/state/properties/Property", {
			methods: {
				getName: function () { return this._name || "prop"; },
				getPossibleValues: function () { return ctx.makeObj("java/util/ArrayList", { _arr: [] }); }
			}
		});
		ctx.regClass("net/minecraft/world/level/block/state/properties/BooleanProperty", {
			superName: "net/minecraft/world/level/block/state/properties/Property",
			staticMethods: { create: function (n) { return ctx.makeObj("net/minecraft/world/level/block/state/properties/BooleanProperty", { _name: toJsStr(n) }); } }
		});
		ctx.regClass("net/minecraft/world/level/block/state/properties/IntegerProperty", {
			superName: "net/minecraft/world/level/block/state/properties/Property",
			staticMethods: { create: function (n, mn, mx) { return ctx.makeObj("net/minecraft/world/level/block/state/properties/IntegerProperty", { _name: toJsStr(n), _min: toInt(mn), _max: toInt(mx) }); } }
		});
		ctx.regClass("net/minecraft/world/level/block/state/properties/EnumProperty", {
			superName: "net/minecraft/world/level/block/state/properties/Property",
			staticMethods: { create: function (n) { return ctx.makeObj("net/minecraft/world/level/block/state/properties/EnumProperty", { _name: toJsStr(n) }); } }
		});
		ctx.regClass("net/minecraft/world/level/block/state/properties/BlockStateProperties", {});
		ctx.setDynamicStaticFields("net/minecraft/world/level/block/state/properties/BlockStateProperties", function (prop) {
			return ctx.makeObj("net/minecraft/world/level/block/state/properties/Property", { _name: String(prop).toLowerCase() });
		});
		var stateHolderMethods = {
			getValue: function (prop) { return (this._props && prop && this._props[prop._name || "p"] !== undefined) ? this._props[prop._name || "p"] : null; },
			setValue: function (prop, val) {
				var next = ctx.makeObj(getClassNameOf(this) || "net/minecraft/world/level/block/state/BlockState", { _block: this._block, _props: Object.assign({}, this._props || {}) });
				if (prop) { next._props[prop._name || "p"] = val; }
				return next;
			},
			trySetValue: function (p, v) { return stateHolderMethods.setValue.call(this, p, v); },
			hasProperty: function () { return true; },
			getValues: function () { return ctx.makeObj("com/google/common/collect/ImmutableMap", { _entries: [] }); }
		};
		ctx.regClass("net/minecraft/world/level/block/state/StateHolder", { methods: stateHolderMethods });
		ctx.regClass("net/minecraft/world/level/block/state/StateDefinition", {
			methods: {
				any: function () { return ctx.makeObj("net/minecraft/world/level/block/state/BlockState", { _block: this._owner || airBlock }); },
				"any()Lnet/minecraft/world/level/block/state/StateHolder;": function () { return this.any(); },
				getPossibleStates: function () { return ctx.makeObj("com/google/common/collect/ImmutableList", { _arr: [this.any()] }); },
				getProperties: function () { return ctx.makeObj("java/util/ArrayList", { _arr: [] }); },
				getOwner: function () { return this._owner || airBlock; }
			}
		});
		ctx.regClass("net/minecraft/world/level/block/state/StateDefinition$Builder", {
			methods: {
				"<init>": function (owner) { this._owner = owner; },
				add: RET_THIS,
				create: function () { return ctx.makeObj("net/minecraft/world/level/block/state/StateDefinition", { _owner: this._owner }); }
			}
		});
		var blockPropsChain = function () { return this; };
		var blockPropsMethods = {
			"<init>": NOOP_FN,
			mapColor: blockPropsChain, noCollision: blockPropsChain, noOcclusion: blockPropsChain, friction: blockPropsChain,
			speedFactor: blockPropsChain, jumpFactor: blockPropsChain, sound: blockPropsChain, lightLevel: blockPropsChain,
			strength: blockPropsChain, instabreak: blockPropsChain, randomTicks: blockPropsChain, dynamicShape: blockPropsChain,
			noLootTable: blockPropsChain, overrideLootTable: blockPropsChain, ignitedByLava: blockPropsChain, liquid: blockPropsChain,
			forceSolidOff: blockPropsChain, forceSolidOn: blockPropsChain, pushReaction: blockPropsChain, air: blockPropsChain,
			isValidSpawn: blockPropsChain, isRedstoneConductor: blockPropsChain, isSuffocating: blockPropsChain, isViewBlocking: blockPropsChain,
			hasPostProcess: blockPropsChain, emissiveRendering: blockPropsChain, requiresCorrectToolForDrops: blockPropsChain,
			destroyTime: blockPropsChain, explosionResistance: blockPropsChain, offsetType: blockPropsChain, noTerrainParticles: blockPropsChain,
			instrument: blockPropsChain, replaceable: blockPropsChain,
			setId: function (rk) { this._idKey = rk; return this; },
			overrideDescription: blockPropsChain
		};
		ctx.regClass("net/minecraft/world/level/block/state/BlockBehaviour$Properties", {
			methods: blockPropsMethods,
			staticMethods: {
				of: function () { return ctx.makeObj("net/minecraft/world/level/block/state/BlockBehaviour$Properties", {}); },
				ofFullCopy: function () { return ctx.makeObj("net/minecraft/world/level/block/state/BlockBehaviour$Properties", {}); },
				ofLegacyCopy: function () { return ctx.makeObj("net/minecraft/world/level/block/state/BlockBehaviour$Properties", {}); }
			}
		});
		ctx.regClass("net/minecraft/world/level/block/state/BlockBehaviour$BlockStateBase", {
			superName: "net/minecraft/world/level/block/state/StateHolder",
			methods: {
				getBlock: function () { return this._block || airBlock; },
				isAir: function () { return !this._block || this._block._id === "minecraft:air"; },
				is: function (b) { return !!(b && (this._block === b || (this._block && b._id && this._block._id === b._id))); },
				getFluidState: function () { return ctx.makeObj("net/minecraft/world/level/material/FluidState", { _fluid: emptyFluid }); }
			}
		});
		ctx.regClass("net/minecraft/world/level/material/FluidState", {
			superName: "net/minecraft/world/level/block/state/StateHolder",
			methods: {
				getType: function () { return this._fluid || emptyFluid; },
				isEmpty: function () { return !this._fluid || this._fluid === emptyFluid; }
			}
		});
		ctx.regClass("net/minecraft/world/level/block/state/BlockBehaviour", {
			methods: {
				"<init>": function (props) { this.properties = props; },
				properties: function () { return this.properties || ctx.makeObj("net/minecraft/world/level/block/state/BlockBehaviour$Properties", {}); },
				asItem: function () { return airItem; }
			}
		});
		ctx.regClass("net/minecraft/world/level/block/Block", {
			superName: "net/minecraft/world/level/block/state/BlockBehaviour",
			interfaces: ["net/minecraft/world/level/ItemLike"],
			fields: {
				stateDefinition: {
					get: function () {
						if (!this._stateDefObj) {
							this._stateDefObj = ctx.makeObj("net/minecraft/world/level/block/state/StateDefinition", { _owner: this });
						}
						return this._stateDefObj;
					},
					set: function (v) { this._stateDefObj = v; }
				}
			},
			methods: {
				"<init>": function (props) {
					this.properties = props;
					if (props && props._idKey) { this._key = props._idKey; this._id = props._idKey._id ? props._idKey._id.toString() : this._id; }
					this._stateDefObj = ctx.makeObj("net/minecraft/world/level/block/state/StateDefinition", { _owner: this });
					this._defState = ctx.makeObj("net/minecraft/world/level/block/state/BlockState", { _block: this });
				},
				builtInRegistryHolder: function () {
					return ctx.makeObj("net/minecraft/core/Holder$Reference", {
						_key: this._key || makeResourceKey("minecraft:block", this._id || "minecraft:air"),
						_val: this
					});
				},
				"builtInRegistryHolder()Lnet/minecraft/core/Holder$Reference;": function () { return this.builtInRegistryHolder(); },
				defaultBlockState: function () { return this._defState || (this._defState = ctx.makeObj("net/minecraft/world/level/block/state/BlockState", { _block: this })); },
				registerDefaultState: function (st) { this._defState = st; },
				getStateDefinition: function () { return this._stateDefObj || (this._stateDefObj = ctx.makeObj("net/minecraft/world/level/block/state/StateDefinition", { _owner: this })); },
				getShapeForEachState: function (fn) {
					var applyFn = function (st) {
						if (fn) {
							try {
								var res = invokeJavaCallback(rt, fn, "apply", "(Ljava/lang/Object;)Ljava/lang/Object;", [st]);
								if (res != null) { return res; }
							} catch (e) {}
						}
						return emptyShape || ctx.makeObj("net/minecraft/world/phys/shapes/VoxelShape", {});
					};
					return {
						__cls: "java/util/function/Function",
						__interfaces: ["java/util/function/Function"],
						apply: applyFn,
						"apply(Ljava/lang/Object;)Ljava/lang/Object;": applyFn
					};
				},
				asItem: function () { return ctx.makeObj("net/minecraft/world/item/Item", { _id: this._id || "minecraft:air" }); },
				getName: function () { return makeComponentLiteral(ctx, this._id || "block"); },
				"getName()Lnet/minecraft/network/chat/MutableComponent;": function () { return makeComponentLiteral(ctx, this._id || "block"); },
				toString: function () { return this._id || "minecraft:air"; }
			},
			staticMethods: {
				box: function () { return ctx.makeObj("net/minecraft/world/phys/shapes/VoxelShape", {}); },
				column: function () { return ctx.makeObj("net/minecraft/world/phys/shapes/VoxelShape", {}); },
				cube: function () { return ctx.makeObj("net/minecraft/world/phys/shapes/VoxelShape", {}); }
			}
		});
		var airBlock = ctx.makeObj("net/minecraft/world/level/block/Block", { _id: "minecraft:air" });
		ctx.regClass("net/minecraft/world/level/block/state/BlockState", {
			superName: "net/minecraft/world/level/block/state/BlockBehaviour$BlockStateBase",
			methods: {
				getBlock: function () { return this._block || airBlock; },
				isAir: function () { return !this._block || this._block._id === "minecraft:air"; }
			}
		});
		var blockSubInit = function (props) {
			var p = props;
			for (var ai = 0; ai < arguments.length; ai++) {
				if (arguments[ai] && arguments[ai].__cls === "net/minecraft/world/level/block/state/BlockBehaviour$Properties") { p = arguments[ai]; break; }
			}
			this.properties = p;
			if (p && p._idKey) { this._key = p._idKey; this._id = p._idKey._id ? p._idKey._id.toString() : this._id; }
			this._stateDefObj = ctx.makeObj("net/minecraft/world/level/block/state/StateDefinition", { _owner: this });
			this._defState = ctx.makeObj("net/minecraft/world/level/block/state/BlockState", { _block: this });
		};
		var blockSubclasses = [
			"net/minecraft/world/level/block/BaseEntityBlock",
			"net/minecraft/world/level/block/BrushableBlock",
			"net/minecraft/world/level/block/AbstractChestBlock",
			"net/minecraft/world/level/block/ChestBlock",
			"net/minecraft/world/level/block/TrappedChestBlock",
			"net/minecraft/world/level/block/EnderChestBlock",
			"net/minecraft/world/level/block/BarrelBlock",
			"net/minecraft/world/level/block/ShulkerBoxBlock",
			"net/minecraft/world/level/block/HorizontalDirectionalBlock",
			"net/minecraft/world/level/block/DirectionalBlock",
			"net/minecraft/world/level/block/RotatedPillarBlock",
			"net/minecraft/world/level/block/HayBlock",
			"net/minecraft/world/level/block/FallingBlock",
			"net/minecraft/world/level/block/ColoredFallingBlock",
			"net/minecraft/world/level/block/VegetationBlock",
			"net/minecraft/world/level/block/BushBlock",
			"net/minecraft/world/level/block/FlowerBlock",
			"net/minecraft/world/level/block/TallFlowerBlock",
			"net/minecraft/world/level/block/DoublePlantBlock",
			"net/minecraft/world/level/block/FlowerBedBlock",
			"net/minecraft/world/level/block/CropBlock",
			"net/minecraft/world/level/block/SaplingBlock",
			"net/minecraft/world/level/block/MushroomBlock",
			"net/minecraft/world/level/block/GrassBlock",
			"net/minecraft/world/level/block/BonemealableFeaturePlacerBlock",
			"net/minecraft/world/level/block/CrossCollisionBlock",
			"net/minecraft/world/level/block/FenceBlock",
			"net/minecraft/world/level/block/FenceGateBlock",
			"net/minecraft/world/level/block/IronBarsBlock",
			"net/minecraft/world/level/block/PipeBlock",
			"net/minecraft/world/level/block/MultifaceBlock",
			"net/minecraft/world/level/block/GrowingPlantBlock",
			"net/minecraft/world/level/block/GrowingPlantBodyBlock",
			"net/minecraft/world/level/block/GrowingPlantHeadBlock",
			"net/minecraft/world/level/block/LeavesBlock",
			"net/minecraft/world/level/block/TintedParticleLeavesBlock",
			"net/minecraft/world/level/block/UntintedParticleLeavesBlock",
			"net/minecraft/world/level/block/SignBlock",
			"net/minecraft/world/level/block/StandingSignBlock",
			"net/minecraft/world/level/block/WallSignBlock",
			"net/minecraft/world/level/block/CeilingHangingSignBlock",
			"net/minecraft/world/level/block/WallHangingSignBlock",
			"net/minecraft/world/level/block/SlabBlock",
			"net/minecraft/world/level/block/StairBlock",
			"net/minecraft/world/level/block/WallBlock",
			"net/minecraft/world/level/block/TrapDoorBlock",
			"net/minecraft/world/level/block/DoorBlock",
			"net/minecraft/world/level/block/ButtonBlock",
			"net/minecraft/world/level/block/PressurePlateBlock",
			"net/minecraft/world/level/block/CarpetBlock",
			"net/minecraft/world/level/block/TorchBlock",
			"net/minecraft/world/level/block/WallTorchBlock",
			"net/minecraft/world/level/block/VineBlock",
			"net/minecraft/world/level/block/WebBlock",
			"net/minecraft/world/level/block/WaterlilyBlock",
			"net/minecraft/world/level/block/FarmlandBlock",
			"net/minecraft/world/level/block/piston/PistonBaseBlock",
			"net/minecraft/world/level/block/CampfireBlock",
			"net/minecraft/world/level/block/LanternBlock",
			"net/minecraft/world/level/block/IceBlock",
			"net/minecraft/world/level/block/NyliumBlock",
			"net/minecraft/world/level/block/RootsBlock",
			"net/minecraft/world/level/block/FungusBlock",
			"net/minecraft/world/level/block/AmethystBlock",
			"net/minecraft/world/level/block/AmethystClusterBlock",
			"net/minecraft/world/level/block/BambooStalkBlock",
			"net/minecraft/world/level/block/BaseCoralPlantTypeBlock",
			"net/minecraft/world/level/block/BaseCoralWallFanBlock",
			"net/minecraft/world/level/block/BedBlock",
			"net/minecraft/world/level/block/StrawBedBlock",
			"net/minecraft/world/level/block/BellBlock",
			"net/minecraft/world/level/block/CakeBlock",
			"net/minecraft/world/level/block/CarvedPumpkinBlock",
			"net/minecraft/world/level/block/CocoaBlock",
			"net/minecraft/world/level/block/DispenserBlock",
			"net/minecraft/world/level/block/EndRodBlock",
			"net/minecraft/world/level/block/FlowerPotBlock",
			"net/minecraft/world/level/block/HugeMushroomBlock",
			"net/minecraft/world/level/block/LeafLitterBlock",
			"net/minecraft/world/level/block/ObserverBlock",
			"net/minecraft/world/level/block/PointedDripstoneBlock",
			"net/minecraft/world/level/block/SeaPickleBlock",
			"net/minecraft/world/level/block/ShelfBlock",
			"net/minecraft/world/level/block/ShelfMushroomBlock",
			"net/minecraft/world/level/block/SmallDripleafBlock",
			"net/minecraft/world/level/block/WaterloggedTransparentBlock"
		];
		ctx.regClass("net/minecraft/world/level/block/BonemealableBlock", { isInterface: true });
		for (var bsi = 0; bsi < blockSubclasses.length; bsi++) {
			ctx.regClass(blockSubclasses[bsi], { superName: "net/minecraft/world/level/block/Block", methods: { "<init>": blockSubInit } });
		}
		ctx.regClass("net/minecraft/world/level/block/LiquidBlock", {
			superName: "net/minecraft/world/level/block/Block",
			fields: { fluid: waterFluid },
			methods: { "<init>": blockSubInit, getFluid: function () { return this.fluid || waterFluid; } }
		});
		ctx.regClass("net/minecraft/world/level/block/BaseFireBlock", { superName: "net/minecraft/world/level/block/Block", methods: { "<init>": blockSubInit } });
		ctx.regClass("net/minecraft/world/level/block/FireBlock", {
			superName: "net/minecraft/world/level/block/BaseFireBlock",
			methods: { "<init>": blockSubInit, setFlammable: NOOP_FN, getIgniteOdds: function () { return 0; }, getBurnOdds: function () { return 0; } }
		});
		ctx.regClass("net/minecraft/world/level/block/entity/BaseContainerBlockEntity", { superName: "net/minecraft/world/level/block/entity/BlockEntity", methods: { "<init>": NOOP_FN } });
		ctx.regClass("net/minecraft/world/level/block/entity/RandomizableContainerBlockEntity", { superName: "net/minecraft/world/level/block/entity/BaseContainerBlockEntity", methods: { "<init>": NOOP_FN } });
		ctx.regClass("net/minecraft/world/level/block/entity/SignBlockEntity", { superName: "net/minecraft/world/level/block/entity/BlockEntity", methods: { "<init>": NOOP_FN } });
		ctx.regClass("net/minecraft/world/level/block/entity/HangingSignBlockEntity", { superName: "net/minecraft/world/level/block/entity/SignBlockEntity", methods: { "<init>": NOOP_FN } });
		ctx.regClass("net/minecraft/world/entity/projectile/Projectile", { superName: "net/minecraft/world/entity/Entity", methods: { "<init>": NOOP_FN } });
		ctx.regClass("net/minecraft/world/entity/projectile/throwableitemprojectile/ThrowableItemProjectile", { superName: "net/minecraft/world/entity/projectile/Projectile", methods: { "<init>": NOOP_FN } });
		ctx.regClass("net/minecraft/world/inventory/RecipeBookMenu", { superName: "net/minecraft/world/inventory/AbstractContainerMenu", methods: { "<init>": NOOP_FN } });
		ctx.regClass("net/minecraft/client/gui/screens/inventory/AbstractRecipeBookScreen", { superName: "net/minecraft/client/gui/screens/inventory/AbstractContainerScreen", methods: { "<init>": NOOP_FN } });
		ctx.regClass("net/minecraft/client/gui/screens/ConfirmScreen", { superName: "net/minecraft/client/gui/screens/Screen", methods: { "<init>": NOOP_FN } });
		ctx.regClass("net/minecraft/world/item/crafting/Recipe", { isInterface: true });
		ctx.regClass("net/minecraft/world/item/crafting/CustomRecipe", { interfaces: ["net/minecraft/world/item/crafting/Recipe"], methods: { "<init>": NOOP_FN } });
		ctx.regClass("net/minecraft/world/item/crafting/RecipeSerializer", { isInterface: true });
		ctx.regClass("net/minecraft/world/level/storage/loot/functions/LootItemFunction", { isInterface: true });
		ctx.regClass("net/minecraft/world/level/storage/loot/functions/LootItemConditionalFunction", { interfaces: ["net/minecraft/world/level/storage/loot/functions/LootItemFunction"], methods: { "<init>": NOOP_FN } });
		ctx.regClass("net/minecraft/core/dispenser/DispenseItemBehavior", { isInterface: true });
		ctx.regClass("net/minecraft/core/dispenser/DefaultDispenseItemBehavior", { interfaces: ["net/minecraft/core/dispenser/DispenseItemBehavior"], methods: { "<init>": NOOP_FN } });
		ctx.regClass("net/minecraft/core/dispenser/OptionalDispenseItemBehavior", { superName: "net/minecraft/core/dispenser/DefaultDispenseItemBehavior", methods: { "<init>": NOOP_FN } });
		ctx.regClass("net/minecraft/advancements/CriterionTrigger", { isInterface: true });
		ctx.regClass("net/minecraft/advancements/triggers/SimpleCriterionTrigger", { interfaces: ["net/minecraft/advancements/CriterionTrigger"], methods: { "<init>": NOOP_FN } });
		ctx.regClass("net/minecraft/world/level/levelgen/feature/Feature", { methods: { "<init>": function (c) { this._codec = c; } } });
		ctx.regClass("net/minecraft/world/level/saveddata/SavedData", { methods: { "<init>": NOOP_FN, setDirty: NOOP_FN } });
		ctx.regClass("net/minecraft/world/level/material/PushReaction", { superName: "java/lang/Enum" });
		ctx.setDynamicStaticFields("net/minecraft/world/level/material/PushReaction", function (prop) {
			return ctx.makeObj("net/minecraft/world/level/material/PushReaction", { _name: String(prop), _ordinal: 0 });
		});
		ctx.regClass("net/minecraft/world/level/biome/Biomes", {});
		ctx.setDynamicStaticFields("net/minecraft/world/level/biome/Biomes", function (prop) {
			return makeResourceKey("minecraft:worldgen/biome", "minecraft:" + String(prop).toLowerCase());
		});
		ctx.regClass("net/minecraft/core/UUIDUtil", {
			statics: { CODEC: { __cls: "com/mojang/serialization/Codec" }, STREAM_CODEC: { __cls: "net/minecraft/network/codec/StreamCodec" }, STRING_CODEC: { __cls: "com/mojang/serialization/Codec" }, LENIENT_CODEC: { __cls: "com/mojang/serialization/Codec" }, AUTHLIB_CODEC: { __cls: "com/mojang/serialization/Codec" } }
		});
		ctx.regClass("net/minecraft/core/GlobalPos", {
			statics: { CODEC: { __cls: "com/mojang/serialization/Codec" }, MAP_CODEC: { __cls: "com/mojang/serialization/MapCodec" }, STREAM_CODEC: { __cls: "net/minecraft/network/codec/StreamCodec" } },
			methods: {
				"<init>": function (dim, pos) { this._dim = dim; this._pos = pos; },
				dimension: function () { return this._dim || makeResourceKey("minecraft:dimension", "minecraft:overworld"); },
				pos: function () { return this._pos || makeBlockPos(0, 64, 0); }
			},
			staticMethods: { of: function (dim, pos) { return ctx.makeObj("net/minecraft/core/GlobalPos", { _dim: dim, _pos: pos }); } }
		});
		var fireBlock = ctx.makeObj("net/minecraft/world/level/block/FireBlock", { _id: "minecraft:fire" });
		ctx.regClass("net/minecraft/world/level/block/Blocks", {});
		ctx.setDynamicStaticFields("net/minecraft/world/level/block/Blocks", function (prop) {
			var p = String(prop);
			var cls = "net/minecraft/world/level/block/Block";
			if (p === "SUSPICIOUS_SAND" || p === "SUSPICIOUS_GRAVEL") { cls = "net/minecraft/world/level/block/BrushableBlock"; }
			else if (p === "TRAPPED_CHEST") { cls = "net/minecraft/world/level/block/TrappedChestBlock"; }
			else if (p === "ENDER_CHEST") { cls = "net/minecraft/world/level/block/EnderChestBlock"; }
			else if (p === "CHEST" || p.indexOf("_CHEST") >= 0) { cls = "net/minecraft/world/level/block/ChestBlock"; }
			else if (p === "BARREL") { cls = "net/minecraft/world/level/block/BarrelBlock"; }
			else if (p.indexOf("SHULKER_BOX") >= 0) { cls = "net/minecraft/world/level/block/ShulkerBoxBlock"; }
			return ctx.makeObj(cls, { _id: "minecraft:" + p.toLowerCase() });
		}, { AIR: airBlock, FIRE: fireBlock });
		ctx.regClass("net/minecraft/world/item/Items", {});
		ctx.setDynamicStaticFields("net/minecraft/world/item/Items", function (prop) {
			return ctx.makeObj("net/minecraft/world/item/Item", { _id: "minecraft:" + String(prop).toLowerCase() });
		}, { AIR: airItem });
		ctx.regClass("net/minecraft/world/level/material/MapColor", {});
		ctx.setDynamicStaticFields("net/minecraft/world/level/material/MapColor", function (prop) {
			return ctx.makeObj("net/minecraft/world/level/material/MapColor", { _name: String(prop), col: 0x7f7f7f });
		});
		ctx.regClass("net/minecraft/world/level/block/SoundType", {});
		ctx.setDynamicStaticFields("net/minecraft/world/level/block/SoundType", function (prop) {
			return ctx.makeObj("net/minecraft/world/level/block/SoundType", { _name: String(prop) });
		});
		var dyeColorSpec = [
			["WHITE", "white", 0, 0xf9fffe], ["ORANGE", "orange", 1, 0xf9801d], ["MAGENTA", "magenta", 2, 0xc74ebd], ["LIGHT_BLUE", "light_blue", 3, 0x3ab3da],
			["YELLOW", "yellow", 4, 0xfed83d], ["LIME", "lime", 5, 0x80c71f], ["PINK", "pink", 6, 0xf38baa], ["GRAY", "gray", 7, 0x474f52],
			["LIGHT_GRAY", "light_gray", 8, 0x9d9d97], ["CYAN", "cyan", 9, 0x169c9c], ["PURPLE", "purple", 10, 0x8932b8], ["BLUE", "blue", 11, 0x3c44aa],
			["BROWN", "brown", 12, 0x835432], ["GREEN", "green", 13, 0x5e7c16], ["RED", "red", 14, 0xb02e26], ["BLACK", "black", 15, 0x1d1d21]
		];
		var dyeColorStatics = {};
		var dyeColorList = [];
		ctx.regClass("net/minecraft/world/item/DyeColor", {
			superName: "java/lang/Enum",
			interfaces: ["net/minecraft/util/StringRepresentable"],
			statics: dyeColorStatics,
			methods: {
				getName: function () { return this._serName || "white"; },
				getSerializedName: function () { return this._serName || "white"; },
				getId: function () { return this._id | 0; },
				getTextureDiffuseColor: function () { return (0xff000000 | (this._rgb || 0xffffff)) | 0; },
				getTextColor: function () { return (this._rgb || 0xffffff) | 0; },
				getFireworkColor: function () { return (this._rgb || 0xffffff) | 0; },
				getMapColor: function () { return ctx.makeObj("net/minecraft/world/level/material/MapColor", { _name: this._name || "WHITE", col: this._rgb || 0xffffff }); },
				name: function () { return this._name || "WHITE"; },
				ordinal: function () { return this._ordinal | 0; },
				toString: function () { return this._serName || "white"; }
			},
			staticMethods: {
				values: function () { return makeObjectArray(rt, "Lnet/minecraft/world/item/DyeColor;", dyeColorList); },
				byId: function (i) { return dyeColorList[(toInt(i) & 15)] || dyeColorList[0]; },
				byName: function (s, def) {
					var want = toJsStr(s);
					for (var k = 0; k < dyeColorList.length; k++) { if (dyeColorList[k]._serName === want) { return dyeColorList[k]; } }
					return def || dyeColorList[0];
				},
				valueOf: function (s) {
					var want = toJsStr(s);
					return dyeColorStatics[want] || dyeColorList[0];
				}
			}
		});
		for (var dci = 0; dci < dyeColorSpec.length; dci++) {
			var dcObj = ctx.makeObj("net/minecraft/world/item/DyeColor", {
				_name: dyeColorSpec[dci][0], _enumName: dyeColorSpec[dci][0], _serName: dyeColorSpec[dci][1],
				_ordinal: dyeColorSpec[dci][2], _id: dyeColorSpec[dci][2], _rgb: dyeColorSpec[dci][3]
			});
			dyeColorStatics[dyeColorSpec[dci][0]] = dcObj;
			ctx.setStaticField("net/minecraft/world/item/DyeColor", dyeColorSpec[dci][0], dcObj);
			dyeColorList.push(dcObj);
		}
		var raritySpec = [
			["COMMON", "common", 0, "WHITE"],
			["UNCOMMON", "uncommon", 1, "YELLOW"],
			["RARE", "rare", 2, "AQUA"],
			["EPIC", "epic", 3, "LIGHT_PURPLE"]
		];
		var rarityStatics = {};
		var rarityList = [];
		ctx.regClass("net/minecraft/world/item/Rarity", {
			superName: "java/lang/Enum",
			interfaces: ["net/minecraft/util/StringRepresentable"],
			statics: rarityStatics,
			methods: {
				getSerializedName: function () { return this._serName || "common"; },
				color: function () {
					var cfDef = ctx.nativeDefs["net/minecraft/ChatFormatting"];
					return (cfDef && cfDef.statics && cfDef.statics[this._cfName || "WHITE"]) || null;
				},
				name: function () { return this._enumName || "COMMON"; },
				ordinal: function () { return this._ordinal | 0; },
				toString: function () { return this._enumName || "COMMON"; }
			},
			staticMethods: {
				values: function () { return makeObjectArray(rt, "Lnet/minecraft/world/item/Rarity;", rarityList); },
				valueOf: function (s) { return rarityStatics[toJsStr(s)] || rarityList[0]; }
			}
		});
		for (var ri = 0; ri < raritySpec.length; ri++) {
			var rObj = ctx.makeObj("net/minecraft/world/item/Rarity", {
				_enumName: raritySpec[ri][0], _serName: raritySpec[ri][1],
				_ordinal: raritySpec[ri][2], _cfName: raritySpec[ri][3]
			});
			rarityStatics[raritySpec[ri][0]] = rObj;
			ctx.setStaticField("net/minecraft/world/item/Rarity", raritySpec[ri][0], rObj);
			rarityList.push(rObj);
		}
		var ccFieldNames = ["white", "orange", "magenta", "lightBlue", "yellow", "lime", "pink", "gray", "lightGray", "cyan", "purple", "blue", "brown", "green", "red", "black"];
		function makeColorCollection(vals) {
			var props = { _vals: vals };
			for (var ci = 0; ci < ccFieldNames.length; ci++) { props[ccFieldNames[ci]] = vals[ci]; }
			return ctx.makeObj("net/minecraft/world/level/block/ColorCollection", props);
		}
		var ccMethods = {
			get: function (dye) {
				var idx = dye && typeof dye._ordinal === "number" ? (dye._ordinal | 0) : 0;
				return this._vals ? this._vals[idx & 15] : null;
			},
			map: function (fn) {
				var out = new Array(16);
				for (var ci = 0; ci < 16; ci++) {
					var v = this._vals ? this._vals[ci] : null;
					out[ci] = fn ? invokeJavaCallback(rt, fn, "apply", "(Ljava/lang/Object;)Ljava/lang/Object;", [v]) : v;
				}
				return makeColorCollection(out);
			},
			forEach: function (fn) {
				if (!fn) { return; }
				for (var ci = 0; ci < 16; ci++) {
					invokeJavaCallback(rt, fn, "accept", "(Ljava/lang/Object;)V", [this._vals ? this._vals[ci] : null]);
				}
			},
			values: function () { return makeJavaList(ctx, this._vals ? this._vals.slice() : []); },
			iterator: function () { return makeJavaList(ctx, this._vals ? this._vals.slice() : []).iterator(); }
		};
		for (var cmi = 0; cmi < ccFieldNames.length; cmi++) {
			(function (idx, fnName) {
				ccMethods[fnName] = function () { return this._vals ? this._vals[idx] : null; };
			})(cmi, ccFieldNames[cmi]);
		}
		ctx.regClass("net/minecraft/world/level/block/ColorCollection", {
			interfaces: ["java/lang/Iterable"],
			methods: ccMethods,
			staticMethods: {
				create: function (arg) {
					var vals = new Array(16);
					var isFn = arg && typeof arg === "object" && (arg.__samMethodMap ||
						(rt && typeof rt.isInstanceOf === "function" && rt.isInstanceOf(arg, "java/util/function/Function")));
					for (var ci = 0; ci < 16; ci++) {
						vals[ci] = isFn ? invokeJavaCallback(rt, arg, "apply", "(Ljava/lang/Object;)Ljava/lang/Object;", [dyeColorList[ci]]) : arg;
					}
					return makeColorCollection(vals);
				},
				prefixWithColor: function (cc) {
					var out = new Array(16);
					for (var ci = 0; ci < 16; ci++) {
						var base = cc && cc._vals ? javaToString(rt, cc._vals[ci]) : "";
						out[ci] = dyeColorSpec[ci][1] + "_" + base;
					}
					return makeColorCollection(out);
				}
			}
		});
		// VillagerType (MC 26.3 package), Sprite Material, FluidModel$Unbaked, LateBoundIdMapper & ItemModels
		var villagerTypeByBiome = (rt && typeof rt.newInstance === "function")
			? rt.newInstance("java/util/HashMap", [])
			: ctx.makeObj("java/util/HashMap", { _entries: [] });
		var villagerTypeSeed = { BY_BIOME: villagerTypeByBiome };
		var vtNames = ["DESERT", "JUNGLE", "PLAINS", "SAVANNA", "SNOW", "SWAMP", "TAIGA"];
		for (var vti = 0; vti < vtNames.length; vti++) {
			villagerTypeSeed[vtNames[vti]] = makeResourceKey("minecraft:villager_type", "minecraft:" + vtNames[vti].toLowerCase());
		}
		ctx.regClass("net/minecraft/world/entity/npc/villager/VillagerType", {
			staticMethods: {
				byBiome: function (holder) { return villagerTypeSeed.PLAINS; }
			}
		});
		ctx.setDynamicStaticFields("net/minecraft/world/entity/npc/villager/VillagerType", function (prop) {
			return makeResourceKey("minecraft:villager_type", "minecraft:" + String(prop).toLowerCase());
		}, villagerTypeSeed);
		ctx.regAlias("net/minecraft/world/entity/npc/VillagerType", "net/minecraft/world/entity/npc/villager/VillagerType");
		ctx.regClass("net/minecraft/client/resources/model/sprite/Material", {
			methods: {
				"<init>": function (a, b) { this._atlas = b ? a : parseIdentifier("minecraft:textures/atlas/blocks.png"); this._sprite = b || a; },
				sprite: function () { return this._sprite || parseIdentifier("minecraft:missingno"); },
				atlasLocation: function () { return this._atlas || parseIdentifier("minecraft:textures/atlas/blocks.png"); }
			}
		});
		ctx.regClass("net/minecraft/client/renderer/block/FluidModel$Unbaked", {
			methods: { "<init>": function (still, flow, overlay, tint) { this._still = still; this._flow = flow; this._overlay = overlay; this._tint = tint; } }
		});
		ctx.regClass("net/minecraft/util/ExtraCodecs$LateBoundIdMapper", {
			methods: {
				"<init>": function () { this._map = {}; },
				put: function (k, v) { if (!this._map) { this._map = {}; } this._map[javaToString(rt, k)] = v; return this; },
				codec: function () { return { __cls: "com/mojang/serialization/Codec" }; }
			}
		});
		ctx.regClass("net/minecraft/client/renderer/item/ItemModels", {
			statics: { ID_MAPPER: ctx.makeObj("net/minecraft/util/ExtraCodecs$LateBoundIdMapper", { _map: {} }) }
		});
		ctx.regClass("net/minecraft/client/renderer/item/properties/conditional/ConditionalItemModelProperties", {
			statics: { ID_MAPPER: ctx.makeObj("net/minecraft/util/ExtraCodecs$LateBoundIdMapper", { _map: {} }) }
		});
		ctx.regClass("net/minecraft/world/level/levelgen/WorldOptions", {
			methods: {
				seed: function () { return makeLong(ctx, 0); },
				generateStructures: function () { return true; },
				generateBonusChest: function () { return false; }
			}
		});
		ctx.regClass("net/minecraft/world/level/levelgen/WorldDimensions", {
			methods: {
				dimensions: function () { return ctx.makeObj("net/minecraft/core/DefaultedMappedRegistry", { _regName: "LEVEL_STEM", _map: ctx.makeObj("java/util/LinkedHashMap", { _entries: [] }) }); }
			}
		});
		ctx.regClass("net/minecraft/world/level/levelgen/WorldGenSettings", {
			methods: {
				options: function () { return ctx.makeObj("net/minecraft/world/level/levelgen/WorldOptions", {}); },
				dimensions: function () { return ctx.makeObj("net/minecraft/world/level/levelgen/WorldDimensions", {}); }
			}
		});
		function makeBlockItemId(blockId, itemId) {
			var bId = blockId || parseIdentifier("minecraft:air");
			var iId = itemId || bId;
			return ctx.makeObj("net/minecraft/references/BlockItemId", {
				_id: bId,
				_blockKey: makeResourceKey("minecraft:block", bId),
				_itemKey: makeResourceKey("minecraft:item", iId)
			});
		}
		ctx.regClass("net/minecraft/references/BlockItemId", {
			methods: {
				"<init>": function (a, b) {
					this._id = a || parseIdentifier("minecraft:air");
					this._blockKey = (a && a.__cls === "net/minecraft/resources/ResourceKey") ? a : makeResourceKey("minecraft:block", this._id);
					this._itemKey = (b && b.__cls === "net/minecraft/resources/ResourceKey") ? b : makeResourceKey("minecraft:item", b || this._id);
				},
				identifier: function () { return this._id || parseIdentifier("minecraft:air"); },
				location: function () { return this.identifier(); },
				block: function () { return this._blockKey || makeResourceKey("minecraft:block", this._id || parseIdentifier("minecraft:air")); },
				item: function () { return this._itemKey || makeResourceKey("minecraft:item", this._id || parseIdentifier("minecraft:air")); }
			},
			staticMethods: {
				of: function (a, b) { return makeBlockItemId(a, b); },
				create: function (a, b) { return makeBlockItemId(a, b); }
			}
		});
		ctx.regClass("net/minecraft/world/phys/shapes/VoxelShape", {
			methods: {
				isEmpty: function () { return false; },
				bounds: function () { return ctx.makeObj("net/minecraft/world/phys/AABB", { minX: 0, minY: 0, minZ: 0, maxX: 1, maxY: 1, maxZ: 1 }); },
				move: RET_THIS,
				optimize: RET_THIS
			}
		});
		var emptyShape = ctx.makeObj("net/minecraft/world/phys/shapes/VoxelShape", {});
		ctx.regClass("net/minecraft/world/phys/shapes/BooleanOp", { isInterface: true });
		ctx.setDynamicStaticFields("net/minecraft/world/phys/shapes/BooleanOp", function (prop) {
			return ctx.makeObj("net/minecraft/world/phys/shapes/BooleanOp", { _name: String(prop), apply: function (a, b) { return !!(a || b); } });
		});
		ctx.regClass("net/minecraft/world/phys/shapes/Shapes", {
			staticMethods: {
				empty: function () { return emptyShape; }, block: function () { return emptyShape; },
				box: function () { return emptyShape; }, or: function () { return emptyShape; },
				join: function () { return emptyShape; }, joinUnoptimized: function () { return emptyShape; },
				joinIsNotEmpty: function () { return false; }, create: function () { return emptyShape; }
			}
		});
		ctx.regClass("net/minecraft/world/level/block/SimpleWaterloggedBlock", { isInterface: true });
		ctx.regClass("net/minecraft/world/level/block/state/properties/DoubleBlockHalf", {
			superName: "java/lang/Enum",
			statics: {
				UPPER: ctx.makeObj("net/minecraft/world/level/block/state/properties/DoubleBlockHalf", { _name: "UPPER", _ordinal: 0 }),
				LOWER: ctx.makeObj("net/minecraft/world/level/block/state/properties/DoubleBlockHalf", { _name: "LOWER", _ordinal: 1 })
			}
		});
		ctx.regClass("net/minecraft/world/entity/ai/village/poi/PoiType", { methods: { "<init>": NOOP_FN } });
		ctx.regClass("net/minecraft/util/StringUtil", {
			staticMethods: {
				isNullOrEmpty: function (s) { return (s == null || toJsStr(s).length === 0) ? 1 : 0; },
				"isNullOrEmpty(Ljava/lang/String;)Z": function (s) { return s == null || toJsStr(s).length === 0; },
				isBlank: function (s) { return (s == null || toJsStr(s).trim().length === 0) ? 1 : 0; },
				"isBlank(Ljava/lang/String;)Z": function (s) { return s == null || toJsStr(s).trim().length === 0; },
				stripColor: function (s) { return toJsStr(s).replace(/§./g, ""); },
				truncateStringIfNecessary: function (s, max) { var t = toJsStr(s); return t.length > toInt(max) ? t.slice(0, toInt(max)) : t; }
			}
		});
		function makeToolMat(dur, spd, dmg, ench) {
			return ctx.makeObj("net/minecraft/world/item/ToolMaterial", {
				_dur: dur | 0, _spd: Math.fround(spd), _dmg: Math.fround(dmg), _ench: ench | 0,
				_incorrect: ctx.makeObj("net/minecraft/tags/TagKey", { _reg: makeResourceKey("minecraft:root", "minecraft:block"), _id: parseIdentifier("minecraft:incorrect_for_wooden_tool") }),
				_repair: ctx.makeObj("net/minecraft/tags/TagKey", { _reg: makeResourceKey("minecraft:root", "minecraft:item"), _id: parseIdentifier("minecraft:planks") })
			});
		}
		ctx.regClass("net/minecraft/world/item/ToolMaterial", {
			statics: {
				WOOD: makeToolMat(59, 2.0, 0.0, 15),
				STONE: makeToolMat(131, 4.0, 1.0, 5),
				COPPER: makeToolMat(190, 5.0, 1.5, 13),
				IRON: makeToolMat(250, 6.0, 2.0, 14),
				DIAMOND: makeToolMat(1561, 8.0, 3.0, 10),
				GOLD: makeToolMat(32, 12.0, 0.0, 22),
				NETHERITE: makeToolMat(2031, 9.0, 4.0, 15)
			},
			methods: {
				"<init>": function (inc, dur, spd, dmg, ench, rep) {
					this._incorrect = inc; this._dur = toInt(dur); this._spd = Math.fround(toNum(spd));
					this._dmg = Math.fround(toNum(dmg)); this._ench = toInt(ench); this._repair = rep;
				},
				durability: function () { return this._dur | 0; },
				"durability()I": function () { return this._dur | 0; },
				speed: function () { return this._spd || 2.0; },
				attackDamageBonus: function () { return this._dmg || 0.0; },
				enchantmentValue: function () { return this._ench | 0; },
				incorrectBlocksForDrops: function () { return this._incorrect || ctx.makeObj("net/minecraft/tags/TagKey", { _reg: makeResourceKey("minecraft:root", "minecraft:block"), _id: parseIdentifier("minecraft:incorrect_for_wooden_tool") }); },
				repairItems: function () { return this._repair || ctx.makeObj("net/minecraft/tags/TagKey", { _reg: makeResourceKey("minecraft:root", "minecraft:item"), _id: parseIdentifier("minecraft:planks") }); },
				applyCommonProperties: function (p) { return p; },
				applyToolProperties: function (p) { return p; },
				applySwordProperties: function (p) { return p; }
			}
		});
		ctx.regClass("net/minecraft/stats/Stat", { methods: { getValue: function () { return this._val || null; } } });
		ctx.regClass("net/minecraft/stats/StatFormatter", { isInterface: true });
		ctx.setDynamicStaticFields("net/minecraft/stats/StatFormatter", function (prop) {
			return ctx.makeObj("net/minecraft/stats/StatFormatter", { _name: String(prop), format: function (v) { return String(v | 0); } });
		});
		ctx.regClass("net/minecraft/stats/StatType", {
			methods: {
				get: function (v, fmt) { return ctx.makeObj("net/minecraft/stats/Stat", { _val: v, _fmt: fmt }); }
			}
		});
		ctx.regClass("net/minecraft/stats/Stats", {});
		ctx.setDynamicStaticFields("net/minecraft/stats/Stats", function (prop) {
			return ctx.makeObj("net/minecraft/stats/StatType", { _name: String(prop) });
		});
		ctx.regClass("net/minecraft/client/renderer/entity/EntityRenderers", { staticMethods: { register: NOOP_FN } });
		ctx.regClass("net/minecraft/client/renderer/blockentity/BlockEntityRenderers", { staticMethods: { register: NOOP_FN } });
		var itemPropsChain = function () { return this; };
		ctx.regClass("net/minecraft/world/item/Item$Properties", {
			methods: {
				"<init>": NOOP_FN,
				stacksTo: itemPropsChain, durability: itemPropsChain, craftRemainder: itemPropsChain,
				rarity: itemPropsChain, fireResistant: itemPropsChain, food: itemPropsChain,
				component: itemPropsChain, setId: itemPropsChain, useBlockDescriptionPrefix: itemPropsChain,
				useItemDescriptionPrefix: itemPropsChain, attributes: itemPropsChain, jukeboxPlayable: itemPropsChain
			}
		});
		ctx.regClass("net/minecraft/world/item/BlockItem", {
			superName: "net/minecraft/world/item/Item",
			methods: { "<init>": function (b, p) { this._block = b; this._props = p; }, getBlock: function () { return this._block || airBlock; } }
		});
		var blockItemSubclasses = [
			"net/minecraft/world/item/DoubleHighBlockItem",
			"net/minecraft/world/item/PlaceOnWaterBlockItem",
			"net/minecraft/world/item/StandingAndWallBlockItem",
			"net/minecraft/world/item/SignItem",
			"net/minecraft/world/item/HangingSignItem"
		];
		for (var bisi = 0; bisi < blockItemSubclasses.length; bisi++) {
			ctx.regClass(blockItemSubclasses[bisi], {
				superName: "net/minecraft/world/item/BlockItem",
				methods: { "<init>": function (b, p) { this._block = b; this._props = p; } }
			});
		}
		var itemSubclasses = [
			"net/minecraft/world/item/BoatItem",
			"net/minecraft/world/item/BoneMealItem",
			"net/minecraft/world/item/FireChargeItem",
			"net/minecraft/world/item/FlintAndSteelItem",
			"net/minecraft/world/item/LeadItem",
			"net/minecraft/world/item/ShearsItem",
			"net/minecraft/world/item/TridentItem"
		];
		for (var isi = 0; isi < itemSubclasses.length; isi++) {
			ctx.regClass(itemSubclasses[isi], {
				superName: "net/minecraft/world/item/Item",
				methods: { "<init>": NOOP_FN }
			});
		}
		ctx.regClass("net/minecraft/world/item/DispensibleContainerItem", { isInterface: true });
		ctx.regClass("net/minecraft/world/item/ProjectileItem", { isInterface: true });
		ctx.regClass("net/minecraft/world/item/BucketItem", {
			superName: "net/minecraft/world/item/Item",
			fields: { content: emptyFluid },
			methods: { getContent: function () { return this.content || emptyFluid; } }
		});
		ctx.regClass("net/minecraft/sounds/SoundEvent", {
			methods: { location: function () { return this._id || parseIdentifier("minecraft:empty"); } },
			staticMethods: {
				createVariableRangeEvent: function (id) { return ctx.makeObj("net/minecraft/sounds/SoundEvent", { _id: id }); },
				createFixedRangeEvent: function (id) { return ctx.makeObj("net/minecraft/sounds/SoundEvent", { _id: id }); }
			}
		});
		ctx.regClass("net/minecraft/sounds/SoundEvents", {});
		ctx.setDynamicStaticFields("net/minecraft/sounds/SoundEvents", function (prop) {
			return ctx.makeObj("net/minecraft/sounds/SoundEvent", { _id: parseIdentifier("minecraft:" + String(prop).toLowerCase()) });
		});
		var meCatNames = ["BENEFICIAL", "HARMFUL", "NEUTRAL"];
		var meCatStatics = {};
		ctx.regClass("net/minecraft/world/effect/MobEffectCategory", { superName: "java/lang/Enum", statics: meCatStatics });
		for (var mci2 = 0; mci2 < meCatNames.length; mci2++) {
			var mco2 = ctx.makeObj("net/minecraft/world/effect/MobEffectCategory", { _enumName: meCatNames[mci2], _ordinal: mci2 });
			meCatStatics[meCatNames[mci2]] = mco2;
			ctx.setStaticField("net/minecraft/world/effect/MobEffectCategory", meCatNames[mci2], mco2);
		}
		ctx.regClass("net/minecraft/world/effect/MobEffect", {
			methods: {
				"<init>": function (cat, col) { this._cat = cat; this._color = toInt(col); },
				getCategory: function () { return this._cat || meCatStatics.NEUTRAL; },
				getColor: function () { return this._color | 0; },
				addAttributeModifier: RET_THIS
			}
		});
		ctx.regClass("net/minecraft/world/effect/MobEffectInstance", {
			methods: {
				"<init>": function (eff, dur, amp) { this._effect = eff; this._duration = toInt(dur); this._amp = toInt(amp); },
				getEffect: function () { return this._effect; },
				getDuration: function () { return this._duration | 0; },
				getAmplifier: function () { return this._amp | 0; },
				isInfiniteDuration: function () { return (this._duration | 0) === -1; }
			}
		});
		ctx.regClass("net/minecraft/world/effect/MobEffects", {});
		ctx.setDynamicStaticFields("net/minecraft/world/effect/MobEffects", function (prop) {
			var eff = ctx.makeObj("net/minecraft/world/effect/MobEffect", { _cat: meCatStatics.BENEFICIAL, _color: 0xffffff });
			return ctx.makeObj("net/minecraft/core/Holder$Reference", { _val: eff, _key: makeResourceKey("minecraft:mob_effect", "minecraft:" + String(prop).toLowerCase()) });
		});
		ctx.regClass("net/minecraft/core/component/DataComponentType", {
			isInterface: true,
			staticMethods: {
				builder: function () { return ctx.makeObj("net/minecraft/core/component/DataComponentType$Builder", {}); }
			}
		});
		ctx.regClass("net/minecraft/core/component/DataComponentType$Builder", {
			methods: {
				persistent: RET_THIS, networkSynchronized: RET_THIS, cacheEncoding: RET_THIS,
				build: function () { return ctx.makeObj("net/minecraft/core/component/DataComponentType", {}); }
			}
		});
		ctx.regClass("net/minecraft/core/component/DataComponentMap", {
			isInterface: true,
			statics: { EMPTY: ctx.makeObj("net/minecraft/core/component/DataComponentMap", {}) },
			methods: { get: RET_NULL, getOrDefault: function (_t, d) { return d; }, has: function () { return false; }, isEmpty: function () { return true; } }
		});
		ctx.regClass("net/minecraft/core/component/PatchedDataComponentMap", {
			interfaces: ["net/minecraft/core/component/DataComponentMap"],
			methods: {
				"<init>": NOOP_FN,
				get: RET_NULL, set: RET_NULL, remove: RET_NULL, has: function () { return false; }
			}
		});
		ctx.regClass("net/minecraft/core/component/DataComponents", {});
		ctx.setDynamicStaticFields("net/minecraft/core/component/DataComponents", function (prop) {
			return ctx.makeObj("net/minecraft/core/component/DataComponentType", { _name: String(prop).toLowerCase() });
		});
		ctx.regClass("net/minecraft/world/entity/EntityType$Builder", {
			methods: {
				sized: RET_THIS, clientTrackingRange: RET_THIS, updateInterval: RET_THIS,
				fireImmune: RET_THIS, noSummon: RET_THIS, noSave: RET_THIS,
				eyeHeight: RET_THIS, build: function (rk) { return ctx.makeObj("net/minecraft/world/entity/EntityType", { _key: rk }); }
			},
			staticMethods: {
				of: function () { return ctx.makeObj("net/minecraft/world/entity/EntityType$Builder", {}); },
				createNothing: function () { return ctx.makeObj("net/minecraft/world/entity/EntityType$Builder", {}); }
			}
		});
		ctx.regClass("net/minecraft/world/entity/EntityType", {
			methods: { toShortString: function () { return "entity"; } }
		});
		ctx.regClass("net/minecraft/world/level/block/entity/BlockEntityType$Builder", {
			methods: { build: function () { return ctx.makeObj("net/minecraft/world/level/block/entity/BlockEntityType", {}); } },
			staticMethods: { of: function () { return ctx.makeObj("net/minecraft/world/level/block/entity/BlockEntityType$Builder", {}); } }
		});
		ctx.regClass("net/minecraft/world/level/block/entity/BlockEntityType", {});
		ctx.regClass("net/minecraft/world/level/block/entity/BlockEntityTypes", {});
		ctx.setDynamicStaticFields("net/minecraft/world/level/block/entity/BlockEntityTypes", function (prop) {
			return ctx.makeObj("net/minecraft/world/level/block/entity/BlockEntityType", { _name: String(prop).toLowerCase() });
		});
		ctx.regClass("net/minecraft/world/item/CreativeModeTab$Output", { isInterface: true, methods: { accept: NOOP_FN, acceptAll: NOOP_FN } });
		ctx.regClass("net/minecraft/world/item/CreativeModeTab$DisplayItemsGenerator", { isInterface: true });
		ctx.regClass("net/minecraft/world/item/CreativeModeTab$Builder", {
			methods: {
				title: RET_THIS, icon: RET_THIS, displayItems: RET_THIS,
				alignedRight: RET_THIS, hideTitle: RET_THIS, noScrollBar: RET_THIS,
				backgroundTexture: RET_THIS,
				build: function () { return ctx.makeObj("net/minecraft/world/item/CreativeModeTab", {}); }
			}
		});
		ctx.regClass("net/minecraft/world/item/CreativeModeTab", {
			staticMethods: { builder: function () { return ctx.makeObj("net/minecraft/world/item/CreativeModeTab$Builder", {}); } }
		});
		ctx.regClass("net/minecraft/world/item/CreativeModeTabs", {});
		ctx.setDynamicStaticFields("net/minecraft/world/item/CreativeModeTabs", function (prop) {
			return makeResourceKey("minecraft:creative_mode_tab", "minecraft:" + String(prop).toLowerCase());
		});
		ctx.regClass("net/minecraft/world/level/gamerules/GameRuleCategory", {
			methods: { "<init>": NOOP_FN },
			staticMethods: { register: function (id) { return ctx.makeObj("net/minecraft/world/level/gamerules/GameRuleCategory", { _id: id }); } }
		});
		ctx.setDynamicStaticFields("net/minecraft/world/level/gamerules/GameRuleCategory", function (prop) {
			return ctx.makeObj("net/minecraft/world/level/gamerules/GameRuleCategory", { _name: String(prop) });
		});
		ctx.regClass("net/minecraft/world/level/gamerules/GameRule", { methods: { defaultValue: function () { return false; } } });
		ctx.regClass("net/minecraft/world/level/gamerules/GameRules", {
			methods: { get: function () { return false; }, getBoolean: function () { return false; }, getInt: function () { return 0; } }
		});
		ctx.setDynamicStaticFields("net/minecraft/world/level/gamerules/GameRules", function (prop) {
			return ctx.makeObj("net/minecraft/world/level/gamerules/GameRule", { _name: String(prop) });
		});
		ctx.regClass("net/minecraft/TracingExecutor", {
			interfaces: ["java/util/concurrent/Executor"],
			methods: {
				execute: function (r) { if (r) { try { invokeJavaCallback(rt, r, "run", "()V", []); } catch (e) {} } },
				forName: RET_THIS,
				service: function () { return ctx.makeObj("java/util/concurrent/ThreadPoolExecutor", {}); }
			}
		});
		var tracingExec = ctx.makeObj("net/minecraft/TracingExecutor", {});
		var osPlatNames = ["LINUX", "SOLARIS", "WINDOWS", "OSX", "UNKNOWN"];
		var osPlatStatics = {};
		ctx.regClass("net/minecraft/util/Util$OS", { superName: "java/lang/Enum", statics: osPlatStatics, methods: { openUri: NOOP_FN, openFile: NOOP_FN } });
		for (var opi = 0; opi < osPlatNames.length; opi++) {
			var opo = ctx.makeObj("net/minecraft/util/Util$OS", { _enumName: osPlatNames[opi], _ordinal: opi });
			osPlatStatics[osPlatNames[opi]] = opo;
			ctx.setStaticField("net/minecraft/util/Util$OS", osPlatNames[opi], opo);
		}
		ctx.regClass("net/minecraft/util/Util", {
			statics: { NIL_UUID: ctx.nativeDefs["java/util/UUID"].staticMethods.fromString("00000000-0000-0000-0000-000000000000") },
			staticMethods: {
				make: function (a, b) {
					if (arguments.length === 1) { return invokeJavaCallback(rt, a, "get", "()Ljava/lang/Object;", []); }
					if (b) { invokeJavaCallback(rt, b, "accept", "(Ljava/lang/Object;)V", [a]); }
					return a;
				},
				getMillis: function () { return makeLong(ctx, Date.now()); },
				getNanos: function () { return makeLong(ctx, Date.now() * 1000000); },
				backgroundExecutor: function () { return tracingExec; },
				ioPool: function () { return tracingExec; },
				nonCriticalIoPool: function () { return tracingExec; },
				getPlatform: function () { return osPlatStatics.LINUX; },
				memoize: function (fn) { return fn; },
				makeDescriptionId: function (type, id) { return toJsStr(type) + "." + (id ? (id.getNamespace() + "." + id.getPath()) : "unknown"); }
			}
		});
		var oobNames = ["ZERO", "WRAP", "CLAMP"];
		var oobStatics = {};
		ctx.regClass("net/minecraft/util/ByIdMap$OutOfBoundsStrategy", { superName: "java/lang/Enum", statics: oobStatics });
		for (var oobi = 0; oobi < oobNames.length; oobi++) {
			var oobo = ctx.makeObj("net/minecraft/util/ByIdMap$OutOfBoundsStrategy", { _enumName: oobNames[oobi], _ordinal: oobi });
			oobStatics[oobNames[oobi]] = oobo;
			ctx.setStaticField("net/minecraft/util/ByIdMap$OutOfBoundsStrategy", oobNames[oobi], oobo);
		}
		ctx.regClass("net/minecraft/util/ByIdMap", {
			staticMethods: {
				continuous: function (_keyFn, vals) {
					var arr = unwrapArray(vals) || [];
					var fn = function (i) { return arr.length ? arr[Math.max(0, Math.min(arr.length - 1, toInt(i)))] : null; };
					return { __cls: "java/util/function/IntFunction", __interfaces: ["java/util/function/IntFunction"], apply: fn, "apply(I)Ljava/lang/Object;": fn };
				},
				sparse: function (_keyFn, vals, fallback) {
					var arr = unwrapArray(vals) || [];
					var fn = function (i) { return arr[toInt(i)] || fallback || null; };
					return { __cls: "java/util/function/IntFunction", __interfaces: ["java/util/function/IntFunction"], apply: fn, "apply(I)Ljava/lang/Object;": fn };
				}
			}
		});
		var extraCodecObj = { __cls: "com/mojang/serialization/Codec" };
		ctx.regClass("net/minecraft/util/ExtraCodecs", {
			staticMethods: {
				intRange: function () { return extraCodecObj; }, floatRange: function () { return extraCodecObj; },
				nonEmptyList: function () { return extraCodecObj; }, compactListCodec: function () { return extraCodecObj; },
				idResolverCodec: function () { return extraCodecObj; }, stringResolverCodec: function () { return extraCodecObj; },
				orCompressed: function () { return extraCodecObj; }, catchDecoderException: function () { return extraCodecObj; },
				withAlternative: function () { return extraCodecObj; }, lazyInitializedCodec: function () { return extraCodecObj; },
				strictOptionalField: function () { return { __cls: "com/mojang/serialization/MapCodec" }; },
				lateBoundIdMapper: function () { return ctx.makeObj("net/minecraft/util/ExtraCodecs$LateBoundIdMapper", {}); }
			}
		});
		ctx.setDynamicStaticFields("net/minecraft/util/ExtraCodecs", function () { return extraCodecObj; });
		ctx.regClass("net/minecraft/util/RandomSource", {
			isInterface: true,
			methods: {
				nextInt: function (b) { return arguments.length >= 1 ? Math.floor(Math.random() * Math.max(1, toInt(b))) : ((Math.random() * 0x7fffffff) | 0); },
				nextFloat: function () { return Math.fround(Math.random()); },
				nextDouble: function () { return Math.random(); },
				nextBoolean: function () { return Math.random() >= 0.5; },
				nextLong: function () { return makeLong(ctx, Math.floor(Math.random() * 0x7fffffff)); },
				nextGaussian: function () { return 0; }
			},
			staticMethods: {
				create: function () { return ctx.makeObj("net/minecraft/util/RandomSource", {}); },
				createThreadSafe: function () { return ctx.makeObj("net/minecraft/util/RandomSource", {}); },
				createNewThreadLocalInstance: function () { return ctx.makeObj("net/minecraft/util/RandomSource", {}); }
			}
		});
		ctx.regClass("net/minecraft/resources/FileToIdConverter", {
			methods: {
				"<init>": function (p, e) { this._prefix = toJsStr(p); this._ext = toJsStr(e); },
				listMatchingResources: function () { return ctx.makeObj("java/util/HashMap", { _entries: [] }); },
				listMatchingResourceStacks: function () { return ctx.makeObj("java/util/HashMap", { _entries: [] }); }
			},
			staticMethods: {
				json: function (p) { return ctx.makeObj("net/minecraft/resources/FileToIdConverter", { _prefix: toJsStr(p), _ext: ".json" }); },
				registry: function (rk) { return ctx.makeObj("net/minecraft/resources/FileToIdConverter", { _prefix: rk && rk._id ? rk._id.getPath() : "", _ext: ".json" }); }
			}
		});
		ctx.regClass("net/minecraft/server/packs/resources/SimpleJsonResourceReloadListener", { methods: { "<init>": NOOP_FN } });
		ctx.regClass("net/minecraft/server/packs/resources/PreparableReloadListener$StateKey", { methods: { "<init>": NOOP_FN } });
		ctx.regClass("net/minecraft/client/gui/components/toasts/SystemToast$SystemToastId", { methods: { "<init>": NOOP_FN } });
		ctx.regClass("net/minecraft/advancements/predicates/MinMaxBounds$Ints", {
			statics: { ANY: ctx.makeObj("net/minecraft/advancements/predicates/MinMaxBounds$Ints", {}) },
			methods: { matches: function () { return true; } },
			staticMethods: {
				exactly: function () { return ctx.makeObj("net/minecraft/advancements/predicates/MinMaxBounds$Ints", {}); },
				between: function () { return ctx.makeObj("net/minecraft/advancements/predicates/MinMaxBounds$Ints", {}); },
				atLeast: function () { return ctx.makeObj("net/minecraft/advancements/predicates/MinMaxBounds$Ints", {}); },
				atMost: function () { return ctx.makeObj("net/minecraft/advancements/predicates/MinMaxBounds$Ints", {}); }
			}
		});
		ctx.regClass("net/minecraft/client/color/block/BlockTintSource", { isInterface: true });
		ctx.regClass("net/minecraft/client/color/block/BlockTintSources", {
			staticMethods: {
				constant: function () { return ctx.makeObj("net/minecraft/client/color/block/BlockTintSource", {}); },
				grass: function () { return ctx.makeObj("net/minecraft/client/color/block/BlockTintSource", {}); },
				foliage: function () { return ctx.makeObj("net/minecraft/client/color/block/BlockTintSource", {}); },
				water: function () { return ctx.makeObj("net/minecraft/client/color/block/BlockTintSource", {}); }
			}
		});
		ctx.regClass("net/minecraft/world/item/context/BlockPlaceContext", {
			methods: {
				getLevel: function () { return getLevelInstance(ctx); },
				getPlayer: function () { return getPlayerInstance(ctx); },
				getClickedPos: function () { return makeBlockPos(0, 64, 0); }
			}
		});

		var handStatics = {};
		ctx.regClass("net/minecraft/world/InteractionHand", { superName: "java/lang/Enum", statics: handStatics });
		handStatics.MAIN_HAND = ctx.makeObj("net/minecraft/world/InteractionHand", { _enumName: "MAIN_HAND", _ordinal: 0 });
		handStatics.OFF_HAND = ctx.makeObj("net/minecraft/world/InteractionHand", { _enumName: "OFF_HAND", _ordinal: 1 });
		ctx.setStaticField("net/minecraft/world/InteractionHand", "MAIN_HAND", handStatics.MAIN_HAND);
		ctx.setStaticField("net/minecraft/world/InteractionHand", "OFF_HAND", handStatics.OFF_HAND);
		ctx.regClass("net/minecraft/world/InteractionResult", {});
		ctx.regClass("net/minecraft/world/damagesource/DamageSource", {
			methods: { getMsgId: function () { return this._msgId || "generic"; } }
		});
		ctx.regClass("net/minecraft/world/phys/HitResult", {
			methods: { getLocation: function () { return makeVec3(0, 0, 0); } }
		});
		ctx.regClass("net/minecraft/world/phys/BlockHitResult", {
			superName: "net/minecraft/world/phys/HitResult",
			methods: { getBlockPos: function () { return makeBlockPos(0, 64, 0); } }
		});
		ctx.regClass("net/minecraft/world/phys/EntityHitResult", {
			superName: "net/minecraft/world/phys/HitResult",
			methods: { getEntity: function () { return getPlayerInstance(ctx); } }
		});
		ctx.regClass("net/minecraft/world/inventory/AbstractContainerMenu", {
			methods: { getItems: function () { return makeJavaList(ctx, []); } }
		});
		ctx.regClass("net/minecraft/world/inventory/Slot", {
			methods: { getItem: function () { return ctx.emptyItemStack; } }
		});
		ctx.regClass("net/minecraft/world/inventory/ResultSlot", { superName: "net/minecraft/world/inventory/Slot" });
		ctx.regClass("net/minecraft/world/inventory/FurnaceResultSlot", { superName: "net/minecraft/world/inventory/Slot" });
		ctx.regClass("net/minecraft/world/Container", { isInterface: true });
		ctx.regClass("net/minecraft/world/inventory/CraftingContainer", { isInterface: true, interfaces: ["net/minecraft/world/Container"] });
		ctx.regClass("net/minecraft/world/MenuProvider", { isInterface: true });
		ctx.regClass("net/minecraft/client/gui/components/toasts/ToastManager", {
			methods: { addToast: NOOP_FN }
		});
		ctx.regClass("net/minecraft/client/gui/components/toasts/RecipeToast", {
			staticMethods: {
				addOrUpdate: function (tm, display) {
					if (hasRegisteredHooks(ctx, "recipeToast")) {
						var ev = { toastManager: tm, recipeDisplay: display, cancelled: false };
						fireHooks(ctx, "recipeToast", ev);
						if (ev.cancelled) { return; }
					}
				}
			}
		});
		ctx.regClass("net/minecraft/world/item/crafting/RecipeAccess", { isInterface: true });
		ctx.regClass("net/minecraft/world/item/crafting/RecipeMap", { interfaces: ["net/minecraft/world/item/crafting/RecipeAccess"] });
		var regAccessMethods = {
			lookup: function (rk) { return ctx.nativeDefs["java/util/Optional"].staticMethods.of(ctx.makeObj("net/minecraft/core/MappedRegistry", { _key: rk, _map: ctx.makeObj("java/util/LinkedHashMap", { _entries: [] }) })); },
			lookupOrThrow: function (rk) { return ctx.makeObj("net/minecraft/core/MappedRegistry", { _key: rk, _map: ctx.makeObj("java/util/LinkedHashMap", { _entries: [] }) }); },
			registry: function (rk) { return regAccessMethods.lookup.call(this, rk); },
			registryOrThrow: function (rk) { return regAccessMethods.lookupOrThrow.call(this, rk); },
			registries: function () { return ctx.makeObj("java/util/stream/Stream", { _arr: [] }); }
		};
		ctx.regClass("net/minecraft/core/RegistryAccess", {
			isInterface: true,
			interfaces: ["net/minecraft/core/HolderLookup$Provider"],
			methods: regAccessMethods
		});
		ctx.regClass("net/minecraft/core/RegistryAccess$Frozen", {
			isInterface: true,
			interfaces: ["net/minecraft/core/RegistryAccess", "net/minecraft/core/HolderLookup$Provider"],
			methods: regAccessMethods
		});
		ctx.regClass("net/fabricmc/fabric/impl/networking/PacketListenerExtensions", {
			isInterface: true,
			methods: {
				getAddon: RET_NULL
			}
		});
		ctx.regClass("net/minecraft/client/multiplayer/ClientCommonPacketListenerImpl", {
			interfaces: ["net/fabricmc/fabric/impl/networking/PacketListenerExtensions"],
			fields: { minecraft: { get: function () { return getMinecraftInstance(ctx); } } },
			methods: { getAddon: RET_NULL }
		});
		ctx.regClass("net/minecraft/client/multiplayer/ClientPacketListener", {
			superName: "net/minecraft/client/multiplayer/ClientCommonPacketListenerImpl",
			fields: {
				level: { get: function () { return getLevelInstance(ctx); } },
				minecraft: { get: function () { return getMinecraftInstance(ctx); } }
			},
			methods: {
				getLevel: function () { return getLevelInstance(ctx); },
				"getLevel()Lnet/minecraft/client/multiplayer/ClientLevel;": function () { return getLevelInstance(ctx); },
				send: NOOP_FN,
				sendChat: function (msg) {
					var em = ctx.eagler();
					if (em && typeof em.sendChat === "function") { em.sendChat(toJsStr(msg)); }
				},
				sendCommand: function (cmd) {
					var em = ctx.eagler();
					if (em && typeof em.sendChat === "function") { em.sendChat("/" + toJsStr(cmd)); }
				},
				recipes: function () { return ctx._recipeMapObj || (ctx._recipeMapObj = ctx.makeObj("net/minecraft/world/item/crafting/RecipeMap", {})); },
				"recipes()Lnet/minecraft/world/item/crafting/RecipeAccess;": function () { return this.recipes(); },
				getRecipeManager: function () { return this.recipes(); },
				registryAccess: function () { return ctx._regAccessObj || (ctx._regAccessObj = ctx.makeObj("net/minecraft/core/RegistryAccess$Frozen", {})); },
				"registryAccess()Lnet/minecraft/core/RegistryAccess$Frozen;": function () { return this.registryAccess(); }
			}
		});
		ctx.regClass("net/minecraft/client/multiplayer/MultiPlayerGameMode", {
			methods: { getPlayerMode: RET_NULL }
		});
		ctx.regClass("net/minecraft/client/multiplayer/chat/ChatListener", {});
		ctx.regClass("net/minecraft/network/PacketEncoder", {});
		ctx.regClass("net/minecraft/network/protocol/Packet", { isInterface: true });
		ctx.regClass("net/minecraft/network/protocol/game/ClientboundUpdateRecipesPacket", {});
		ctx.regClass("net/minecraft/network/protocol/game/ClientboundRecipeBookAddPacket", {
			methods: {
				entries: function () { return makeJavaList(ctx, []); },
				"entries()Ljava/util/List;": function () { return makeJavaList(ctx, []); }
			}
		});
		ctx.regClass("net/minecraft/network/protocol/game/ClientboundRecipeBookRemovePacket", {
			methods: {
				recipes: function () { return makeJavaList(ctx, []); },
				"recipes()Ljava/util/List;": function () { return makeJavaList(ctx, []); }
			}
		});
		ctx.regClass("net/minecraft/network/protocol/game/ClientboundLoginPacket", {});
		ctx.regClass("net/minecraft/network/protocol/game/ClientboundRespawnPacket", {});
		ctx.regClass("net/minecraft/network/protocol/common/ClientboundUpdateTagsPacket", {});
		ctx.regClass("net/minecraft/tags/TagLoader", { fields: { directory: "tags" } });
		ctx.regClass("net/minecraft/tags/TagEntry$Lookup", { isInterface: true });
		ctx.regClass("net/minecraft/server/MinecraftServer", {
			interfaces: ["java/util/concurrent/Executor"],
			methods: {
				overworld: function () { return resolveTargetLiveObject(ctx, "net/minecraft/server/level/ServerLevel"); },
				getAllLevels: function () { return makeJavaList(ctx, [this.overworld()]); },
				getWorldPath: function (res) { return ctx.makeObj("java/nio/file/Path", { _path: "/world/" + toJsStr(res || "data") }); },
				getServerDirectory: function () { return ctx.makeObj("java/nio/file/Path", { _path: "/" }); },
				registryAccess: function () { return ctx._regAccessObj || (ctx._regAccessObj = ctx.makeObj("net/minecraft/core/RegistryAccess$Frozen", {})); },
				getPlayerList: function () { return ctx._playerListObj || (ctx._playerListObj = ctx.makeObj("net/minecraft/server/players/PlayerList", {})); },
				getGameRules: function () { return ctx._gameRulesObj || (ctx._gameRulesObj = ctx.makeObj("net/minecraft/world/level/gamerules/GameRules", {})); },
				getCommands: function () { return ctx._commandsObj || (ctx._commandsObj = ctx.makeObj("net/minecraft/commands/Commands", {})); },
				getWorldGenSettings: function () { return ctx._worldGenSettingsObj || (ctx._worldGenSettingsObj = ctx.makeObj("net/minecraft/world/level/levelgen/WorldGenSettings", {})); },
				"getWorldGenSettings()Lnet/minecraft/world/level/levelgen/WorldGenSettings;": function () { return this.getWorldGenSettings(); },
				execute: function (runnable) {
					if (runnable) {
						try { invokeJavaCallback(rt, runnable, "run", "()V", []); } catch (e) {}
					}
				},
				"execute(Ljava/lang/Runnable;)V": function (r) { this.execute(r); },
				isSameThread: function () { return true; },
				isRunning: function () { return true; },
				isSingleplayer: function () { return true; },
				isDedicatedServer: function () { return false; }
			}
		});
		ctx.regClass("net/minecraft/client/server/IntegratedServer", {
			superName: "net/minecraft/server/MinecraftServer",
			interfaces: ["java/util/concurrent/Executor"]
		});
		ctx.regClass("net/minecraft/server/dedicated/DedicatedServer", {
			superName: "net/minecraft/server/MinecraftServer",
			interfaces: ["java/util/concurrent/Executor"]
		});
		ctx.regClass("net/minecraft/server/level/ServerLevel", { superName: "net/minecraft/world/level/Level", fields: { isClientSide: 0 }, methods: levelMethods });
		ctx.regClass("net/minecraft/server/level/ServerPlayer", {
			superName: "net/minecraft/world/entity/player/Player",
			methods: {
				level: function () { return resolveTargetLiveObject(ctx, "net/minecraft/server/level/ServerLevel"); },
				"level()Lnet/minecraft/world/level/Level;": function () { return this.level(); },
				"level()Lnet/minecraft/server/level/ServerLevel;": function () { return this.level(); },
				serverLevel: function () { return resolveTargetLiveObject(ctx, "net/minecraft/server/level/ServerLevel"); },
				"serverLevel()Lnet/minecraft/server/level/ServerLevel;": function () { return this.serverLevel(); }
			}
		});
		ctx.regClass("net/minecraft/server/level/ServerPlayerGameMode", {});
		ctx.regClass("net/minecraft/server/level/ChunkMap", {});
		ctx.regClass("net/minecraft/server/players/PlayerList", {});
		ctx.regClass("net/minecraft/server/PlayerAdvancements", {});
		ctx.regClass("net/minecraft/commands/Commands", {});
		ctx.regClass("net/minecraft/world/entity/Mob", { superName: "net/minecraft/world/entity/LivingEntity" });
		ctx.regClass("net/minecraft/world/entity/item/ItemEntity", {
			superName: "net/minecraft/world/entity/Entity",
			methods: { getItem: function () { return this._stack || ctx.emptyItemStack; } }
		});
		ctx.regClass("net/minecraft/world/entity/item/FallingBlockEntity", { superName: "net/minecraft/world/entity/Entity" });
		ctx.regClass("net/minecraft/world/entity/LightningBolt", { superName: "net/minecraft/world/entity/Entity" });
		ctx.regClass("net/minecraft/world/entity/TamableAnimal", { superName: "net/minecraft/world/entity/Mob" });
		ctx.regClass("net/minecraft/world/entity/animal/feline/Ocelot", { superName: "net/minecraft/world/entity/Mob" });
		ctx.regClass("net/minecraft/world/entity/animal/equine/AbstractHorse", { superName: "net/minecraft/world/entity/Mob" });
		ctx.regClass("net/minecraft/world/entity/ai/goal/RunAroundLikeCrazyGoal", {});
		ctx.regClass("net/minecraft/world/level/ServerExplosion", {});
		ctx.regClass("net/minecraft/world/level/BaseSpawner", {});
		ctx.regClass("net/minecraft/world/level/NaturalSpawner", {});
		ctx.regClass("net/minecraft/world/entity/npc/CatSpawner", {});
		ctx.regClass("net/minecraft/world/level/levelgen/PatrolSpawner", {});
		ctx.regClass("net/minecraft/world/level/levelgen/PhantomSpawner", {});
		ctx.regClass("net/minecraft/world/level/entity/PersistentEntitySectionManager", {});
		ctx.regClass("net/minecraft/world/level/chunk/storage/SerializableChunkData", {});
		ctx.regClass("net/minecraft/world/level/chunk/ChunkAccess", {});

		function regSimpleEnum(clsName, names) {
			var statics = {};
			var list = [];
			ctx.regClass(clsName, {
				superName: "java/lang/Enum",
				interfaces: ["net/minecraft/util/StringRepresentable"],
				statics: statics,
				methods: {
					getSerializedName: function () { return (this._enumName || "").toLowerCase(); },
					getName: function () { return (this._enumName || "").toLowerCase(); },
					id: function () { return (this._enumName || "").toLowerCase(); },
					getId: function () { return this._ordinal | 0; }
				},
				staticMethods: {
					values: function () { return makeObjectArray(rt, "L" + clsName + ";", list); },
					valueOf: function (n) { return statics[toJsStr(n)] || list[0]; },
					byId: function (i) { return list[Math.max(0, Math.min(list.length - 1, toInt(i)))] || list[0]; },
					byName: function (n, def) { return statics[toJsStr(n).toUpperCase()] || def || list[0]; }
				}
			});
			for (var i = 0; i < names.length; i++) {
				var obj = ctx.makeObj(clsName, { _enumName: names[i], _ordinal: i });
				statics[names[i]] = obj;
				ctx.setStaticField(clsName, names[i], obj);
				list.push(obj);
			}
			return statics;
		}
		regSimpleEnum("net/minecraft/network/protocol/PacketFlow", ["SERVERBOUND", "CLIENTBOUND"]);
		regSimpleEnum("net/minecraft/network/ConnectionProtocol", ["HANDSHAKING", "PLAY", "STATUS", "LOGIN", "CONFIGURATION"]);
		regSimpleEnum("net/minecraft/world/level/block/Mirror", ["NONE", "LEFT_RIGHT", "FRONT_BACK"]);
		regSimpleEnum("net/minecraft/world/level/block/Rotation", ["NONE", "CLOCKWISE_90", "CLOCKWISE_180", "COUNTERCLOCKWISE_90"]);
		regSimpleEnum("net/minecraft/world/level/GameType", ["SURVIVAL", "CREATIVE", "ADVENTURE", "SPECTATOR"]);
		regSimpleEnum("net/minecraft/world/entity/ai/attributes/AttributeModifier$Operation", ["ADD_VALUE", "ADD_MULTIPLIED_BASE", "ADD_MULTIPLIED_TOTAL"]);
		regSimpleEnum("net/minecraft/sounds/SoundSource", ["MASTER", "MUSIC", "RECORDS", "WEATHER", "BLOCKS", "HOSTILE", "NEUTRAL", "PLAYERS", "AMBIENT", "VOICE", "UI"]);
		regSimpleEnum("net/minecraft/world/Difficulty", ["PEACEFUL", "EASY", "NORMAL", "HARD"]);
		regSimpleEnum("net/minecraft/world/entity/HumanoidArm", ["LEFT", "RIGHT"]);

		var idMapperClasses = [
			"net/minecraft/client/renderer/special/SpecialModelRenderers",
			"net/minecraft/client/renderer/item/ItemModels",
			"net/minecraft/client/renderer/item/properties/select/SelectItemModelProperties",
			"net/minecraft/client/renderer/item/properties/conditional/ConditionalItemModelProperties",
			"net/minecraft/client/renderer/item/properties/numeric/RangeSelectItemModelProperties",
			"net/minecraft/client/color/item/ItemTintSources",
			"net/minecraft/client/renderer/block/model/BlockStateModel$UnbakedRoot"
		];
		for (var imi = 0; imi < idMapperClasses.length; imi++) {
			ctx.regClass(idMapperClasses[imi], {
				statics: { ID_MAPPER: ctx.makeObj("net/minecraft/util/ExtraCodecs$LateBoundIdMapper", { _map: {} }) }
			});
		}
		var rpBuilderSelf = function () { return this; };
		ctx.regClass("com/mojang/renderpearl/api/pipeline/RenderPipeline$Builder", {
			methods: {
				"<init>": NOOP_FN,
				withLocation: rpBuilderSelf, withVertexShader: rpBuilderSelf, withFragmentShader: rpBuilderSelf,
				withShaderDefine: rpBuilderSelf, withSampler: rpBuilderSelf, withUniform: rpBuilderSelf,
				withBindGroupLayout: rpBuilderSelf, withBlend: rpBuilderSelf, withCull: rpBuilderSelf,
				withDepthWrite: rpBuilderSelf, withDepthTestFunction: rpBuilderSelf, withColorWrite: rpBuilderSelf,
				withPolygonMode: rpBuilderSelf, withVertexFormat: rpBuilderSelf, withDepthBias: rpBuilderSelf,
				withoutBlend: rpBuilderSelf,
				build: function () { return ctx.makeObj("com/mojang/renderpearl/api/pipeline/RenderPipeline", {}); }
			}
		});
		ctx.regClass("com/mojang/renderpearl/api/pipeline/RenderPipeline", {
			methods: {
				toBuilder: function () { return ctx.makeObj("com/mojang/renderpearl/api/pipeline/RenderPipeline$Builder", {}); },
				getLocation: function () { return parseIdentifier("minecraft:pipeline/default"); }
			},
			staticMethods: {
				builder: function () { return ctx.makeObj("com/mojang/renderpearl/api/pipeline/RenderPipeline$Builder", {}); }
			}
		});
		ctx.regClass("net/minecraft/client/renderer/RenderPipelines", {});
		ctx.setDynamicStaticFields("net/minecraft/client/renderer/RenderPipelines", function (prop) {
			return ctx.makeObj("com/mojang/renderpearl/api/pipeline/RenderPipeline", { _name: String(prop) });
		});

		ctx.regClass("net/minecraft/commands/synchronization/SingletonArgumentInfo", {
			staticMethods: {
				contextFree: function (sup) { return ctx.makeObj("net/minecraft/commands/synchronization/SingletonArgumentInfo", { _sup: sup }); },
				contextAware: function (fn) { return ctx.makeObj("net/minecraft/commands/synchronization/SingletonArgumentInfo", { _fn: fn }); }
			}
		});
		ctx.regClass("net/minecraft/commands/synchronization/ArgumentTypeInfos", {
			statics: { BY_CLASS: ctx.makeObj("java/util/HashMap", { _entries: [] }) },
			staticMethods: {
				registerByClass: function (cls, info) { return info; }
			}
		});
		ctx.regClass("net/minecraft/server/packs/repository/PackRepository", {
			fields: { sources: ctx.makeObj("java/util/LinkedHashSet", { _arr: [] }) },
			methods: {
				addPackFinder: NOOP_FN,
				getAvailableIds: function () { return makeJavaList(ctx, []); },
				getSelectedIds: function () { return makeJavaList(ctx, []); },
				getAvailablePacks: function () { return makeJavaList(ctx, []); },
				getSelectedPacks: function () { return makeJavaList(ctx, []); },
				reload: NOOP_FN
			}
		});
		ctx.regClass("net/minecraft/client/User", {
			methods: {
				getName: function () { return ctx.getGameState(false).username || "Player"; },
				getProfileId: function () { return ctx.nativeDefs["java/util/UUID"].staticMethods.nameUUIDFromBytes(VFS.encodeUtf8("OfflinePlayer:" + (ctx.getGameState(false).username || "Player"))); },
				getAccessToken: function () { return ""; }
			}
		});

		ctx.regClass("net/minecraft/client/Minecraft", {
			interfaces: ["java/util/concurrent/Executor"],
			fields: {
				player: { get: function () { return getPlayerInstance(ctx); } },
				level: { get: function () { return getLevelInstance(ctx); } },
				options: { get: function () { return getOptionsInstance(ctx); } },
				screen: { get: function () { var s = ctx.getGameState(false); return (s && s.screen ? makeScreenObj(ctx, s.screen, s.screenTitle) : null) || ctx._cachedScreenObj || null; } },
				gui: { get: function () { return getGuiInstance(ctx); } },
				font: { get: function () { return getFontInstance(ctx); } },
				window: { get: function () { return getWindowInstance(ctx); } },
				debugEntries: { get: function () { return ctx._debugEntriesSingleton || (ctx._debugEntriesSingleton = ctx.makeObj("net/minecraft/client/gui/components/debug/DebugScreenEntryList", {})); } },
				gameDirectory: { get: function () { return ctx._gameDirFile || (ctx._gameDirFile = ctx.makeObj("java/io/File", { _path: "/" })); } },
				resourcePackRepository: { get: function () { return ctx._packRepoSingleton || (ctx._packRepoSingleton = ctx.makeObj("net/minecraft/server/packs/repository/PackRepository", { sources: ctx.makeObj("java/util/LinkedHashSet", { _arr: [] }) })); } }
			},
			methods: {
				getDebugOverlay: function () {
					if (!ctx._debugOverlaySingleton) { ctx._debugOverlaySingleton = ctx.makeObj("net/minecraft/client/gui/components/DebugScreenOverlay", {}); }
					return ctx._debugOverlaySingleton;
				},
				getResourcePackRepository: function () {
					if (!ctx._packRepoSingleton) { ctx._packRepoSingleton = ctx.makeObj("net/minecraft/server/packs/repository/PackRepository", { sources: ctx.makeObj("java/util/LinkedHashSet", { _arr: [] }) }); }
					return ctx._packRepoSingleton;
				},
				getUser: function () {
					if (!ctx._userSingleton) { ctx._userSingleton = ctx.makeObj("net/minecraft/client/User", {}); }
					return ctx._userSingleton;
				},
				getFps: function () { return ctx.getGameState(false).fps | 0; },
				"getFps()I": function () { return ctx.getGameState(false).fps | 0; },
				getWindow: function () { return getWindowInstance(ctx); },
				"getWindow()Lcom/mojang/blaze3d/platform/Window;": function () { return getWindowInstance(ctx); },
				getConnection: function () { return resolveTargetLiveObject(ctx, "net/minecraft/client/multiplayer/ClientPacketListener"); },
				"getConnection()Lnet/minecraft/client/multiplayer/ClientPacketListener;": function () { return this.getConnection(); },
				getSingleplayerServer: function () { return resolveTargetLiveObject(ctx, "net/minecraft/client/server/IntegratedServer"); },
				hasSingleplayerServer: function () { return !!(ctx.getGameState(false) && ctx.getGameState(false).inWorld); },
				setScreen: function (scr) {
					var em = ctx.eagler();
					if (scr && scr._screenName === "ModsScreen" && em && typeof em.openModsScreen === "function") {
						em.openModsScreen();
					}
				},
				"setScreen(Lnet/minecraft/client/gui/screens/Screen;)V": function (s) { this.setScreen(s); },
				execute: function (runnable) {
					if (runnable) {
						setTimeout(function () {
							try { invokeJavaCallback(rt, runnable, "run", "()V", []); } catch (e) { console.error("[jvm-bridge] mc.execute error:", e); }
						}, 0);
					}
				},
				"execute(Ljava/lang/Runnable;)V": function (r) { this.execute(r); },
				isPaused: function () { return !!ctx.getGameState(false).paused; },
				"isPaused()Z": function () { return !!ctx.getGameState(false).paused; },
				getDeltaTracker: function () { return getDeltaTrackerInstance(ctx); },
				"getDeltaTracker()Lnet/minecraft/client/DeltaTracker;": function () { return getDeltaTrackerInstance(ctx); },
				getCameraEntity: function () { return getPlayerInstance(ctx); },
				isSameThread: function () { return true; },
				getGameDirectory: function () { return ctx.makeObj("java/io/File", { _path: "/" }); },
				tick: NOOP_FN
			},
			staticMethods: {
				getInstance: function () { return getMinecraftInstance(ctx); },
				"getInstance()Lnet/minecraft/client/Minecraft;": function () { return getMinecraftInstance(ctx); }
			}
		});

		var classAliases = [
			["net/minecraft/class_310", "net/minecraft/client/Minecraft"],
			["net/minecraft/class_1041", "com/mojang/blaze3d/platform/Window"],
			["net/minecraft/class_9779", "net/minecraft/client/DeltaTracker"],
			["net/minecraft/class_746", "net/minecraft/client/player/LocalPlayer"],
			["net/minecraft/class_742", "net/minecraft/client/player/AbstractClientPlayer"],
			["net/minecraft/class_1657", "net/minecraft/world/entity/player/Player"],
			["net/minecraft/class_1309", "net/minecraft/world/entity/LivingEntity"],
			["net/minecraft/class_1297", "net/minecraft/world/entity/Entity"],
			["net/minecraft/class_638", "net/minecraft/client/multiplayer/ClientLevel"],
			["net/minecraft/class_1937", "net/minecraft/world/level/Level"],
			["net/minecraft/class_315", "net/minecraft/client/Options"],
			["net/minecraft/class_7172", "net/minecraft/client/OptionInstance"],
			["net/minecraft/class_304", "net/minecraft/client/KeyMapping"],
			["net/minecraft/class_332", "net/minecraft/client/gui/GuiGraphics"],
			["net/minecraft/class_327", "net/minecraft/client/gui/Font"],
			["net/minecraft/class_2561", "net/minecraft/network/chat/Component"],
			["net/minecraft/class_5250", "net/minecraft/network/chat/MutableComponent"],
			["net/minecraft/class_2583", "net/minecraft/network/chat/Style"],
			["net/minecraft/class_124", "net/minecraft/ChatFormatting"],
			["net/minecraft/class_2960", "net/minecraft/resources/Identifier"],
			["net/minecraft/class_5321", "net/minecraft/resources/ResourceKey"],
			["net/minecraft/class_2338", "net/minecraft/core/BlockPos"],
			["net/minecraft/class_2382", "net/minecraft/core/Vec3i"],
			["net/minecraft/class_243", "net/minecraft/world/phys/Vec3"],
			["net/minecraft/class_3532", "net/minecraft/util/Mth"],
			["net/minecraft/class_1799", "net/minecraft/world/item/ItemStack"],
			["net/minecraft/class_1792", "net/minecraft/world/item/Item"],
			["net/minecraft/class_1702", "net/minecraft/world/food/FoodData"],
			["net/minecraft/class_437", "net/minecraft/client/gui/screens/Screen"],
			["net/minecraft/class_442", "net/minecraft/client/gui/screens/TitleScreen"],
			["net/minecraft/class_433", "net/minecraft/client/gui/screens/PauseScreen"],
			["net/minecraft/class_408", "net/minecraft/client/gui/screens/ChatScreen"],
			["net/minecraft/class_757", "net/minecraft/client/renderer/GameRenderer"],
			["net/minecraft/class_4184", "net/minecraft/client/Camera"],
			["net/minecraft/class_329", "net/minecraft/client/gui/Gui"],
			["net/minecraft/class_338", "net/minecraft/client/gui/components/ChatComponent"],
			["net/minecraft/class_309", "net/minecraft/client/KeyboardHandler"],
			["net/minecraft/class_312", "net/minecraft/client/MouseHandler"],
			["net/minecraft/class_3675", "com/mojang/blaze3d/platform/InputConstants"],
			["net/minecraft/class_3675$class_307", "com/mojang/blaze3d/platform/InputConstants$Type"],
			["net/minecraft/class_3675$class_306", "com/mojang/blaze3d/platform/InputConstants$Key"],
			["net/minecraft/class_4587", "com/mojang/blaze3d/vertex/PoseStack"]
		];
		for (var cai = 0; cai < classAliases.length; cai++) {
			ctx.regAlias(classAliases[cai][0], classAliases[cai][1]);
		}

		var memberAliases = [
			["net/minecraft/client/Minecraft", "method_1551", "getInstance"],
			["net/minecraft/client/Minecraft", "field_1724", "player"],
			["net/minecraft/client/Minecraft", "field_1687", "level"],
			["net/minecraft/client/Minecraft", "field_1690", "options"],
			["net/minecraft/client/Minecraft", "field_1772", "font"],
			["net/minecraft/client/Minecraft", "field_1755", "screen"],
			["net/minecraft/client/Minecraft", "field_1705", "gui"],
			["net/minecraft/client/Minecraft", "method_47599", "getFps"],
			["net/minecraft/client/Minecraft", "field_1697", "gameDirectory"],
			["net/minecraft/client/Minecraft", "method_22683", "getWindow"],
			["net/minecraft/client/Minecraft", "method_1507", "setScreen"],
			["net/minecraft/client/Minecraft", "method_1493", "isPaused"],
			["net/minecraft/client/Minecraft", "method_60646", "getDeltaTracker"],
			["net/minecraft/client/Minecraft", "method_1574", "tick"],
			["net/minecraft/client/Minecraft", "method_18859", "execute"],
			["com/mojang/blaze3d/platform/Window", "method_4486", "getGuiScaledWidth"],
			["com/mojang/blaze3d/platform/Window", "method_4502", "getGuiScaledHeight"],
			["com/mojang/blaze3d/platform/Window", "method_4480", "getWidth"],
			["com/mojang/blaze3d/platform/Window", "method_4507", "getHeight"],
			["com/mojang/blaze3d/platform/Window", "method_4495", "getGuiScale"],
			["com/mojang/blaze3d/platform/Window", "method_4490", "getWindow"],
			["net/minecraft/client/DeltaTracker", "method_60637", "getGameTimeDeltaPartialTick"],
			["net/minecraft/client/DeltaTracker", "method_60636", "getGameTimeDeltaTicks"],
			["net/minecraft/world/entity/Entity", "method_23317", "getX"],
			["net/minecraft/world/entity/Entity", "method_23318", "getY"],
			["net/minecraft/world/entity/Entity", "method_23321", "getZ"],
			["net/minecraft/world/entity/Entity", "method_24515", "blockPosition"],
			["net/minecraft/world/entity/Entity", "method_19538", "position"],
			["net/minecraft/world/entity/Entity", "method_36454", "getYRot"],
			["net/minecraft/world/entity/Entity", "method_36455", "getXRot"],
			["net/minecraft/world/entity/Entity", "method_36456", "setYRot"],
			["net/minecraft/world/entity/Entity", "method_36457", "setXRot"],
			["net/minecraft/world/entity/Entity", "method_5624", "isSprinting"],
			["net/minecraft/world/entity/Entity", "method_5728", "setSprinting"],
			["net/minecraft/world/entity/Entity", "method_5715", "isShiftKeyDown"],
			["net/minecraft/world/entity/Entity", "method_18276", "isCrouching"],
			["net/minecraft/world/entity/Entity", "method_24828", "onGround"],
			["net/minecraft/world/entity/Entity", "method_5799", "isInWater"],
			["net/minecraft/world/entity/Entity", "method_5869", "isUnderWater"],
			["net/minecraft/world/entity/Entity", "method_18798", "getDeltaMovement"],
			["net/minecraft/world/entity/Entity", "method_5477", "getName"],
			["net/minecraft/world/entity/Entity", "method_5820", "getScoreboardName"],
			["net/minecraft/world/entity/Entity", "method_5667", "getUUID"],
			["net/minecraft/world/entity/Entity", "method_5845", "getStringUUID"],
			["net/minecraft/world/entity/Entity", "method_43496", "sendSystemMessage"],
			["net/minecraft/world/entity/LivingEntity", "method_6032", "getHealth"],
			["net/minecraft/world/entity/LivingEntity", "method_6063", "getMaxHealth"],
			["net/minecraft/world/entity/LivingEntity", "method_6067", "getAbsorptionAmount"],
			["net/minecraft/world/entity/LivingEntity", "method_6128", "isFallFlying"],
			["net/minecraft/world/entity/LivingEntity", "method_6096", "getArmorValue"],
			["net/minecraft/world/entity/LivingEntity", "method_6047", "getMainHandItem"],
			["net/minecraft/world/entity/LivingEntity", "method_6079", "getOffhandItem"],
			["net/minecraft/world/entity/LivingEntity", "method_6007", "aiStep"],
			["net/minecraft/world/entity/player/Player", "method_7344", "getFoodData"],
			["net/minecraft/world/entity/player/Player", "field_7520", "experienceLevel"],
			["net/minecraft/world/entity/player/Player", "field_7510", "experienceProgress"],
			["net/minecraft/world/entity/player/Player", "method_7353", "displayClientMessage"],
			["net/minecraft/world/food/FoodData", "method_7586", "getFoodLevel"],
			["net/minecraft/world/food/FoodData", "method_7589", "getSaturationLevel"],
			["net/minecraft/world/food/FoodData", "method_7582", "getExhaustionLevel"],
			["net/minecraft/world/item/ItemStack", "method_7960", "isEmpty"],
			["net/minecraft/world/item/ItemStack", "method_7947", "getCount"],
			["net/minecraft/world/item/ItemStack", "method_7919", "getDamageValue"],
			["net/minecraft/world/item/ItemStack", "method_7936", "getMaxDamage"],
			["net/minecraft/world/item/ItemStack", "method_7964", "getHoverName"],
			["net/minecraft/world/item/ItemStack", "method_7909", "getItem"],
			["net/minecraft/world/level/Level", "method_8510", "getGameTime"],
			["net/minecraft/world/level/Level", "method_8532", "getDayTime"],
			["net/minecraft/world/level/Level", "method_8419", "isRaining"],
			["net/minecraft/world/level/Level", "method_8546", "isThundering"],
			["net/minecraft/world/level/Level", "method_27983", "dimension"],
			["net/minecraft/world/level/Level", "field_9236", "isClientSide"],
			["net/minecraft/world/level/Level", "method_8608", "isClientSide"],
			["net/minecraft/world/level/Level", "method_18456", "players"],
			["net/minecraft/client/Options", "method_41808", "fov"],
			["net/minecraft/client/Options", "method_42473", "gamma"],
			["net/minecraft/client/Options", "method_42503", "renderDistance"],
			["net/minecraft/client/Options", "method_42437", "bobView"],
			["net/minecraft/client/Options", "field_1842", "hideGui"],
			["net/minecraft/client/Options", "field_1867", "keySprint"],
			["net/minecraft/client/Options", "field_1903", "keyJump"],
			["net/minecraft/client/Options", "field_1886", "keyAttack"],
			["net/minecraft/client/Options", "field_1904", "keyUse"],
			["net/minecraft/client/Options", "field_1832", "keyShift"],
			["net/minecraft/client/Options", "field_1894", "keyUp"],
			["net/minecraft/client/Options", "field_1881", "keyDown"],
			["net/minecraft/client/Options", "field_1913", "keyLeft"],
			["net/minecraft/client/Options", "field_1849", "keyRight"],
			["net/minecraft/client/OptionInstance", "method_41753", "get"],
			["net/minecraft/client/OptionInstance", "method_41748", "set"],
			["net/minecraft/client/KeyMapping", "method_1434", "isDown"],
			["net/minecraft/client/KeyMapping", "method_23481", "setDown"],
			["net/minecraft/client/KeyMapping", "method_1436", "consumeClick"],
			["net/minecraft/client/KeyMapping", "method_1431", "getName"],
			["net/minecraft/client/KeyMapping", "method_1423", "getCategory"],
			["net/minecraft/client/KeyMapping", "method_1429", "getDefaultKey"],
			["net/minecraft/client/KeyMapping", "method_1417", "matches"],
			["net/minecraft/client/gui/GuiGraphics", "method_25303", "drawString"],
			["net/minecraft/client/gui/GuiGraphics", "method_51433", "drawString"],
			["net/minecraft/client/gui/GuiGraphics", "method_51439", "drawString"],
			["net/minecraft/client/gui/GuiGraphics", "method_27534", "drawString"],
			["net/minecraft/client/gui/GuiGraphics", "drawText", "drawString"],
			["net/minecraft/client/gui/GuiGraphics", "drawTextWithShadow", "drawString"],
			["net/minecraft/client/gui/GuiGraphics", "method_27535", "drawCenteredString"],
			["net/minecraft/client/gui/GuiGraphics", "method_25300", "drawCenteredString"],
			["net/minecraft/client/gui/GuiGraphics", "drawCenteredTextWithShadow", "drawCenteredString"],
			["net/minecraft/client/gui/GuiGraphics", "method_25294", "fill"],
			["net/minecraft/client/gui/GuiGraphics", "method_25296", "fillGradient"],
			["net/minecraft/client/gui/GuiGraphics", "method_49601", "renderOutline"],
			["net/minecraft/client/gui/GuiGraphics", "drawBorder", "renderOutline"],
			["net/minecraft/client/gui/GuiGraphics", "method_51421", "guiWidth"],
			["net/minecraft/client/gui/GuiGraphics", "method_51443", "guiHeight"],
			["net/minecraft/client/gui/GuiGraphics", "getScaledWindowWidth", "guiWidth"],
			["net/minecraft/client/gui/GuiGraphics", "getScaledWindowHeight", "guiHeight"],
			["net/minecraft/client/gui/GuiGraphics", "method_51448", "pose"],
			["net/minecraft/client/gui/Font", "method_1727", "width"],
			["net/minecraft/client/gui/Font", "method_27525", "width"],
			["net/minecraft/client/gui/Font", "field_2000", "lineHeight"],
			["net/minecraft/network/chat/Component", "method_43470", "literal"],
			["net/minecraft/network/chat/Component", "method_43471", "translatable"],
			["net/minecraft/network/chat/Component", "method_43473", "empty"],
			["net/minecraft/network/chat/Component", "method_30163", "nullToEmpty"],
			["net/minecraft/network/chat/Component", "method_10851", "getString"],
			["net/minecraft/network/chat/MutableComponent", "method_27693", "append"],
			["net/minecraft/network/chat/MutableComponent", "method_10852", "append"],
			["net/minecraft/network/chat/MutableComponent", "method_27692", "withStyle"],
			["net/minecraft/network/chat/MutableComponent", "method_54663", "withColor"],
			["net/minecraft/network/chat/MutableComponent", "formatted", "withStyle"],
			["net/minecraft/resources/Identifier", "method_60655", "fromNamespaceAndPath"],
			["net/minecraft/resources/Identifier", "method_60654", "parse"],
			["net/minecraft/resources/Identifier", "method_12829", "tryParse"],
			["net/minecraft/resources/Identifier", "method_60656", "withDefaultNamespace"],
			["net/minecraft/resources/Identifier", "method_12836", "getNamespace"],
			["net/minecraft/resources/Identifier", "method_12832", "getPath"],
			["net/minecraft/core/BlockPos", "method_10263", "getX"],
			["net/minecraft/core/BlockPos", "method_10264", "getY"],
			["net/minecraft/core/BlockPos", "method_10260", "getZ"],
			["net/minecraft/core/BlockPos", "method_10084", "above"],
			["net/minecraft/core/BlockPos", "method_10074", "below"],
			["net/minecraft/core/BlockPos", "method_10095", "north"],
			["net/minecraft/core/BlockPos", "method_10072", "south"],
			["net/minecraft/core/BlockPos", "method_10078", "east"],
			["net/minecraft/core/BlockPos", "method_10067", "west"],
			["net/minecraft/core/BlockPos", "method_10069", "offset"],
			["net/minecraft/core/BlockPos", "method_10262", "distSqr"],
			["net/minecraft/world/phys/Vec3", "field_1352", "x"],
			["net/minecraft/world/phys/Vec3", "field_1351", "y"],
			["net/minecraft/world/phys/Vec3", "field_1350", "z"],
			["net/minecraft/world/phys/Vec3", "method_1033", "length"],
			["net/minecraft/world/phys/Vec3", "method_1022", "distanceTo"],
			["net/minecraft/world/phys/Vec3", "method_1029", "normalize"],
			["net/minecraft/world/phys/Vec3", "method_1019", "add"],
			["net/minecraft/world/phys/Vec3", "method_1020", "subtract"],
			["net/minecraft/world/phys/Vec3", "method_1021", "scale"],
			["net/minecraft/world/phys/Vec3", "method_1026", "dot"],
			["net/minecraft/world/phys/Vec3", "method_1036", "cross"],
			["net/minecraft/util/Mth", "method_15340", "clamp"],
			["net/minecraft/util/Mth", "method_15363", "clamp"],
			["net/minecraft/util/Mth", "method_15350", "clamp"],
			["net/minecraft/util/Mth", "method_16439", "lerp"],
			["net/minecraft/util/Mth", "method_16436", "lerp"],
			["net/minecraft/util/Mth", "method_15357", "floor"],
			["net/minecraft/util/Mth", "method_15375", "floor"],
			["net/minecraft/util/Mth", "method_15386", "ceil"],
			["net/minecraft/util/Mth", "method_15384", "ceil"],
			["net/minecraft/util/Mth", "method_15393", "wrapDegrees"],
			["net/minecraft/util/Mth", "method_15374", "sin"],
			["net/minecraft/util/Mth", "method_15362", "cos"],
			["net/minecraft/util/Mth", "method_15355", "sqrt"],
			["net/minecraft/util/Mth", "method_15379", "abs"],
			["net/minecraft/client/gui/Gui", "method_1753", "render"],
			["net/minecraft/client/gui/Gui", "method_1743", "getChat"],
			["net/minecraft/client/gui/Gui", "method_1732", "setOverlayMessage"],
			["net/minecraft/client/gui/components/ChatComponent", "method_1812", "addMessage"],
			["net/minecraft/client/renderer/GameRenderer", "method_3196", "getFov"],
			["net/minecraft/client/KeyboardHandler", "method_1466", "keyPress"],
			["net/minecraft/client/MouseHandler", "method_1601", "onButton"],
			["net/minecraft/client/MouseHandler", "method_1598", "onScroll"],
			["net/minecraft/client/gui/screens/Screen", "method_25426", "init"],
			["net/minecraft/client/gui/screens/Screen", "method_25394", "render"],
			["net/minecraft/client/gui/screens/Screen", "method_25393", "tick"],
			["net/minecraft/client/gui/screens/Screen", "method_25419", "onClose"],
			["net/minecraft/client/gui/screens/Screen", "method_25440", "getTitle"]
		];
		for (var mai = 0; mai < memberAliases.length; mai++) {
			ctx.regMemberAlias(memberAliases[mai][0], memberAliases[mai][1], memberAliases[mai][2]);
		}
	}

	function installMixinClasses(ctx) {
		var rt = ctx.rt;
		var ciMethods = {
			"<init>": function (id, cancellable) {
				this._id = toJsStr(id || "");
				this._cancellable = toBool(cancellable);
				this._cancelled = false;
			},
			"<init>(Ljava/lang/String;Z)V": function (id, c) { ciMethods["<init>"].call(this, id, c); },
			cancel: function () { this._cancelled = true; }, "cancel()V": function () { this._cancelled = true; },
			isCancelled: function () { return !!this._cancelled; }, "isCancelled()Z": function () { return !!this._cancelled; },
			isCancellable: function () { return !!this._cancellable; }, "isCancellable()Z": function () { return !!this._cancellable; },
			getId: function () { return this._id || ""; }, "getId()Ljava/lang/String;": function () { return this._id || ""; }
		};
		ctx.regClass("org/spongepowered/asm/mixin/injection/callback/CallbackInfo", { methods: ciMethods });

		var cirMethods = {
			"<init>": function (id, cancellable, retVal) {
				this._id = toJsStr(id || "");
				this._cancellable = toBool(cancellable);
				this._cancelled = false;
				this._returnValue = arguments.length >= 3 ? retVal : null;
				this._hasReturnValue = arguments.length >= 3;
			},
			"<init>(Ljava/lang/String;Z)V": function (id, c) { cirMethods["<init>"].call(this, id, c); },
			"<init>(Ljava/lang/String;ZLjava/lang/Object;)V": function (id, c, v) { cirMethods["<init>"].call(this, id, c, v); },
			setReturnValue: function (val) { this._returnValue = val; this._hasReturnValue = true; this._cancelled = true; },
			"setReturnValue(Ljava/lang/Object;)V": function (v) { cirMethods.setReturnValue.call(this, v); },
			getReturnValue: function () { return this._returnValue; },
			"getReturnValue()Ljava/lang/Object;": function () { return this._returnValue; },
			getReturnValueF: function () { return Math.fround(toNum(this._returnValue)); },
			"getReturnValueF()F": function () { return Math.fround(toNum(this._returnValue)); },
			getReturnValueD: function () { return toNum(this._returnValue); },
			"getReturnValueD()D": function () { return toNum(this._returnValue); },
			getReturnValueI: function () { return toInt(this._returnValue); },
			"getReturnValueI()I": function () { return toInt(this._returnValue); },
			getReturnValueJ: function () { return makeLong(ctx, this._returnValue); },
			"getReturnValueJ()J": function () { return makeLong(ctx, this._returnValue); },
			getReturnValueZ: function () { return toBool(this._returnValue); },
			"getReturnValueZ()Z": function () { return toBool(this._returnValue); },
			getReturnValueB: function () { return (toInt(this._returnValue) << 24) >> 24; },
			getReturnValueS: function () { return (toInt(this._returnValue) << 16) >> 16; },
			getReturnValueC: function () { return toCharCode(this._returnValue); }
		};
		ctx.regClass("org/spongepowered/asm/mixin/injection/callback/CallbackInfoReturnable", {
			superName: "org/spongepowered/asm/mixin/injection/callback/CallbackInfo",
			methods: cirMethods
		});

		ctx.regClass("org/spongepowered/asm/mixin/injection/invoke/arg/Args", {
			methods: {
				"<init>": function (vals) { this._values = unwrapArray(vals) ? unwrapArray(vals).slice() : []; },
				size: function () { return (this._values && this._values.length) || 0; },
				"size()I": function () { return (this._values && this._values.length) || 0; },
				get: function (i) { return this._values ? this._values[toInt(i)] : null; },
				"get(I)Ljava/lang/Object;": function (i) { return this._values ? this._values[toInt(i)] : null; },
				set: function (i, v) { if (!this._values) { this._values = []; } this._values[toInt(i)] = v; },
				"set(ILjava/lang/Object;)V": function (i, v) { if (!this._values) { this._values = []; } this._values[toInt(i)] = v; },
				setAll: function (arr) {
					var a = unwrapArray(arr);
					if (a) { this._values = a.slice(); }
				},
				"setAll([Ljava/lang/Object;)V": function (arr) { this.setAll(arr); },
				getAll: function () { return makeObjectArray(rt, "Ljava/lang/Object;", this._values || []); }
			}
		});

		ctx.regClass("org/spongepowered/asm/mixin/extensibility/IMixinConfigPlugin", {
			isInterface: true,
			methods: {
				onLoad: NOOP_FN,
				getRefMapperConfig: RET_NULL,
				shouldApplyMixin: function () { return 1; },
				acceptTargets: NOOP_FN,
				getMixins: RET_NULL,
				preApply: NOOP_FN,
				postApply: NOOP_FN
			}
		});
		ctx.regClass("org/spongepowered/asm/mixin/extensibility/IMixinInfo", {
			isInterface: true,
			methods: {
				getName: function () { return this._name || ""; },
				getClassName: function () { return this._className || ""; },
				getPriority: function () { return this._priority || 1000; },
				getTargetClasses: function () { return makeJavaList(ctx, this._targets || []); }
			}
		});
		var meSideStatics = {};
		var meSideList = [];
		ctx.regClass("org/spongepowered/asm/mixin/MixinEnvironment$Side", {
			superName: "java/lang/Enum",
			statics: meSideStatics,
			staticMethods: {
				values: function () { return makeObjectArray(rt, "Lorg/spongepowered/asm/mixin/MixinEnvironment$Side;", meSideList); }
			}
		});
		var meSideNames = ["UNKNOWN", "CLIENT", "SERVER"];
		for (var msi = 0; msi < meSideNames.length; msi++) {
			var msObj = ctx.makeObj("org/spongepowered/asm/mixin/MixinEnvironment$Side", { _enumName: meSideNames[msi], _ordinal: msi });
			meSideStatics[meSideNames[msi]] = msObj;
			ctx.setStaticField("org/spongepowered/asm/mixin/MixinEnvironment$Side", meSideNames[msi], msObj);
			meSideList.push(msObj);
		}
		var meSingleton = null;
		ctx.regClass("org/spongepowered/asm/mixin/MixinEnvironment", {
			methods: {
				getSide: function () { return meSideStatics.CLIENT; },
				getObfuscationContext: function () { return "named"; },
				getOption: function () { return false; },
				getOptionValue: RET_NULL
			},
			staticMethods: {
				getCurrentEnvironment: function () { return meSingleton; },
				getDefaultEnvironment: function () { return meSingleton; },
				getEnvironment: function () { return meSingleton; }
			}
		});
		meSingleton = ctx.makeObj("org/spongepowered/asm/mixin/MixinEnvironment", {});

		ctx.regClass("org/spongepowered/asm/service/IMixinService", {
			isInterface: true,
			methods: {
				getName: function () { return "WebcraftMixin"; },
				isValid: function () { return true; },
				getBytecodeProvider: function () { return ctx.makeObj("org/spongepowered/asm/service/IClassBytecodeProvider", {}); },
				getClassProvider: function () { return ctx.makeObj("org/spongepowered/asm/service/IClassProvider", {}); }
			}
		});
		ctx.regClass("org/spongepowered/asm/service/IClassBytecodeProvider", {
			isInterface: true,
			methods: {
				getClassNode: function (name) {
					var cn = normalizeAnnoType(toJsStr(name || ""));
					return ctx.makeObj("org/objectweb/asm/tree/ClassNode", { name: cn, methods: makeJavaList(ctx, []), fields: makeJavaList(ctx, []), interfaces: makeJavaList(ctx, []) });
				}
			}
		});
		ctx.regClass("org/spongepowered/asm/service/IClassProvider", {
			isInterface: true,
			methods: { findClass: function (n) { return rt && typeof rt.getClassObject === "function" ? rt.getClassObject(toJsStr(n)) : null; } }
		});
		var mixinServiceSingleton = ctx.makeObj("org/spongepowered/asm/service/IMixinService", {});
		ctx.regClass("org/spongepowered/asm/service/MixinService", {
			staticMethods: {
				getService: function () { return mixinServiceSingleton; }
			}
		});
		ctx.regClass("org/objectweb/asm/tree/ClassNode", {
			methods: {
				"<init>": function () {
					this.name = this.name || "";
					this.methods = this.methods || makeJavaList(ctx, []);
					this.fields = this.fields || makeJavaList(ctx, []);
					this.interfaces = this.interfaces || makeJavaList(ctx, []);
				}
			}
		});
		ctx.regClass("com/llamalad7/mixinextras/MixinExtrasBootstrap", {
			staticMethods: {
				init: NOOP_FN,
				"init()V": NOOP_FN,
				getVersion: function () { return "0.5.0"; }
			}
		});

		ctx.regClass("com/llamalad7/mixinextras/injector/wrapoperation/Operation", {
			isInterface: true,
			methods: {
				call: function (args) { return typeof this._orig === "function" ? this._orig(unwrapArray(args) || []) : null; },
				"call([Ljava/lang/Object;)Ljava/lang/Object;": function (a) { return this.call(a); }
			}
		});
		var sugarRefSpecs = [
			["com/llamalad7/mixinextras/sugar/ref/LocalRef", "Ljava/lang/Object;", null],
			["com/llamalad7/mixinextras/sugar/ref/LocalIntRef", "I", 0],
			["com/llamalad7/mixinextras/sugar/ref/LocalFloatRef", "F", 0],
			["com/llamalad7/mixinextras/sugar/ref/LocalDoubleRef", "D", 0],
			["com/llamalad7/mixinextras/sugar/ref/LocalBooleanRef", "Z", false],
			["com/llamalad7/mixinextras/sugar/ref/LocalLongRef", "J", 0],
			["com/llamalad7/mixinextras/sugar/ref/LocalShortRef", "S", 0],
			["com/llamalad7/mixinextras/sugar/ref/LocalByteRef", "B", 0],
			["com/llamalad7/mixinextras/sugar/ref/LocalCharRef", "C", 0]
		];
		for (var sri = 0; sri < sugarRefSpecs.length; sri++) {
			(function (clsName, sig, defVal) {
				var m = {
					get: function () { return this._val !== undefined ? this._val : defVal; },
					set: function (v) { this._val = v; }
				};
				m["get()" + sig] = m.get;
				m["set(" + sig + ")V"] = m.set;
				ctx.regClass(clsName, { isInterface: true, methods: m });
			})(sugarRefSpecs[sri][0], sugarRefSpecs[sri][1], sugarRefSpecs[sri][2]);
		}
	}

	function normalizeAnnoType(t) {
		var s = String(t || "").trim();
		if (s.charAt(0) === "L" && s.charAt(s.length - 1) === ";") { s = s.slice(1, -1); }
		return s.replace(/\./g, "/");
	}

	function getAnnotationList(holder) {
		if (!holder || typeof holder !== "object") { return []; }
		var out = [];
		var sources = [holder.annotations, holder.runtimeVisibleAnnotations, holder.runtimeInvisibleAnnotations];
		for (var i = 0; i < sources.length; i++) {
			var src = sources[i];
			if (Array.isArray(src)) {
				for (var j = 0; j < src.length; j++) { if (src[j]) { out.push(src[j]); } }
			}
		}
		return out;
	}

	function findAnnotation(holder, internalTypes) {
		var wants = Array.isArray(internalTypes) ? internalTypes : [internalTypes];
		var list = getAnnotationList(holder);
		for (var i = 0; i < list.length; i++) {
			var ann = list[i];
			var t = normalizeAnnoType(ann.internalName || ann.type || ann.desc || ann.descriptor || ann.name || "");
			for (var j = 0; j < wants.length; j++) {
				if (t === wants[j] || t.endsWith("/" + wants[j])) { return ann; }
			}
		}
		return null;
	}

	function findAllAnnotations(holder, internalTypes) {
		var wants = Array.isArray(internalTypes) ? internalTypes : [internalTypes];
		var list = getAnnotationList(holder);
		var out = [];
		for (var i = 0; i < list.length; i++) {
			var ann = list[i];
			var t = normalizeAnnoType(ann.internalName || ann.type || ann.desc || ann.descriptor || ann.name || "");
			for (var j = 0; j < wants.length; j++) {
				if (t === wants[j] || t.endsWith("/" + wants[j])) { out.push(ann); break; }
			}
		}
		return out;
	}

	function annoVal(ann, key) {
		if (!ann) { return undefined; }
		var bag = ann.values || ann.elements || ann.params || ann;
		if (bag && Object.prototype.hasOwnProperty.call(bag, key)) { return bag[key]; }
		return undefined;
	}

	function unwrapAnnoStrings(val) {
		if (val === null || val === undefined) { return []; }
		if (typeof val === "string") { return [val]; }
		if (Array.isArray(val)) {
			var out = [];
			for (var i = 0; i < val.length; i++) {
				var sub = unwrapAnnoStrings(val[i]);
				for (var j = 0; j < sub.length; j++) { out.push(sub[j]); }
			}
			return out;
		}
		if (typeof val === "object") {
			if (typeof val.constName === "string") { return [val.constName]; }
			if (typeof val.value === "string") { return [val.value]; }
			if (typeof val.className === "string") { return [val.className]; }
			if (typeof val.descriptor === "string") { return [val.descriptor]; }
			if (typeof val.name === "string") { return [val.name]; }
			if (Array.isArray(val.value)) { return unwrapAnnoStrings(val.value); }
		}
		return [];
	}

	function unwrapAnnoNumber(val, fallback) {
		if (typeof val === "number") { return val; }
		if (typeof val === "bigint") { return Number(val); }
		if (Array.isArray(val) && val.length > 0 && typeof val[0] === "number") { return val[0]; }
		return fallback;
	}

	function unwrapAnnoBool(val, fallback) {
		if (typeof val === "boolean") { return val; }
		if (typeof val === "number") { return val !== 0; }
		return fallback;
	}

	function mapRefmapEntry(rmMap, raw) {
		if (!raw || !rmMap) { return raw; }
		if (rmMap[raw]) { return rmMap[raw]; }
		return raw;
	}

	function extractDefinitions(meth, rmMap) {
		var defs = [];
		var singleDefs = findAllAnnotations(meth, "com/llamalad7/mixinextras/expression/Definition");
		var containers = findAllAnnotations(meth, "com/llamalad7/mixinextras/expression/Definitions");
		for (var ci = 0; ci < containers.length; ci++) {
			var inner = annoVal(containers[ci], "value");
			if (Array.isArray(inner)) {
				for (var ii = 0; ii < inner.length; ii++) { if (inner[ii]) { singleDefs.push(inner[ii]); } }
			}
		}
		for (var di = 0; di < singleDefs.length; di++) {
			var d = singleDefs[di];
			var id = unwrapAnnoStrings(annoVal(d, "id"))[0] || "";
			var methods = unwrapAnnoStrings(annoVal(d, "method"));
			var fields = unwrapAnnoStrings(annoVal(d, "field"));
			var types = unwrapAnnoStrings(annoVal(d, "type"));
			for (var mi = 0; mi < methods.length; mi++) {
				defs.push({ id: id, method: mapRefmapEntry(rmMap, methods[mi]) });
			}
			for (var fi = 0; fi < fields.length; fi++) {
				defs.push({ id: id, field: mapRefmapEntry(rmMap, fields[fi]) });
			}
			for (var ti = 0; ti < types.length; ti++) {
				defs.push({ id: id, type: mapRefmapEntry(rmMap, types[ti]) });
			}
		}
		return defs;
	}

	function extractConstantSpec(ann, rmMap) {
		var cVal = annoVal(ann, "constant");
		var cObj = Array.isArray(cVal) ? cVal[0] : cVal;
		if (!cObj || typeof cObj !== "object") { return null; }
		var spec = {};
		var hasAny = false;
		if (unwrapAnnoBool(annoVal(cObj, "nullValue"), false)) { spec.nullValue = true; hasAny = true; }
		var iv = annoVal(cObj, "intValue");
		if (iv !== undefined) { spec.intValue = unwrapAnnoNumber(iv, 0) | 0; hasAny = true; }
		var fv = annoVal(cObj, "floatValue");
		if (fv !== undefined) { spec.floatValue = unwrapAnnoNumber(fv, 0); hasAny = true; }
		var dv = annoVal(cObj, "doubleValue");
		if (dv !== undefined) { spec.doubleValue = unwrapAnnoNumber(dv, 0); hasAny = true; }
		var lv = annoVal(cObj, "longValue");
		if (lv !== undefined) { spec.longValue = typeof lv === "bigint" ? lv : BigInt(unwrapAnnoNumber(lv, 0)); hasAny = true; }
		var sv = unwrapAnnoStrings(annoVal(cObj, "stringValue"))[0];
		if (sv !== undefined) { spec.stringValue = sv; hasAny = true; }
		var cv = unwrapAnnoStrings(annoVal(cObj, "classValue"))[0];
		if (cv) { spec.classValue = normalizeAnnoType(mapRefmapEntry(rmMap, cv)); hasAny = true; }
		var ord = annoVal(cObj, "ordinal");
		if (ord !== undefined) { spec.ordinal = unwrapAnnoNumber(ord, -1); }
		var sl = unwrapAnnoStrings(annoVal(cObj, "slice"))[0];
		if (sl) { spec.slice = sl; }
		return hasAny ? spec : null;
	}

	function parseAtObject(atObj, rmMap, defs) {
		if (!atObj) { return { value: "HEAD" }; }
		if (typeof atObj === "string") { return { value: atObj.toUpperCase() }; }
		var val = (unwrapAnnoStrings(annoVal(atObj, "value"))[0] || "HEAD").toUpperCase();
		var rawTarget = unwrapAnnoStrings(annoVal(atObj, "target"))[0] || null;
		var mappedTarget = rawTarget ? mapRefmapEntry(rmMap, rawTarget) : null;
		var shift = (unwrapAnnoStrings(annoVal(atObj, "shift"))[0] || "").toUpperCase();
		var by = unwrapAnnoNumber(annoVal(atObj, "by"), 0);
		var ordinal = unwrapAnnoNumber(annoVal(atObj, "ordinal"), -1);
		var opcode = unwrapAnnoNumber(annoVal(atObj, "opcode"), -1);
		var slice = unwrapAnnoStrings(annoVal(atObj, "slice"))[0] || "";
		var argsList = unwrapAnnoStrings(annoVal(atObj, "args"));
		var constant = null;
		if (val === "CONSTANT" && argsList.length > 0) {
			constant = {};
			for (var ai = 0; ai < argsList.length; ai++) {
				var eq = argsList[ai].indexOf("=");
				if (eq < 0) { continue; }
				var ak = argsList[ai].slice(0, eq).trim();
				var av = argsList[ai].slice(eq + 1).trim();
				if (ak === "intValue") { constant.intValue = parseInt(av, 10) | 0; }
				else if (ak === "floatValue") { constant.floatValue = parseFloat(av); }
				else if (ak === "doubleValue") { constant.doubleValue = parseFloat(av); }
				else if (ak === "longValue") { try { constant.longValue = BigInt(av.replace(/L$/i, "")); } catch (e) {} }
				else if (ak === "stringValue") { constant.stringValue = av; }
				else if (ak === "nullValue") { constant.nullValue = av === "true"; }
				else if (ak === "classValue") { constant.classValue = normalizeAnnoType(mapRefmapEntry(rmMap, av)); }
			}
		} else if (val === "NEW" && !mappedTarget && argsList.length > 0) {
			for (var ni = 0; ni < argsList.length; ni++) {
				if (argsList[ni].indexOf("class=") === 0) {
					mappedTarget = mapRefmapEntry(rmMap, argsList[ni].slice(6).trim());
					break;
				}
			}
		}
		var out = { value: val, target: mappedTarget, shift: shift, by: by, ordinal: ordinal, opcode: opcode, slice: slice };
		if (constant) { out.constant = constant; }
		if (val === "MIXINEXTRAS:EXPRESSION" && defs && defs.length > 0) { out.definitions = defs; }
		return out;
	}

	function extractAtSpecs(ann, rmMap, defs, annKind) {
		if (annKind === "ModifyConstant") {
			var cSpec = extractConstantSpec(ann, rmMap);
			return [{ value: "CONSTANT", constant: cSpec, ordinal: (cSpec && typeof cSpec.ordinal === "number") ? cSpec.ordinal : -1, slice: (cSpec && cSpec.slice) || "" }];
		}
		var at = annoVal(ann, "at");
		if (!at) { return [{ value: annKind === "ModifyReturnValue" ? "RETURN" : "HEAD" }]; }
		var rawList = Array.isArray(at) ? at : [at];
		var out = [];
		for (var i = 0; i < rawList.length; i++) {
			if (rawList[i]) { out.push(parseAtObject(rawList[i], rmMap, defs)); }
		}
		return out.length > 0 ? out : [{ value: "HEAD" }];
	}

	function extractSliceMap(ann, rmMap) {
		var sl = annoVal(ann, "slice");
		if (!sl) { return null; }
		var arr = Array.isArray(sl) ? sl : [sl];
		var map = Object.create(null);
		var any = false;
		for (var i = 0; i < arr.length; i++) {
			var s = arr[i];
			if (!s || typeof s !== "object") { continue; }
			var id = unwrapAnnoStrings(annoVal(s, "id"))[0] || "";
			var fromAt = annoVal(s, "from");
			var toAt = annoVal(s, "to");
			map[id] = {
				from: fromAt ? parseAtObject(fromAt, rmMap, null) : null,
				to: toAt ? parseAtObject(toAt, rmMap, null) : null
			};
			any = true;
		}
		return any ? map : null;
	}

	function descAnnoToSelector(descAnn, rmMap) {
		if (!descAnn || typeof descAnn !== "object") { return null; }
		var name = unwrapAnnoStrings(annoVal(descAnn, "value"))[0] || "";
		if (!name) { return null; }
		var owner = unwrapAnnoStrings(annoVal(descAnn, "owner"))[0] || "";
		var args = unwrapAnnoStrings(annoVal(descAnn, "args"));
		var ret = unwrapAnnoStrings(annoVal(descAnn, "ret"))[0] || "V";
		function typeToDesc(t) {
			if (!t || t === "void" || t === "V") { return "V"; }
			var prims = { boolean: "Z", byte: "B", char: "C", short: "S", int: "I", long: "J", float: "F", double: "D" };
			if (prims[t]) { return prims[t]; }
			if (t.charAt(0) === "[" || (t.charAt(0) === "L" && t.charAt(t.length - 1) === ";")) { return t.replace(/\./g, "/"); }
			return "L" + normalizeAnnoType(t) + ";";
		}
		var desc = "(";
		for (var i = 0; i < args.length; i++) { desc += typeToDesc(args[i]); }
		desc += ")" + typeToDesc(ret);
		var raw = (owner ? ("L" + normalizeAnnoType(owner) + ";") : "") + name + desc;
		return mapRefmapEntry(rmMap, raw);
	}

	function extractMethodSelectors(ann, rmMap, defaultName, isOverwrite) {
		if (isOverwrite) { return [defaultName]; }
		var specs = unwrapAnnoStrings(annoVal(ann, "method"));
		var targetDescs = annoVal(ann, "target");
		if (targetDescs) {
			var tArr = Array.isArray(targetDescs) ? targetDescs : [targetDescs];
			for (var ti = 0; ti < tArr.length; ti++) {
				var sel = descAnnoToSelector(tArr[ti], rmMap);
				if (sel) { specs.push(sel); }
			}
		}
		if (!specs.length) { specs = [defaultName]; }
		return specs;
	}

	function stripMethodSpec(spec) {
		var s = String(spec || "").trim();
		if (s.length >= 2 && s.charAt(0) === "/" && s.charAt(s.length - 1) === "/") { return s; }
		// Handle owner-qualified Mixin target like "Lnet/minecraft/client/Minecraft;tick()V"
		var semi = s.indexOf(";");
		if (semi >= 0 && s.charAt(0) === "L") { s = s.slice(semi + 1); }
		var paren = s.indexOf("(");
		if (paren >= 0) { s = s.slice(0, paren); }
		var dot = s.lastIndexOf(".");
		if (dot >= 0) { s = s.slice(dot + 1); }
		return s.trim();
	}

	function matchMethodSelector(rawSpec, mName, mDesc, rt) {
		var s = String(rawSpec || "").trim();
		if (!s) { return false; }
		if (s === "*") { return true; }
		// Regex selector: /^foo.*/ or /foo\(.*\)V/
		if (s.length >= 2 && s.charAt(0) === "/" && s.charAt(s.length - 1) === "/") {
			try {
				var rx = new RegExp(s.slice(1, -1));
				return rx.test(mName) || rx.test(mName + (mDesc || ""));
			} catch (e) { return false; }
		}
		var semi = s.indexOf(";");
		if (semi >= 0 && s.charAt(0) === "L") { s = s.slice(semi + 1); }
		var paren = s.indexOf("(");
		var wantName = paren >= 0 ? s.slice(0, paren) : s;
		var wantDesc = paren >= 0 ? s.slice(paren) : null;
		var dot = wantName.lastIndexOf(".");
		if (dot >= 0) { wantName = wantName.slice(dot + 1); }
		wantName = wantName.trim();
		var nameOk = false;
		if (wantName === "*" || wantName === mName) {
			nameOk = true;
		} else if (wantName.indexOf("*") >= 0) {
			try {
				var esc = wantName.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*");
				nameOk = new RegExp("^" + esc + "$").test(mName);
			} catch (e2) { nameOk = false; }
		}
		if (!nameOk) { return false; }
		if (!wantDesc) { return true; }
		if (mDesc === wantDesc) { return true; }
		if (rt && typeof rt.canonicalizeDescriptor === "function") {
			return rt.canonicalizeDescriptor(mDesc || "") === rt.canonicalizeDescriptor(wantDesc);
		}
		return false;
	}

	function parseJvmParamTypes(desc) {
		var s = String(desc || "()V");
		var start = s.indexOf("("), end = s.indexOf(")");
		if (start < 0 || end < 0) { return []; }
		var body = s.slice(start + 1, end);
		var out = [];
		var i = 0;
		while (i < body.length) {
			var c = body.charAt(i);
			if (c === "L") {
				var semi = body.indexOf(";", i);
				if (semi < 0) { break; }
				out.push(body.slice(i, semi + 1));
				i = semi + 1;
			} else if (c === "[") {
				var st = i;
				while (i < body.length && body.charAt(i) === "[") { i++; }
				if (i < body.length && body.charAt(i) === "L") {
					var s2 = body.indexOf(";", i);
					i = s2 >= 0 ? s2 + 1 : body.length;
				} else { i++; }
				out.push(body.slice(st, i));
			} else {
				out.push(c);
				i++;
			}
		}
		return out;
	}

	var LOCAL_REF_DESCS = {
		"Lcom/llamalad7/mixinextras/sugar/ref/LocalRef;": "com/llamalad7/mixinextras/sugar/ref/LocalRef",
		"Lcom/llamalad7/mixinextras/sugar/ref/LocalIntRef;": "com/llamalad7/mixinextras/sugar/ref/LocalIntRef",
		"Lcom/llamalad7/mixinextras/sugar/ref/LocalFloatRef;": "com/llamalad7/mixinextras/sugar/ref/LocalFloatRef",
		"Lcom/llamalad7/mixinextras/sugar/ref/LocalDoubleRef;": "com/llamalad7/mixinextras/sugar/ref/LocalDoubleRef",
		"Lcom/llamalad7/mixinextras/sugar/ref/LocalBooleanRef;": "com/llamalad7/mixinextras/sugar/ref/LocalBooleanRef",
		"Lcom/llamalad7/mixinextras/sugar/ref/LocalLongRef;": "com/llamalad7/mixinextras/sugar/ref/LocalLongRef",
		"Lcom/llamalad7/mixinextras/sugar/ref/LocalShortRef;": "com/llamalad7/mixinextras/sugar/ref/LocalShortRef",
		"Lcom/llamalad7/mixinextras/sugar/ref/LocalByteRef;": "com/llamalad7/mixinextras/sugar/ref/LocalByteRef",
		"Lcom/llamalad7/mixinextras/sugar/ref/LocalCharRef;": "com/llamalad7/mixinextras/sugar/ref/LocalCharRef"
	};

	function parseHandlerParamMeta(meth, hParams) {
		var pAnnos = (meth && Array.isArray(meth.paramAnnotations)) ? meth.paramAnnotations : null;
		var out = new Array(hParams.length);
		for (var i = 0; i < hParams.length; i++) {
			var p = hParams[i];
			var info = { desc: p, refCls: LOCAL_REF_DESCS[p] || null, local: null, share: null, cancellable: false, coerce: false };
			var annList = (pAnnos && Array.isArray(pAnnos[i])) ? pAnnos[i] : null;
			if (annList) {
				for (var ai = 0; ai < annList.length; ai++) {
					var a = annList[ai];
					var at = normalizeAnnoType(a && (a.internalName || a.type || a.desc || ""));
					if (at === "com/llamalad7/mixinextras/sugar/Local") {
						info.local = {
							ordinal: unwrapAnnoNumber(annoVal(a, "ordinal"), -1),
							index: unwrapAnnoNumber(annoVal(a, "index"), -1),
							names: unwrapAnnoStrings(annoVal(a, "name")),
							argsOnly: unwrapAnnoBool(annoVal(a, "argsOnly"), false)
						};
					} else if (at === "com/llamalad7/mixinextras/sugar/Share") {
						info.share = {
							value: unwrapAnnoStrings(annoVal(a, "value"))[0] || "default",
							namespace: unwrapAnnoStrings(annoVal(a, "namespace"))[0] || ""
						};
					} else if (at === "com/llamalad7/mixinextras/sugar/Cancellable") {
						info.cancellable = true;
					} else if (at === "org/spongepowered/asm/mixin/injection/Coerce") {
						info.coerce = true;
					}
				}
			}
			out[i] = info;
		}
		return out;
	}

	// Declarative O(1) class-indexed Mixin -> WasmGC live event hook table.
	// Entry value is either a string hookName or [headHook, tailHook] for HEAD vs TAIL/RETURN.
	var MIXIN_HOOK_TABLE = (function buildMixinHookTable() {
		var tbl = Object.create(null);
		function add(classes, rules) {
			var list = Array.isArray(classes) ? classes : [classes];
			for (var i = 0; i < list.length; i++) {
				var c = list[i];
				var bag = tbl[c] || (tbl[c] = Object.create(null));
				var ks = Object.keys(rules);
				for (var j = 0; j < ks.length; j++) { bag[ks[j]] = rules[ks[j]]; }
			}
		}
		function mapAll(names, hook) {
			var r = Object.create(null);
			for (var i = 0; i < names.length; i++) { r[names[i]] = hook; }
			return r;
		}
		add("net/minecraft/client/Minecraft", Object.assign(
			mapAll(["<init>"], "clientStarted"),
			mapAll(["tick", "runTick", "method_1574"], ["tickStart", "tickEnd"]),
			mapAll(["handleKeybinds"], "tickEnd"),
			mapAll(["disconnect", "clearClientLevel", "exitWorldAndClose", "stop", "close", "method_18096"], "worldLeave"),
			mapAll(["setLevel", "doWorldLoad"], "worldJoin"),
			mapAll(["startUseItem", "method_1583"], "clientRightClick"),
			mapAll(["startAttack", "method_1536"], "clientLeftClick"),
			mapAll(["setScreen", "pauseGame", "method_1507"], "screenChange"),
			mapAll(["resizeDisplay", "onResolutionChanged"], "screenInit")
		));
		add(["net/minecraft/client/gui/Gui", "net/minecraft/client/gui/Hud"], Object.assign(
			mapAll([
				"render", "extractRenderState", "extractCameraOverlays", "extractFood", "extractHearts",
				"extractCrosshair", "extractEffects", "extractTextureOverlay", "extractHotbarAndDecorations",
				"extractPlayerHealth", "extractAirBubbles", "displayScoreboardSidebar", "getMobEffectSprite",
				"method_1753", "renderHotbar", "renderMainHud"
			], "hudRender"),
			{ setScreen: "screenChange" }
		));
		add("net/minecraft/client/gui/render/GuiRenderer", mapAll(["render", "prepare"], "hudRender"));
		add("net/minecraft/client/gui/components/DebugScreenOverlay",
			mapAll(["extractRenderState", "render", "extractLines", "showDebugScreen", "reset", "<init>"], "debugHudRender"));
		add("net/minecraft/client/gui/components/debug/DebugScreenEntryList", { setOverlayVisible: "debugHudRender" });
		add("net/minecraft/client/renderer/debug/DebugRenderer", mapAll(["refreshRendererList", "render"], "debugHudRender"));
		add(["net/minecraft/client/gui/components/BossHealthOverlay", "net/minecraft/client/gui/components/PlayerTabOverlay",
			"net/minecraft/client/gui/screens/LoadingOverlay"],
			mapAll(["extractRenderState", "extractProgressBar", "render"], "hudRender"));
		add("net/minecraft/client/gui/components/SubtitleOverlay", {
			extractRenderState: "hudRender", render: "hudRender", onPlaySound: "soundPlay"
		});
		add(["net/minecraft/client/gui/GuiGraphics", "net/minecraft/client/gui/GuiGraphicsExtractor"],
			mapAll(["setTooltipForNextFrame", "setTooltipForNextFrameInternal", "tooltip", "renderTooltip", "renderComponentTooltip", "containsPointInScissor"], "tooltipRender"));
		add("net/minecraft/client/gui/screens/inventory/tooltip/ClientTooltipComponent", { create: "tooltipRender" });
		add("net/minecraft/world/item/ItemStack", Object.assign(
			mapAll(["getTooltipLines", "addDetailsToTooltip", "addToTooltip", "getTooltipImage"], "tooltipRender"),
			mapAll(["use", "finishUsingItem"], "itemUse")
		));
		add([
			"net/minecraft/client/gui/screens/Screen", "net/minecraft/client/gui/screens/TitleScreen",
			"net/minecraft/client/gui/screens/PauseScreen", "net/minecraft/client/gui/screens/worldselection/CreateWorldScreen",
			"net/minecraft/client/gui/screens/options/OptionsScreen", "net/minecraft/client/gui/screens/options/VideoSettingsScreen",
			"net/minecraft/client/gui/screens/inventory/BookViewScreen", "net/minecraft/client/gui/screens/inventory/EffectsInInventory"
		], Object.assign(
			mapAll(["init", "rebuildWidgets", "repositionElements", "createPauseMenu", "addOptions", "method_25426", "method_41843"], "screenInit"),
			mapAll(["render", "extractRenderState", "extractRenderStateWithTooltipAndSubtitles", "method_25394"], "hudRender"),
			mapAll(["tick", "method_25393"], "tickEnd"),
			{ onClose: "containerClose" }
		));
		add([
			"net/minecraft/client/gui/screens/inventory/AbstractContainerScreen",
			"net/minecraft/client/gui/screens/inventory/InventoryScreen",
			"net/minecraft/client/gui/screens/inventory/CreativeModeInventoryScreen"
		], Object.assign(
			mapAll(["extractContents", "extractRenderState", "render", "renderBg", "renderLabels", "method_25394"], "containerRender"),
			mapAll(["extractTooltip", "getTooltipFromContainerItem"], "tooltipRender"),
			{ onClose: "containerClose", init: "screenInit", rebuildWidgets: "screenInit" }
		));
		add("net/minecraft/client/gui/components/toasts/RecipeToast", mapAll(["addOrUpdate", "add"], "recipeToast"));
		add("net/minecraft/client/Camera", Object.assign(
			mapAll(["calculateFov", "calculateHudFov", "getFov", "extractRenderState"], "fovModifier"),
			mapAll(["update", "setup"], "cameraUpdate"),
			{ tick: "tickEnd" }
		));
		add("net/minecraft/client/player/AbstractClientPlayer", { getFieldOfViewModifier: "fovModifier" });
		add("net/minecraft/client/renderer/GameRenderer", Object.assign(
			mapAll(["getFov", "calculateFov", "method_3196"], "fovModifier"),
			{ nightVisionScale: "gammaModifier", render: ["frameStart", "frameEnd"], renderLevel: ["worldRenderStart", "worldRenderEnd"] }
		));
		add("net/minecraft/client/renderer/LevelRenderer",
			mapAll(["render", "renderLevel", "prepareCullFrustum", "extractVisibleEntities"], ["worldRenderStart", "worldRenderEnd"]));
		add("net/minecraft/client/renderer/extract/LevelExtractor",
			mapAll(["extract", "extractVisibleEntities"], "levelExtract"));
		add([
			"net/minecraft/client/renderer/entity/LivingEntityRenderer",
			"net/minecraft/client/renderer/entity/EntityRenderDispatcher",
			"net/minecraft/client/renderer/entity/EntityRenderer",
			"net/minecraft/client/renderer/FirstPersonHandsAndItemsRenderer",
			"net/minecraft/client/renderer/ItemInHandRenderer",
			"net/minecraft/client/renderer/entity/player/AvatarRenderer"
		], mapAll(["submit", "render", "extractRenderState", "createRenderState", "submitArmWithItem", "renderHandsWithItems", "renderArmWithItem", "renderHand"], "worldRenderEnd"));
		add("net/minecraft/client/renderer/fog/FogRenderer", mapAll(["setupFog", "computeFogColor"], "fogSetup"));
		add("net/minecraft/client/renderer/ScreenEffectRenderer", mapAll(["submit", "renderScreenEffect"], "screenEffectRender"));
		add(["net/minecraft/client/sounds/SoundManager", "net/minecraft/client/sounds/SoundEngine"], mapAll(["play", "playDelayed"], "soundPlay"));
		add(["net/minecraft/client/renderer/LightmapRenderStateExtractor", "net/minecraft/client/renderer/state/LightmapRenderStateExtractor"],
			mapAll(["extract", "updateLightTexture"], "gammaModifier"));
		add(["net/minecraft/client/Options", "net/minecraft/client/OptionInstance", "net/minecraft/client/renderer/LightTexture", "net/minecraft/class_765"], Object.assign(
			mapAll(["save", "processDumpedOptions"], "optionsSave"),
			{ load: "optionsLoad" },
			mapAll(["gamma", "getGamma", "getValue", "get", "set", "updateLightTexture", "method_42473", "method_41753", "method_3313"], "gammaModifier"),
			mapAll(["fov", "getFov", "method_41808"], "fovModifier")
		));
		add("net/minecraft/client/KeyboardHandler", mapAll(["keyPress", "onKey", "handleDebugKeys", "method_1466"], "key"));
		add("net/minecraft/client/KeyMapping", mapAll(["resetMapping", "setAll", "click", "set"], "key"));
		add("net/minecraft/client/MouseHandler", Object.assign(
			mapAll(["onButton", "onPress", "onMouseButton", "method_1601"], "mouse"),
			mapAll(["onScroll", "onMouseScroll", "method_1598"], "scroll"),
			mapAll(["turnPlayer", "handleAccumulatedMovement"], "mouseTurn"),
			{ grabMouse: "mouseGrab", releaseMouse: "mouseRelease" }
		));
		add("net/minecraft/client/gui/BundleMouseActions", { onMouseScrolled: "scroll" });
		add("com/mojang/blaze3d/platform/InputConstants", mapAll(["isKeyDown", "method_15987"], "isKeyDown"));
		add("com/mojang/blaze3d/platform/InputConstants$Key", mapAll(["getDisplayName", "method_27445"], "keyDisplayName"));
		add(["net/minecraft/client/gui/components/ChatComponent", "net/minecraft/client/multiplayer/chat/ChatListener"], Object.assign(
			mapAll(["addMessage", "addClientSystemMessage", "method_1812", "handlePlayerChatMessage", "handleSystemMessage",
				"showMessageToPlayer", "refreshTrimmedMessages", "addMessageToDisplayQueue", "logChatMessage"], "chatReceive"),
			{ extractRenderState: "hudRender" }
		));
		add(["net/minecraft/client/multiplayer/ClientPacketListener", "net/minecraft/class_634", "net/minecraft/client/gui/screens/ChatScreen"], Object.assign(
			mapAll(["sendChat", "sendCommand", "handleChatInput", "method_45729", "method_44096"], "chatSend"),
			mapAll(["handlePlayerChat", "handleSystemChat", "handleDisguisedChat"], "chatReceive"),
			mapAll(["handleLogin", "handlePlayerAbilities", "method_11120"], "worldJoin"),
			mapAll(["handleRespawn", "method_11117"], "playerRespawn"),
			mapAll(["handleUpdateRecipes", "handleRecipeBookAdd", "handleRecipeBookRemove"], "recipesUpdated"),
			{ handleUpdateTags: "tagsUpdated", handleGameEvent: "gameEvent", handleLevelChunkWithLight: "chunkLoad", handleForgetLevelChunk: "chunkUnload" },
			mapAll(["handleSoundEvent", "handleSoundEntityEvent"], "soundPlay")
		));
		add("net/minecraft/client/gui/screens/worldselection/WorldOpenFlows",
			mapAll(["confirmWorldCreation", "openWorldCheckWorldStemCompatibility"], "worldJoin"));
		add("net/minecraft/client/multiplayer/ClientLevel", Object.assign(
			{ "<init>": "worldJoin", addEntity: "entityLoad", removeEntity: "entityUnload" },
			mapAll(["tickEntities", "tickNonPassenger", "tickPassenger", "tickWeatherEffects"], "tickEnd")
		));
		add("net/minecraft/client/particle/ParticleEngine", { tick: "tickEnd", add: "particleAdd", createParticle: "particleAdd" });
		add(["net/minecraft/client/resources/language/LanguageManager", "net/minecraft/client/renderer/texture/TextureAtlas"],
			mapAll(["onResourceManagerReload", "setSelected", "upload"], "resourceReload"));
		add("net/minecraft/client/multiplayer/MultiPlayerGameMode", {
			interact: "entityInteract", interactAt: "entityInteract", useItemOn: "blockUse", useItem: "itemUse",
			startDestroyBlock: "blockBreak", continueDestroyBlock: "blockBreak", destroyBlock: "blockBreak", attack: "clientLeftClick"
		});
		add("net/minecraft/network/PacketEncoder", { encode: "packetEncode" });
		add("net/minecraft/tags/TagLoader", mapAll(["loadPendingTags", "build", "tryBuildTag"], "tagsBuild"));
		add("net/minecraft/world/entity/Entity", { setLevelCallback: "entityJoin" });
		add([
			"net/minecraft/client/player/LocalPlayer", "net/minecraft/world/entity/player/Player",
			"net/minecraft/world/entity/LivingEntity", "net/minecraft/world/entity/Entity",
			"net/minecraft/server/level/ServerPlayer"
		], Object.assign(
			mapAll(["tick", "aiStep", "method_5773", "method_6007"], "playerTick"),
			mapAll(["sendChat", "sendCommand", "method_44096"], "chatSend"),
			{ die: "entityDeath", startRiding: "entityMount", removeVehicle: "entityDismount", interactOn: "entityInteract",
				attack: "clientLeftClick", getDestroySpeed: "blockBreakSpeed", restoreFrom: "playerClone",
				doCloseContainer: "containerClose", drop: "itemDrop", addEffect: "playerTick" },
			mapAll(["hurtClient", "hurtServer", "hurt", "causeFallDamage", "actuallyHurt"], "entityHurt"),
			mapAll(["openMenu", "openHorseInventory"], "containerOpen"),
			mapAll(["triggerDimensionChangeTriggers", "teleport"], "playerChangeDimension")
		));
		add("net/minecraft/world/entity/item/ItemEntity", { playerTouch: "itemPickup" });
		add("net/minecraft/world/entity/item/FallingBlockEntity", { tick: "fallingBlockTick" });
		add("net/minecraft/world/entity/LightningBolt", { tick: "lightningStrike" });
		add("net/minecraft/world/entity/TamableAnimal", { tame: "entityTame" });
		add("net/minecraft/world/entity/animal/feline/Ocelot", { mobInteract: "entityTame" });
		add("net/minecraft/world/entity/ai/goal/RunAroundLikeCrazyGoal", { tick: "entityTame" });
		add("net/minecraft/world/item/Item", { "<init>": "itemConstruct" });
		add("net/minecraft/world/item/BlockItem", { place: "blockPlace" });
		add("net/minecraft/world/item/BucketItem", { use: "itemUse" });
		add("net/minecraft/world/inventory/ResultSlot", { checkTakeAchievements: "itemCraft" });
		add("net/minecraft/world/inventory/FurnaceResultSlot", { checkTakeAchievements: "itemSmelt" });
		add("net/minecraft/world/level/block/FarmlandBlock", mapAll(["fallOn", "turnToBaseBlock"], "farmlandTrample"));
		add("net/minecraft/world/level/block/piston/PistonBaseBlock", { triggerEvent: "pistonMove" });
		add(["net/minecraft/client/server/IntegratedServer", "net/minecraft/server/dedicated/DedicatedServer", "net/minecraft/server/MinecraftServer"], {
			initServer: "serverStart", "<init>": "serverStart", stopServer: "worldLeave", reloadResources: "tagsUpdated"
		});
		add("net/minecraft/server/level/ServerLevel", { save: "levelSave", addEntity: "entityJoin", addPlayer: "entityJoin", explode: "explosion" });
		add("net/minecraft/world/level/ServerExplosion", { hurtEntities: "explosion" });
		add("net/minecraft/server/level/ChunkMap", { save: "chunkSave" });
		add("net/minecraft/world/level/chunk/storage/SerializableChunkData", { read: "chunkLoad" });
		add("net/minecraft/server/level/ServerPlayerGameMode", { destroyBlock: "blockBreak" });
		add("net/minecraft/server/players/PlayerList", { respawn: "playerRespawn", placeNewPlayer: "worldJoin", remove: "worldLeave" });
		add("net/minecraft/server/PlayerAdvancements", { award: "playerAdvancement" });
		add("net/minecraft/commands/Commands", mapAll(["finishParsing", "performCommand"], "commandExecute"));
		add("net/minecraft/world/level/entity/PersistentEntitySectionManager", { addEntity: "entityJoin" });
		add("net/minecraft/world/level/BaseSpawner", { serverTick: "entitySpawn" });
		add("net/minecraft/world/level/NaturalSpawner", mapAll(["spawnCategoryForPosition", "spawnMobsForChunkGeneration"], "entitySpawn"));
		add("net/minecraft/world/entity/npc/CatSpawner", { spawnCat: "entitySpawn" });
		add("net/minecraft/world/level/levelgen/PatrolSpawner", { spawnPatrolMember: "entitySpawn" });
		add("net/minecraft/world/level/levelgen/PhantomSpawner", { tick: "entitySpawn" });
		return tbl;
	})();

	function resolveMixinHookName(canonicalTarget, methodName, atPos) {
		var bag = MIXIN_HOOK_TABLE[canonicalTarget];
		if (!bag) { return null; }
		var m = stripMethodSpec(methodName);
		if (!m) { return null; }
		var tail = atPos === "TAIL" || atPos === "RETURN";
		var entry = bag[m];
		if (!entry) {
			// Support regex (/^.../) and wildcard (*) method selectors
			var isRegex = m.length >= 2 && m.charAt(0) === "/" && m.charAt(m.length - 1) === "/";
			var isWild = !isRegex && m.indexOf("*") >= 0;
			if (isRegex || isWild) {
				var rx = null;
				try {
					rx = isRegex
						? new RegExp(m.slice(1, -1))
						: new RegExp("^" + m.replace(/[.+?^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*") + "$");
				} catch (eRx) { rx = null; }
				if (rx) {
					var keys = Object.keys(bag);
					for (var ki = 0; ki < keys.length; ki++) {
						if (rx.test(keys[ki])) { entry = bag[keys[ki]]; break; }
					}
				}
			}
		}
		if (!entry) { return null; }
		return Array.isArray(entry) ? (tail ? entry[1] : entry[0]) : entry;
	}

	function resolveTargetLiveObject(ctx, canonicalTarget) {
		if (canonicalTarget === "net/minecraft/client/Minecraft") { return getMinecraftInstance(ctx); }
		if (canonicalTarget === "net/minecraft/server/level/ServerPlayer") {
			return getServerPlayerInstance(ctx);
		}
		if (canonicalTarget === "net/minecraft/client/player/LocalPlayer" ||
			canonicalTarget === "net/minecraft/world/entity/player/Player" ||
			canonicalTarget === "net/minecraft/world/entity/LivingEntity" ||
			canonicalTarget === "net/minecraft/world/entity/Entity") {
			var pl = getPlayerInstance(ctx);
			if (pl && typeof pl.level !== "function") {
				pl.level = function () { return getLevelInstance(ctx); };
			}
			return pl;
		}
		if (canonicalTarget === "net/minecraft/client/multiplayer/ClientLevel" ||
			canonicalTarget === "net/minecraft/world/level/Level") { return getLevelInstance(ctx); }
		if (canonicalTarget === "net/minecraft/server/level/ServerLevel") {
			if (!ctx._serverLevelObj) { ctx._serverLevelObj = ctx.makeObj("net/minecraft/server/level/ServerLevel", { isClientSide: 0 }); }
			return ctx._serverLevelObj;
		}
		if (canonicalTarget === "net/minecraft/client/Options") { return getOptionsInstance(ctx); }
		if (canonicalTarget === "net/minecraft/client/Camera") { return getCameraInstance(ctx); }
		if (canonicalTarget === "net/minecraft/world/item/ItemStack") { return ctx.emptyItemStack; }
		if (canonicalTarget === "net/minecraft/client/gui/components/DebugScreenOverlay" ||
			canonicalTarget === "net/minecraft/client/gui/components/BossHealthOverlay" ||
			canonicalTarget === "net/minecraft/client/gui/components/PlayerTabOverlay" ||
			canonicalTarget === "net/minecraft/client/gui/components/SubtitleOverlay") {
			if (!ctx._overlayObjs) { ctx._overlayObjs = Object.create(null); }
			if (!ctx._overlayObjs[canonicalTarget]) {
				ctx._overlayObjs[canonicalTarget] = ctx.makeObj(canonicalTarget, { minecraft: getMinecraftInstance(ctx) });
			}
			return ctx._overlayObjs[canonicalTarget];
		}
		if (canonicalTarget === "net/minecraft/client/gui/Gui" ||
			canonicalTarget === "net/minecraft/client/gui/Hud") { return getGuiInstance(ctx); }
		if (canonicalTarget === "net/minecraft/client/gui/GuiGraphics" ||
			canonicalTarget === "net/minecraft/client/gui/GuiGraphicsExtractor") { return getGuiGraphicsInstance(ctx); }
		if (canonicalTarget === "net/minecraft/client/gui/components/ChatComponent") { return getGuiInstance(ctx).getChat(); }
		if (canonicalTarget === "com/mojang/blaze3d/platform/Window") { return getWindowInstance(ctx); }
		if (canonicalTarget === "net/minecraft/client/KeyboardHandler") {
			if (!ctx._keyboardHandlerObj) {
				var mcK = getMinecraftInstance(ctx);
				ctx._keyboardHandlerObj = ctx.makeObj("net/minecraft/client/KeyboardHandler", { minecraft: mcK, field_1778: mcK });
			}
			return ctx._keyboardHandlerObj;
		}
		if (canonicalTarget === "net/minecraft/client/MouseHandler") {
			if (!ctx._mouseHandlerObj) {
				var mcM = getMinecraftInstance(ctx);
				ctx._mouseHandlerObj = ctx.makeObj("net/minecraft/client/MouseHandler", { minecraft: mcM, field_1779: mcM, xpos: 0, ypos: 0 });
			}
			return ctx._mouseHandlerObj;
		}
		if (canonicalTarget === "net/minecraft/client/multiplayer/ClientPacketListener") {
			if (!ctx._packetListenerObj) {
				ctx._packetListenerObj = ctx.makeObj("net/minecraft/client/multiplayer/ClientPacketListener", { level: getLevelInstance(ctx) });
			}
			return ctx._packetListenerObj;
		}
		if (canonicalTarget === "net/minecraft/client/server/IntegratedServer" ||
			canonicalTarget === "net/minecraft/server/dedicated/DedicatedServer" ||
			canonicalTarget === "net/minecraft/server/MinecraftServer") {
			if (!ctx._integratedServerObj) {
				ctx._integratedServerObj = ctx.makeObj("net/minecraft/client/server/IntegratedServer", {});
			}
			return ctx._integratedServerObj;
		}
		if (canonicalTarget === "net/minecraft/client/gui/screens/Screen" ||
			canonicalTarget === "net/minecraft/client/gui/screens/TitleScreen" ||
			canonicalTarget === "net/minecraft/client/gui/screens/PauseScreen" ||
			canonicalTarget === "net/minecraft/client/gui/screens/inventory/AbstractContainerScreen") {
			return ctx._cachedScreenObj || makeScreenObj(ctx, canonicalTarget === "net/minecraft/client/gui/screens/inventory/AbstractContainerScreen" ? "InventoryScreen" : "Screen", "Screen");
		}
		if (canonicalTarget === "net/minecraft/tags/TagLoader") {
			if (!ctx._tagLoaderObj) { ctx._tagLoaderObj = ctx.makeObj("net/minecraft/tags/TagLoader", { directory: "tags" }); }
			return ctx._tagLoaderObj;
		}
		if (canonicalTarget === "net/minecraft/server/level/ServerPlayerGameMode") {
			if (!ctx._spgmObj) {
				ctx._spgmObj = ctx.makeObj("net/minecraft/server/level/ServerPlayerGameMode", {
					level: resolveTargetLiveObject(ctx, "net/minecraft/server/level/ServerLevel"),
					player: getPlayerInstance(ctx)
				});
			}
			return ctx._spgmObj;
		}
		if (canonicalTarget === "net/minecraft/server/level/ChunkMap") {
			if (!ctx._chunkMapObj) {
				ctx._chunkMapObj = ctx.makeObj("net/minecraft/server/level/ChunkMap", {
					level: resolveTargetLiveObject(ctx, "net/minecraft/server/level/ServerLevel")
				});
			}
			return ctx._chunkMapObj;
		}
		if (canonicalTarget === "net/minecraft/server/PlayerAdvancements") {
			if (!ctx._playerAdvObj) {
				ctx._playerAdvObj = ctx.makeObj("net/minecraft/server/PlayerAdvancements", { player: getPlayerInstance(ctx) });
			}
			return ctx._playerAdvObj;
		}
		if (canonicalTarget === "net/minecraft/world/inventory/ResultSlot" ||
			canonicalTarget === "net/minecraft/world/inventory/FurnaceResultSlot") {
			if (!ctx._slotObjs) { ctx._slotObjs = Object.create(null); }
			if (!ctx._slotObjs[canonicalTarget]) {
				ctx._slotObjs[canonicalTarget] = ctx.makeObj(canonicalTarget, { player: getPlayerInstance(ctx) });
			}
			return ctx._slotObjs[canonicalTarget];
		}
		return null;
	}

	function createMixinReceiver(ctx, mixinClassName, canonicalTarget, shadows) {
		var rt = ctx.rt;
		var inst = null;
		if (rt && typeof rt.newInstance === "function") {
			try { inst = rt.newInstance(mixinClassName); } catch (e) { inst = null; }
		}
		if (!inst) { inst = { __cls: mixinClassName, __class: mixinClassName, $class: mixinClassName }; }
		else {
			inst.__cls = mixinClassName;
			inst.__class = mixinClassName;
			inst.$class = mixinClassName;
			// Run 0-arg mixin constructor only if defined on the mixin class (abstract mixins extending parameterized targets lack <init>()V)
			if (rt && typeof rt.invokeSpecial === "function") {
				var mxDef = typeof rt._resolveClassNoInit === "function" ? rt._resolveClassNoInit(mixinClassName) : null;
				if (!mxDef || !mxDef.methodDefs || mxDef.methodDefs["<init>()V"]) {
					try { rt.invokeSpecial(inst, mixinClassName, "<init>", "()V", []); } catch (eInit) {}
				}
			}
		}
		// Wire common target live-object properties onto the mixin receiver
		if (canonicalTarget === "net/minecraft/client/multiplayer/ClientPacketListener") {
			inst.minecraft = getMinecraftInstance(ctx);
			inst.level = getLevelInstance(ctx);
			inst.recipes = function () { return resolveTargetLiveObject(ctx, canonicalTarget).recipes(); };
			inst.registryAccess = function () { return resolveTargetLiveObject(ctx, canonicalTarget).registryAccess(); };
		} else if (canonicalTarget === "net/minecraft/client/gui/Gui" || canonicalTarget === "net/minecraft/client/gui/Hud") {
			inst.minecraft = getMinecraftInstance(ctx);
			inst.getCameraPlayer = function () { return getPlayerInstance(ctx); };
			inst.getGuiTicks = function () { return ctx.getGameState(false).tick | 0; };
			inst.getChat = function () { return getGuiInstance(ctx).getChat(); };
		} else if (canonicalTarget === "net/minecraft/client/gui/components/DebugScreenOverlay" ||
			canonicalTarget === "net/minecraft/client/gui/components/BossHealthOverlay" ||
			canonicalTarget === "net/minecraft/client/gui/components/PlayerTabOverlay" ||
			canonicalTarget === "net/minecraft/client/gui/components/ChatComponent") {
			inst.minecraft = getMinecraftInstance(ctx);
		} else if (canonicalTarget === "net/minecraft/server/level/ServerPlayer" ||
			canonicalTarget === "net/minecraft/world/entity/player/Player" ||
			canonicalTarget === "net/minecraft/client/player/LocalPlayer") {
			inst.level = function () {
				return canonicalTarget === "net/minecraft/server/level/ServerPlayer"
					? resolveTargetLiveObject(ctx, "net/minecraft/server/level/ServerLevel")
					: getLevelInstance(ctx);
			};
			inst.serverLevel = function () { return resolveTargetLiveObject(ctx, "net/minecraft/server/level/ServerLevel"); };
		}
		// Mixin classes are woven into their target class on a real JVM, so (Target)(Object)this must pass checkcast.
		if (canonicalTarget) {
			var ifaces = inst.__interfaces ? inst.__interfaces.slice() : [];
			if (ifaces.indexOf(canonicalTarget) < 0) { ifaces.push(canonicalTarget); }
			var isScreenTgt = (canonicalTarget === "net/minecraft/client/gui/screens/Screen" ||
				canonicalTarget === "net/minecraft/client/gui/screens/TitleScreen" ||
				canonicalTarget === "net/minecraft/client/gui/screens/PauseScreen" ||
				canonicalTarget === "net/minecraft/client/gui/screens/inventory/AbstractContainerScreen");
			if (isScreenTgt) {
				if (ifaces.indexOf("net/minecraft/client/gui/screens/Screen") < 0) {
					ifaces.push("net/minecraft/client/gui/screens/Screen");
				}
				if (ifaces.indexOf("net/fabricmc/fabric/impl/client/screen/ScreenExtensions") < 0) {
					ifaces.push("net/fabricmc/fabric/impl/client/screen/ScreenExtensions");
				}
				// Expose Screen & ScreenExtensions helpers directly on the receiver so MixinScreen works as (Screen)(Object)this
				inst.minecraft = getMinecraftInstance(ctx);
				inst.getTitle = function () { return (ctx._cachedScreenObj && ctx._cachedScreenObj.getTitle()) || makeComponentLiteral(ctx, ""); };
				inst.children = function () { return (ctx._cachedScreenObj && ctx._cachedScreenObj.children()) || makeJavaList(ctx, []); };
				inst.toString = function () { return (ctx._cachedScreenObj && ctx._cachedScreenObj._screenName) || canonicalTarget; };
				attachScreenExtensions(inst, ctx);
			}
			inst.__interfaces = ifaces;
		}
		// Wire @Shadow fields (including aliases) dynamically to the live Minecraft target object
		if (shadows && shadows.length) {
			for (var i = 0; i < shadows.length; i++) {
				var shEntry = shadows[i];
				var shName = typeof shEntry === "string" ? shEntry : shEntry.name;
				var shTarget = (typeof shEntry === "object" && shEntry.targetName) ? shEntry.targetName : shName;
				(function (fieldName, tgtFieldName) {
					var mappedName = (rt && typeof rt.resolveMemberAlias === "function")
						? rt.resolveMemberAlias(canonicalTarget, tgtFieldName) : tgtFieldName;
					if (inst.__fields && Object.prototype.hasOwnProperty.call(inst.__fields, fieldName)) {
						delete inst.__fields[fieldName];
					}
					if (inst.__fields && mappedName !== fieldName && Object.prototype.hasOwnProperty.call(inst.__fields, mappedName)) {
						delete inst.__fields[mappedName];
					}
					var shadowDescriptor = {
						enumerable: true, configurable: true,
						get: function () {
							var tgt = resolveTargetLiveObject(ctx, canonicalTarget);
							if (!tgt) { return undefined; }
							if (rt && typeof rt.getField === "function") {
								try { return rt.getField(tgt, canonicalTarget, mappedName, "Ljava/lang/Object;"); } catch (e) {}
							}
							return tgt[mappedName] !== undefined ? tgt[mappedName] : tgt[fieldName];
						},
						set: function (v) {
							var tgt = resolveTargetLiveObject(ctx, canonicalTarget);
							if (!tgt) { return; }
							if (rt && typeof rt.putField === "function") {
								try { rt.putField(tgt, canonicalTarget, mappedName, "Ljava/lang/Object;", v); return; } catch (e) {}
							}
							tgt[mappedName] = v;
						}
					};
					Object.defineProperty(inst, fieldName, shadowDescriptor);
					if (mappedName !== fieldName) {
						Object.defineProperty(inst, mappedName, shadowDescriptor);
					}
				})(shName, shTarget);
			}
		}
		return inst;
	}

	// Reusable depth-2 CallbackInfo / CallbackInfoReturnable pools (re-entrancy safe, zero hot alloc)
	function acquireCi(ctx, id) {
		var d = ctx._ciDepth++;
		if (d < 2) {
			if (!ctx._ciPool) {
				ctx._ciPool = [
					ctx.makeObj("org/spongepowered/asm/mixin/injection/callback/CallbackInfo", { _id: "", _cancellable: true, _cancelled: false }),
					ctx.makeObj("org/spongepowered/asm/mixin/injection/callback/CallbackInfo", { _id: "", _cancellable: true, _cancelled: false })
				];
			}
			var ci = ctx._ciPool[d];
			ci._id = id;
			ci._cancellable = true;
			ci._cancelled = false;
			return ci;
		}
		return ctx.makeObj("org/spongepowered/asm/mixin/injection/callback/CallbackInfo", { _id: id, _cancellable: true, _cancelled: false });
	}

	function releaseCi(ctx) {
		ctx._ciDepth--;
	}

	function acquireCir(ctx, id, initVal) {
		var d = ctx._cirDepth++;
		if (d < 2) {
			if (!ctx._cirPool) {
				ctx._cirPool = [
					ctx.makeObj("org/spongepowered/asm/mixin/injection/callback/CallbackInfoReturnable", { _id: "", _cancellable: true, _cancelled: false, _returnValue: null, _hasReturnValue: false }),
					ctx.makeObj("org/spongepowered/asm/mixin/injection/callback/CallbackInfoReturnable", { _id: "", _cancellable: true, _cancelled: false, _returnValue: null, _hasReturnValue: false })
				];
			}
			var cir = ctx._cirPool[d];
			cir._id = id;
			cir._cancellable = true;
			cir._cancelled = false;
			cir._returnValue = initVal;
			cir._hasReturnValue = false;
			return cir;
		}
		return ctx.makeObj("org/spongepowered/asm/mixin/injection/callback/CallbackInfoReturnable", {
			_id: id, _cancellable: true, _cancelled: false, _returnValue: initVal, _hasReturnValue: false
		});
	}

	function releaseCir(ctx) {
		var d = --ctx._cirDepth;
		if (d >= 0 && d < 2 && ctx._cirPool && ctx._cirPool[d]) {
			ctx._cirPool[d]._returnValue = null;
		}
	}

	// Pre-compiled Mixin parameter plan opcodes (parsed ONCE at attachMixins time)
	var MP_CI = 1, MP_CIR = 2, MP_MOD_RET = 3, MP_GG = 4, MP_DT = 5, MP_COMP = 6,
		MP_STR = 7, MP_CAM = 8, MP_MC = 9, MP_SCR = 10, MP_LONG1 = 11, MP_LONG0 = 12,
		MP_KEY_0 = 13, MP_KEY_1 = 14, MP_KEY_2 = 15, MP_KEY_3 = 16,
		MP_MOUSE_0 = 17, MP_MOUSE_1 = 18, MP_MOUSE_2 = 19,
		MP_SCROLL_0 = 20, MP_SCROLL_1 = 21, MP_HUD_DELTA = 22,
		MP_FOV_NUM = 23, MP_GAMMA_NUM = 24, MP_ONE = 25, MP_ZERO = 26, MP_NULL = 27,
		MP_KEY_EVENT = 28, MP_MOUSE_INFO = 29, MP_HAND = 30, MP_ITEMSTACK = 31,
		MP_PLAYER = 32, MP_LEVEL = 33, MP_FONT = 34, MP_LIST = 35, MP_MAP = 36,
		MP_BLOCKPOS = 37, MP_DAMAGE = 38, MP_TOAST_MGR = 39, MP_SCR_W = 40, MP_SCR_H = 41,
		MP_IS_KEY = 42, MP_PACKET_RECIPES = 43, MP_PACKET_TAGS = 44, MP_PACKET_LOGIN = 45,
		MP_PACKET_RESPAWN = 46, MP_CONN = 47, MP_PACKET_RB_ADD = 48, MP_PACKET_RB_REM = 49,
		MP_LOCAL_REF = 50, MP_LOCAL_INT_REF = 51, MP_LOCAL_FLOAT_REF = 52, MP_LOCAL_DOUBLE_REF = 53,
		MP_LOCAL_BOOL_REF = 54, MP_LOCAL_LONG_REF = 55, MP_OPERATION = 56,
		MP_TOOLTIP_X = 57, MP_TOOLTIP_Y = 58, MP_TURN_VAL = 59,
		MP_RUNNABLE = 60, MP_HOLDER = 61, MP_SERVER_PLAYER = 62,
		MP_LOCAL_SHORT_REF = 63, MP_LOCAL_BYTE_REF = 64, MP_LOCAL_CHAR_REF = 65,
		MP_ARGS = 66, MP_FOG_DATA = 67, MP_SOUND = 68;

	function compileMixinParamPlan(desc, hookName, kind) {
		var params = parseJvmParamTypes(desc);
		var codes = new Uint8Array(params.length);
		var needsCi = false;
		var needsCir = false;
		var numSeen = 0;
		var isValMod = (kind === "ModifyReturnValue" || kind === "ModifyExpressionValue" || kind === "ModifyArg" || kind === "ModifyVariable" || kind === "ModifyConstant");
		for (var i = 0; i < params.length; i++) {
			var p = params[i];
			if (p === "Lorg/spongepowered/asm/mixin/injection/callback/CallbackInfo;") {
				codes[i] = MP_CI;
				needsCi = true;
			} else if (p === "Lorg/spongepowered/asm/mixin/injection/callback/CallbackInfoReturnable;") {
				codes[i] = MP_CIR;
				needsCir = true;
			} else if (p === "Lorg/spongepowered/asm/mixin/injection/invoke/arg/Args;") {
				codes[i] = MP_ARGS;
			} else if (isValMod && i === 0) {
				codes[i] = MP_MOD_RET;
			} else if (p === "Lnet/minecraft/client/gui/GuiGraphics;" || p === "Lnet/minecraft/class_332;" || p === "Lnet/minecraft/client/gui/GuiGraphicsExtractor;") {
				codes[i] = MP_GG;
			} else if (p === "Lnet/minecraft/client/DeltaTracker;" || p === "Lnet/minecraft/class_9779;") {
				codes[i] = MP_DT;
			} else if (p === "Lnet/minecraft/network/chat/Component;" || p === "Lnet/minecraft/class_2561;") {
				codes[i] = MP_COMP;
			} else if (p === "Ljava/lang/String;") {
				codes[i] = MP_STR;
			} else if (p === "Lnet/minecraft/client/Camera;" || p === "Lnet/minecraft/class_4184;") {
				codes[i] = MP_CAM;
			} else if (p === "Lnet/minecraft/client/Minecraft;" || p === "Lnet/minecraft/class_310;") {
				codes[i] = MP_MC;
			} else if (p === "Lnet/minecraft/client/gui/screens/Screen;" || p === "Lnet/minecraft/class_437;" ||
				p === "Lnet/minecraft/client/gui/screens/inventory/AbstractContainerScreen;") {
				codes[i] = MP_SCR;
			} else if (p === "Lnet/minecraft/client/renderer/fog/FogData;") {
				codes[i] = MP_FOG_DATA;
			} else if (p === "Lnet/minecraft/client/resources/sounds/SoundInstance;") {
				codes[i] = MP_SOUND;
			} else if (p === "Lnet/minecraft/client/input/KeyEvent;") {
				codes[i] = MP_KEY_EVENT;
			} else if (p === "Lnet/minecraft/client/input/MouseButtonInfo;") {
				codes[i] = MP_MOUSE_INFO;
			} else if (p === "Lnet/minecraft/world/InteractionHand;") {
				codes[i] = MP_HAND;
			} else if (p === "Lnet/minecraft/world/item/ItemStack;") {
				codes[i] = MP_ITEMSTACK;
			} else if (p === "Lnet/minecraft/server/level/ServerPlayer;") {
				codes[i] = MP_SERVER_PLAYER;
			} else if (p === "Lnet/minecraft/world/entity/player/Player;" || p === "Lnet/minecraft/client/player/LocalPlayer;" ||
				p === "Lnet/minecraft/world/entity/LivingEntity;" ||
				p === "Lnet/minecraft/world/entity/Entity;") {
				codes[i] = MP_PLAYER;
			} else if (p === "Ljava/lang/Runnable;") {
				codes[i] = MP_RUNNABLE;
			} else if (p === "Lnet/minecraft/core/Holder;" || p === "Lnet/minecraft/core/Holder$Reference;") {
				codes[i] = MP_HOLDER;
			} else if (p === "Lnet/minecraft/world/level/Level;" || p === "Lnet/minecraft/client/multiplayer/ClientLevel;" ||
				p === "Lnet/minecraft/server/level/ServerLevel;" || p === "Lnet/minecraft/world/level/LevelAccessor;" ||
				p === "Lnet/minecraft/world/level/LevelReader;") {
				codes[i] = MP_LEVEL;
			} else if (p === "Lnet/minecraft/client/gui/Font;") {
				codes[i] = MP_FONT;
			} else if (p === "Ljava/util/List;") {
				codes[i] = MP_LIST;
			} else if (p === "Ljava/util/Map;") {
				codes[i] = MP_MAP;
			} else if (p === "Lnet/minecraft/core/BlockPos;") {
				codes[i] = MP_BLOCKPOS;
			} else if (p === "Lnet/minecraft/world/damagesource/DamageSource;") {
				codes[i] = MP_DAMAGE;
			} else if (p === "Lnet/minecraft/client/gui/components/toasts/ToastManager;") {
				codes[i] = MP_TOAST_MGR;
			} else if (p === "Lnet/minecraft/network/protocol/game/ClientboundUpdateRecipesPacket;") {
				codes[i] = MP_PACKET_RECIPES;
			} else if (p === "Lnet/minecraft/network/protocol/game/ClientboundRecipeBookAddPacket;") {
				codes[i] = MP_PACKET_RB_ADD;
			} else if (p === "Lnet/minecraft/network/protocol/game/ClientboundRecipeBookRemovePacket;") {
				codes[i] = MP_PACKET_RB_REM;
			} else if (p === "Lnet/minecraft/network/protocol/common/ClientboundUpdateTagsPacket;") {
				codes[i] = MP_PACKET_TAGS;
			} else if (p === "Lnet/minecraft/network/protocol/game/ClientboundLoginPacket;") {
				codes[i] = MP_PACKET_LOGIN;
			} else if (p === "Lnet/minecraft/network/protocol/game/ClientboundRespawnPacket;") {
				codes[i] = MP_PACKET_RESPAWN;
			} else if (p === "Lnet/minecraft/client/multiplayer/ClientPacketListener;") {
				codes[i] = MP_CONN;
			} else if (p === "Lcom/llamalad7/mixinextras/sugar/ref/LocalRef;") {
				codes[i] = MP_LOCAL_REF;
			} else if (p === "Lcom/llamalad7/mixinextras/sugar/ref/LocalIntRef;") {
				codes[i] = MP_LOCAL_INT_REF;
			} else if (p === "Lcom/llamalad7/mixinextras/sugar/ref/LocalShortRef;") {
				codes[i] = MP_LOCAL_SHORT_REF;
			} else if (p === "Lcom/llamalad7/mixinextras/sugar/ref/LocalByteRef;") {
				codes[i] = MP_LOCAL_BYTE_REF;
			} else if (p === "Lcom/llamalad7/mixinextras/sugar/ref/LocalCharRef;") {
				codes[i] = MP_LOCAL_CHAR_REF;
			} else if (p === "Lcom/llamalad7/mixinextras/sugar/ref/LocalFloatRef;") {
				codes[i] = MP_LOCAL_FLOAT_REF;
			} else if (p === "Lcom/llamalad7/mixinextras/sugar/ref/LocalDoubleRef;") {
				codes[i] = MP_LOCAL_DOUBLE_REF;
			} else if (p === "Lcom/llamalad7/mixinextras/sugar/ref/LocalBooleanRef;") {
				codes[i] = MP_LOCAL_BOOL_REF;
			} else if (p === "Lcom/llamalad7/mixinextras/sugar/ref/LocalLongRef;") {
				codes[i] = MP_LOCAL_LONG_REF;
			} else if (p === "Lcom/llamalad7/mixinextras/injector/wrapoperation/Operation;") {
				codes[i] = MP_OPERATION;
			} else if (hookName === "isKeyDown" && p === "I") {
				codes[i] = MP_IS_KEY;
			} else if (hookName === "screenInit" && p === "I") {
				var sis = numSeen++;
				codes[i] = sis === 0 ? MP_SCR_W : (sis === 1 ? MP_SCR_H : MP_ZERO);
			} else if (hookName === "key" && (p === "I" || p === "J")) {
				if (p === "J") { codes[i] = MP_LONG1; }
				else {
					var ks = numSeen++;
					codes[i] = ks === 0 ? MP_KEY_0 : (ks === 1 ? MP_KEY_1 : (ks === 2 ? MP_KEY_2 : (ks === 3 ? MP_KEY_3 : MP_ZERO)));
				}
			} else if (hookName === "mouse" && (p === "I" || p === "J")) {
				if (p === "J") { codes[i] = MP_LONG1; }
				else {
					var ms = numSeen++;
					codes[i] = ms === 0 ? MP_MOUSE_0 : (ms === 1 ? MP_MOUSE_1 : (ms === 2 ? MP_MOUSE_2 : MP_ZERO));
				}
			} else if (hookName === "scroll" && (p === "D" || p === "J")) {
				if (p === "J") { codes[i] = MP_LONG1; }
				else {
					var ss = numSeen++;
					codes[i] = ss === 0 ? MP_SCROLL_0 : (ss === 1 ? MP_SCROLL_1 : MP_ZERO);
				}
			} else if ((hookName === "hudRender" || hookName === "debugHudRender" || hookName === "containerRender" ||
				hookName === "frameStart" || hookName === "frameEnd" || hookName === "worldRenderStart" ||
				hookName === "worldRenderEnd" || hookName === "levelExtract") && p === "F") {
				codes[i] = MP_HUD_DELTA;
			} else if (hookName === "tooltipRender" && p === "I") {
				var tts = numSeen++;
				codes[i] = tts === 0 ? MP_TOOLTIP_X : (tts === 1 ? MP_TOOLTIP_Y : MP_ZERO);
			} else if (hookName === "mouseTurn" && (p === "D" || p === "F")) {
				codes[i] = MP_TURN_VAL;
			} else if (hookName === "fovModifier" && (p === "F" || p === "D")) {
				codes[i] = MP_FOV_NUM;
			} else if (hookName === "fovModifier" && p === "Z") {
				codes[i] = MP_ONE;
			} else if (hookName === "gammaModifier" && (p === "F" || p === "D")) {
				codes[i] = MP_GAMMA_NUM;
			} else if (p === "Z" || p === "I" || p === "F" || p === "D" || p === "B" || p === "S" || p === "C") {
				codes[i] = MP_ZERO;
			} else if (p === "J") {
				codes[i] = MP_LONG0;
			} else {
				codes[i] = MP_NULL;
			}
		}
		var retIdx = desc ? desc.lastIndexOf(")") : -1;
		var retDesc = retIdx >= 0 ? desc.slice(retIdx + 1) : "V";
		return { codes: codes, length: params.length, needsCi: needsCi, needsCir: needsCir, hookName: hookName, retDesc: retDesc };
	}

	function fillMixinArgs(ctx, plan, outArr, offset, ev, ciObj) {
		var codes = plan.codes;
		var len = plan.length;
		var hkName = plan.hookName;
		for (var i = 0; i < len; i++) {
			var code = codes[i];
			var val;
			switch (code) {
				case MP_CI:
				case MP_CIR:
					val = ciObj; break;
				case MP_ARGS:
					val = ctx.makeObj("org/spongepowered/asm/mixin/injection/invoke/arg/Args", { _values: (ev && Array.isArray(ev.args)) ? ev.args : [] }); break;
				case MP_MOD_RET:
					val = (ev && ev.value !== undefined) ? ev.value : (hkName === "fovModifier" ? (ctx.getGameState(false).fov || 70) : (hkName === "gammaModifier" ? (ctx.getGameState(false).gamma || 0.5) : 0));
					break;
				case MP_GG:
					val = (ev && ev.guiGraphics) || getGuiGraphicsInstance(ctx); break;
				case MP_DT:
					val = (ev && ev.deltaTracker) || getDeltaTrackerInstance(ctx, ev && ev.tickDelta); break;
				case MP_COMP:
					val = makeComponentLiteral(ctx, ev && ev.message != null ? ev.message : ""); break;
				case MP_STR:
					val = ev && ev.message != null ? String(ev.message) : ""; break;
				case MP_CAM:
					val = getCameraInstance(ctx); break;
				case MP_MC:
					val = getMinecraftInstance(ctx); break;
				case MP_SCR:
					val = (ev && ev.screenObj) || makeScreenObj(ctx, ev && ev.screen, ev && ev.title); break;
				case MP_FOG_DATA:
					val = (ev && ev.fogData) || ctx.makeObj("net/minecraft/client/renderer/fog/FogData", {}); break;
				case MP_SOUND:
					val = (ev && ev.sound) || ctx.makeObj("net/minecraft/client/resources/sounds/SoundInstance", {}); break;
				case MP_KEY_EVENT:
					val = ctx.makeObj("net/minecraft/client/input/KeyEvent", {
						key: ev ? (ev.key | 0) : 0, scancode: ev ? (ev.scancode | 0) : 0, modifiers: ev ? (ev.modifiers | 0) : 0
					});
					break;
				case MP_MOUSE_INFO:
					val = ctx.makeObj("net/minecraft/client/input/MouseButtonInfo", {
						button: ev ? (ev.button | 0) : 0, modifiers: ev ? (ev.modifiers | 0) : 0
					});
					break;
				case MP_HAND:
					val = (ctx.nativeDefs["net/minecraft/world/InteractionHand"] && ctx.nativeDefs["net/minecraft/world/InteractionHand"].statics.MAIN_HAND) || null;
					break;
				case MP_ITEMSTACK:
					val = (ev && ev.itemStack) || ctx.emptyItemStack; break;
				case MP_PLAYER:
					val = (ev && (ev.entity || ev.player)) || getPlayerInstance(ctx) || getOrCreatePlayerInstance(ctx); break;
				case MP_SERVER_PLAYER:
					val = (ev && ev.serverPlayer) || (ev && ev.player) || getServerPlayerInstance(ctx); break;
				case MP_RUNNABLE:
					val = (ev && ev.runnable) || ctx.makeObj("java/lang/Runnable", { run: NOOP_FN }); break;
				case MP_HOLDER:
					val = (ev && ev.holder) || ctx.makeObj("net/minecraft/core/Holder$Direct", {
						_val: ctx.makeObj("net/minecraft/world/effect/MobEffect", { _name: "unknown" })
					}); break;
				case MP_LEVEL:
					val = (ev && ev.level) || getLevelInstance(ctx); break;
				case MP_FONT:
					val = getFontInstance(ctx); break;
				case MP_LIST:
					val = (ev && ev.list) || makeJavaList(ctx, []); break;
				case MP_MAP:
					val = (ev && ev.map) || makeJavaMap(ctx); break;
				case MP_BLOCKPOS:
					val = (ev && ev.pos) || makeBlockPosObj(ctx, 0, 64, 0); break;
				case MP_DAMAGE:
					val = (ev && ev.damageSource) || ctx.makeObj("net/minecraft/world/damagesource/DamageSource", { _msgId: "generic" }); break;
				case MP_TOAST_MGR:
					val = (ev && ev.toastManager) || ctx.makeObj("net/minecraft/client/gui/components/toasts/ToastManager", {}); break;
				case MP_SCR_W:
					val = getWindowInstance(ctx).getGuiScaledWidth() | 0; break;
				case MP_SCR_H:
					val = getWindowInstance(ctx).getGuiScaledHeight() | 0; break;
				case MP_IS_KEY:
					val = ev ? (ev.key | 0) : 0; break;
				case MP_PACKET_RECIPES:
					val = (ev && ev.packet) || ctx.makeObj("net/minecraft/network/protocol/game/ClientboundUpdateRecipesPacket", {}); break;
				case MP_PACKET_RB_ADD:
					val = (ev && ev.packet) || ctx.makeObj("net/minecraft/network/protocol/game/ClientboundRecipeBookAddPacket", {}); break;
				case MP_PACKET_RB_REM:
					val = (ev && ev.packet) || ctx.makeObj("net/minecraft/network/protocol/game/ClientboundRecipeBookRemovePacket", {}); break;
				case MP_PACKET_TAGS:
					val = (ev && ev.packet) || ctx.makeObj("net/minecraft/network/protocol/common/ClientboundUpdateTagsPacket", {}); break;
				case MP_PACKET_LOGIN:
					val = (ev && ev.packet) || ctx.makeObj("net/minecraft/network/protocol/game/ClientboundLoginPacket", {}); break;
				case MP_PACKET_RESPAWN:
					val = (ev && ev.packet) || ctx.makeObj("net/minecraft/network/protocol/game/ClientboundRespawnPacket", {}); break;
				case MP_CONN:
					val = resolveTargetLiveObject(ctx, "net/minecraft/client/multiplayer/ClientPacketListener"); break;
				case MP_LOCAL_REF:
					val = ctx.makeObj("com/llamalad7/mixinextras/sugar/ref/LocalRef", { _val: (ev && ev.value !== undefined) ? ev.value : null }); break;
				case MP_LOCAL_INT_REF:
					val = ctx.makeObj("com/llamalad7/mixinextras/sugar/ref/LocalIntRef", { _val: 0 }); break;
				case MP_LOCAL_SHORT_REF:
					val = ctx.makeObj("com/llamalad7/mixinextras/sugar/ref/LocalShortRef", { _val: 0 }); break;
				case MP_LOCAL_BYTE_REF:
					val = ctx.makeObj("com/llamalad7/mixinextras/sugar/ref/LocalByteRef", { _val: 0 }); break;
				case MP_LOCAL_CHAR_REF:
					val = ctx.makeObj("com/llamalad7/mixinextras/sugar/ref/LocalCharRef", { _val: 0 }); break;
				case MP_LOCAL_FLOAT_REF:
					val = ctx.makeObj("com/llamalad7/mixinextras/sugar/ref/LocalFloatRef", { _val: 0 }); break;
				case MP_LOCAL_DOUBLE_REF:
					val = ctx.makeObj("com/llamalad7/mixinextras/sugar/ref/LocalDoubleRef", { _val: 0 }); break;
				case MP_LOCAL_BOOL_REF:
					val = ctx.makeObj("com/llamalad7/mixinextras/sugar/ref/LocalBooleanRef", { _val: false }); break;
				case MP_LOCAL_LONG_REF:
					val = ctx.makeObj("com/llamalad7/mixinextras/sugar/ref/LocalLongRef", { _val: makeLong(ctx, 0) }); break;
				case MP_OPERATION:
					val = ctx.makeObj("com/llamalad7/mixinextras/injector/wrapoperation/Operation", {
						_orig: function () {
							if (ev && ev.value !== undefined) { return ev.value; }
							var rd = plan.retDesc;
							var rt0 = ctx.rt;
							if (rd === "I" || rd === "S" || rd === "B" || rd === "C") { return { __cls: "java/lang/Integer", _numValue: 0, value: 0 }; }
							if (rd === "Z") { return (rt0 && rt0._boolFalse) || { __cls: "java/lang/Boolean", value: 0 }; }
							if (rd === "F") { return { __cls: "java/lang/Float", _numValue: 0, value: 0 }; }
							if (rd === "D") { return { __cls: "java/lang/Double", _numValue: 0, value: 0 }; }
							if (rd === "J") { return { __cls: "java/lang/Long", _numValue: 0n, value: 0n }; }
							return null;
						}
					});
					break;
				case MP_LONG1:
					val = makeLong(ctx, 1); break;
				case MP_LONG0:
					val = makeLong(ctx, 0); break;
				case MP_KEY_0:
					val = ev ? (ev.key | 0) : 0; break;
				case MP_KEY_1:
					val = ev ? (ev.scancode | 0) : 0; break;
				case MP_KEY_2:
					val = ev ? (ev.action | 0) : 0; break;
				case MP_KEY_3:
					val = ev ? (ev.modifiers | 0) : 0; break;
				case MP_MOUSE_0:
					val = ev ? (ev.button | 0) : 0; break;
				case MP_MOUSE_1:
					val = ev ? (ev.action | 0) : 0; break;
				case MP_MOUSE_2:
					val = ev ? (ev.modifiers | 0) : 0; break;
				case MP_SCROLL_0:
					val = ev ? toNum(ev.horizontal) : 0; break;
				case MP_SCROLL_1:
					val = ev ? toNum(ev.vertical) : 0; break;
				case MP_HUD_DELTA:
					val = Math.fround((ev && ev.tickDelta) || 0); break;
				case MP_FOV_NUM:
					val = (ev && ev.value !== undefined) ? toNum(ev.value) : (ctx.getGameState(false).fov || 70); break;
				case MP_GAMMA_NUM:
					val = (ev && ev.value !== undefined) ? toNum(ev.value) : (ctx.getGameState(false).gamma || 0.5); break;
				case MP_TOOLTIP_X:
					val = ev ? (ev.x | 0) : 0; break;
				case MP_TOOLTIP_Y:
					val = ev ? (ev.y | 0) : 0; break;
				case MP_TURN_VAL:
					val = (ev && ev.value !== undefined) ? toNum(ev.value) : 1.0; break;
				case MP_ONE:
					val = 1; break;
				case MP_ZERO:
					val = 0; break;
				default:
					val = null; break;
			}
			outArr[offset + i] = val;
		}
	}

	function boxJvmValueForDesc(ctx, rt, val, desc) {
		if (!desc || desc === "V" || desc.charAt(0) === "L" || desc.charAt(0) === "[") { return val; }
		if (desc === "Z") { return toBool(val) ? ((rt && rt._boolTrue) || { __cls: "java/lang/Boolean", _boolValue: true, value: 1 }) : ((rt && rt._boolFalse) || { __cls: "java/lang/Boolean", _boolValue: false, value: 0 }); }
		if (desc === "I") { var iv = toInt(val); return (rt && rt._boxInt) ? rt._boxInt(iv) : { __cls: "java/lang/Integer", _numValue: iv, value: iv }; }
		if (desc === "B") { var bv = (toInt(val) << 24) >> 24; return (rt && rt._boxByte) ? rt._boxByte(bv) : { __cls: "java/lang/Byte", _numValue: bv, value: bv }; }
		if (desc === "S") { var sv = (toInt(val) << 16) >> 16; return (rt && rt._boxShort) ? rt._boxShort(sv) : { __cls: "java/lang/Short", _numValue: sv, value: sv }; }
		if (desc === "C") { var cv = toCharCode(val); return (rt && rt._boxChar) ? rt._boxChar(cv) : { __cls: "java/lang/Character", _charValue: cv, value: cv }; }
		if (desc === "F") { var fv = Math.fround(toNum(val)); return (rt && rt._boxFloat) ? rt._boxFloat(fv) : { __cls: "java/lang/Float", _numValue: fv, value: fv }; }
		if (desc === "D") { var dv = toNum(val); return (rt && rt._boxDouble) ? rt._boxDouble(dv) : { __cls: "java/lang/Double", _numValue: dv, value: dv }; }
		if (desc === "J") { var jv = makeLong(ctx, val); return (rt && rt._boxLong) ? rt._boxLong(jv) : { __cls: "java/lang/Long", _numValue: jv, value: jv }; }
		return val;
	}

	function unboxJvmValueForDesc(ctx, val, desc) {
		if (!desc || desc === "V" || desc.charAt(0) === "L" || desc.charAt(0) === "[") { return val; }
		if (desc === "Z") { return toBool(val) ? 1 : 0; }
		if (desc === "I") { return toInt(val); }
		if (desc === "B") { return (toInt(val) << 24) >> 24; }
		if (desc === "S") { return (toInt(val) << 16) >> 16; }
		if (desc === "C") { return toCharCode(val); }
		if (desc === "F") { return Math.fround(toNum(val)); }
		if (desc === "D") { return toNum(val); }
		if (desc === "J") { return makeLong(ctx, val); }
		return val;
	}

	function localRefInnerDesc(refCls) {
		if (refCls === "com/llamalad7/mixinextras/sugar/ref/LocalIntRef") { return "I"; }
		if (refCls === "com/llamalad7/mixinextras/sugar/ref/LocalFloatRef") { return "F"; }
		if (refCls === "com/llamalad7/mixinextras/sugar/ref/LocalDoubleRef") { return "D"; }
		if (refCls === "com/llamalad7/mixinextras/sugar/ref/LocalBooleanRef") { return "Z"; }
		if (refCls === "com/llamalad7/mixinextras/sugar/ref/LocalLongRef") { return "J"; }
		if (refCls === "com/llamalad7/mixinextras/sugar/ref/LocalShortRef") { return "S"; }
		if (refCls === "com/llamalad7/mixinextras/sugar/ref/LocalByteRef") { return "B"; }
		if (refCls === "com/llamalad7/mixinextras/sugar/ref/LocalCharRef") { return "C"; }
		return "Ljava/lang/Object;";
	}

	function resolveLocalSlotForWeave(mCtx, spec, wantDesc, pc) {
		var meta = mCtx && mCtx.meta;
		if (!meta) { return -1; }
		var idx = spec && typeof spec.index === "number" ? spec.index : -1;
		if (idx >= 0) { return idx; }
		var ord = spec && typeof spec.ordinal === "number" ? spec.ordinal : -1;
		var argsOnly = !!(spec && spec.argsOnly);
		var names = (spec && Array.isArray(spec.names) && spec.names.length > 0) ? spec.names : null;
		var isWildObj = (wantDesc === "Ljava/lang/Object;");
		var lvt = meta.lvt;
		if (!argsOnly && Array.isArray(lvt) && lvt.length > 0) {
			if (names) {
				for (var ni = 0; ni < lvt.length; ni++) {
					var le = lvt[ni];
					var leSlot = typeof le.slot === "number" ? le.slot : le.index;
					if (names.indexOf(le.name) >= 0 && typeof leSlot === "number") {
						if (pc === undefined || pc < 0 || (pc >= le.startPc && pc <= le.startPc + le.length)) {
							return leSlot;
						}
					}
				}
				for (var ni2 = 0; ni2 < lvt.length; ni2++) {
					var le2 = lvt[ni2];
					var le2Slot = typeof le2.slot === "number" ? le2.slot : le2.index;
					if (names.indexOf(le2.name) >= 0 && typeof le2Slot === "number") { return le2Slot; }
				}
			}
			var seen = 0;
			var matchedSlots = [];
			for (var li = 0; li < lvt.length; li++) {
				var e = lvt[li];
				var eSlot = typeof e.slot === "number" ? e.slot : e.index;
				if (typeof eSlot !== "number") { continue; }
				if (e.name === "this" && eSlot === 0 && !meta.isStatic) { continue; }
				if (isWildObj ? (e.descriptor && (e.descriptor.charAt(0) === "L" || e.descriptor.charAt(0) === "[")) : (e.descriptor === wantDesc)) {
					if (matchedSlots.indexOf(eSlot) < 0) {
						matchedSlots.push(eSlot);
						if (ord < 0 || seen === ord) { return eSlot; }
						seen++;
					}
				}
			}
		}
		var pDescs = meta.paramDescs || [];
		var pSlots = meta.paramSlots || [];
		var pSeen = 0;
		for (var pi = 0; pi < pDescs.length; pi++) {
			var pd = pDescs[pi];
			if (isWildObj ? (pd && (pd.charAt(0) === "L" || pd.charAt(0) === "[")) : (pd === wantDesc)) {
				if (ord < 0 || pSeen === ord) { return pSlots[pi]; }
				pSeen++;
			}
		}
		return pSlots.length > 0 ? pSlots[0] : (meta.isStatic ? 0 : 1);
	}

	function getOrCreateShareRef(ctx, mCtx, shareInfo, refCls, mixinName) {
		if (!mCtx.shares) { mCtx.shares = Object.create(null); }
		var key = (shareInfo.namespace || mixinName || "") + ":" + (shareInfo.value || "default");
		if (!mCtx.shares[key]) {
			var cls = refCls || "com/llamalad7/mixinextras/sugar/ref/LocalRef";
			var initVal = cls === "com/llamalad7/mixinextras/sugar/ref/LocalRef" ? null :
				(cls === "com/llamalad7/mixinextras/sugar/ref/LocalBooleanRef" ? false :
					(cls === "com/llamalad7/mixinextras/sugar/ref/LocalLongRef" ? makeLong(ctx, 0) : 0));
			mCtx.shares[key] = ctx.makeObj(cls, { _val: initVal });
		}
		return mCtx.shares[key];
	}

	function isPlatformOrMcClass(clsName) {
		if (!clsName) { return false; }
		return clsName.indexOf("net/minecraft/") === 0 ||
			clsName.indexOf("com/mojang/") === 0 ||
			clsName.indexOf("net/fabricmc/") === 0 ||
			clsName.indexOf("java/") === 0 ||
			clsName.indexOf("javax/") === 0 ||
			clsName.indexOf("org/lwjgl/") === 0 ||
			clsName.indexOf("com/google/") === 0 ||
			clsName.indexOf("it/unimi/") === 0 ||
			clsName.indexOf("io/netty/") === 0 ||
			clsName.indexOf("org/apache/") === 0 ||
			clsName.indexOf("org/slf4j/") === 0 ||
			clsName.indexOf("org/joml/") === 0;
	}

	function evaluateRestrictionAnno(ctx, clsInfo) {
		var restAnn = findAnnotation(clsInfo, [
			"me/fallenbreath/conditionalmixin/api/annotation/Restriction",
			"Restriction"
		]);
		if (!restAnn) { return true; }
		function checkCond(cond) {
			if (!cond || typeof cond !== "object") { return true; }
			var cid = unwrapAnnoStrings(annoVal(cond, "value"))[0] || "";
			if (!cid) { return true; }
			return typeof ctx.isModIdLoaded === "function" ? ctx.isModIdLoaded(cid) : false;
		}
		var req = annoVal(restAnn, "require");
		if (Array.isArray(req)) {
			for (var ri = 0; ri < req.length; ri++) {
				if (!checkCond(req[ri])) { return false; }
			}
		} else if (req && typeof req === "object") {
			if (!checkCond(req)) { return false; }
		}
		var conf = annoVal(restAnn, "conflict");
		if (Array.isArray(conf)) {
			for (var ci = 0; ci < conf.length; ci++) {
				if (checkCond(conf[ci])) { return false; }
			}
		} else if (conf && typeof conf === "object") {
			if (checkCond(conf)) { return false; }
		}
		return true;
	}

	function attachMixinsImpl(rt, modRecord, mixinConfigs, parsedClasses) {
		var ctx = (rt && rt.__bridgeCtx) || activeBridgeCtx || buildBridgeContext(rt);
		var attached = [];
		var unsupported = [];
		var skipped = [];
		var modId = (modRecord && (modRecord.id || modRecord.file || modRecord.name)) || "unknown";

		// Normalize parsedClasses into a map by internal name
		var classMap = Object.create(null);
		if (parsedClasses) {
			if (typeof parsedClasses.forEach === "function" && !Array.isArray(parsedClasses)) {
				parsedClasses.forEach(function (v, k) {
					var cn = normalizeAnnoType(k || (v && (v.name || v.thisClass)));
					if (cn) { classMap[cn] = v; }
				});
			} else if (Array.isArray(parsedClasses)) {
				for (var pi = 0; pi < parsedClasses.length; pi++) {
					var pc = parsedClasses[pi];
					var cnA = normalizeAnnoType(pc && (pc.name || pc.thisClass));
					if (cnA) { classMap[cnA] = pc; }
				}
			} else if (typeof parsedClasses === "object") {
				var pks = Object.keys(parsedClasses);
				for (var pk = 0; pk < pks.length; pk++) {
					var cnO = normalizeAnnoType(pks[pk]);
					classMap[cnO] = parsedClasses[pks[pk]];
				}
			}
		}

		// Determine candidate mixin class names, refmap tables, server-only lists, and IMixinConfigPlugin instances
		var candidateNames = [];
		var seenCandidates = Object.create(null);
		var serverOnlySet = Object.create(null);
		var refmapByMixin = Object.create(null);
		var pluginByMixin = Object.create(null);
		function addCand(name, pluginRec) {
			var norm = normalizeAnnoType(name);
			if (!norm) { return; }
			if (pluginRec && !pluginByMixin[norm]) { pluginByMixin[norm] = pluginRec; }
			if (!seenCandidates[norm]) { seenCandidates[norm] = true; candidateNames.push(norm); }
		}
		function recordRefmap(rm) {
			if (!rm || typeof rm !== "object") { return; }
			var buckets = [];
			if (rm.mappings && typeof rm.mappings === "object") { buckets.push(rm.mappings); }
			if (rm.data && typeof rm.data === "object") {
				var dKeys = Object.keys(rm.data);
				for (var di = 0; di < dKeys.length; di++) {
					if (rm.data[dKeys[di]] && typeof rm.data[dKeys[di]] === "object") { buckets.push(rm.data[dKeys[di]]); }
				}
			}
			for (var bi = 0; bi < buckets.length; bi++) {
				var b = buckets[bi];
				var mKeys = Object.keys(b);
				for (var mi2 = 0; mi2 < mKeys.length; mi2++) {
					var mn = normalizeAnnoType(mKeys[mi2]);
					if (!refmapByMixin[mn]) { refmapByMixin[mn] = Object.create(null); }
					Object.assign(refmapByMixin[mn], b[mKeys[mi2]]);
				}
			}
		}

		if (Array.isArray(mixinConfigs)) {
			for (var mci = 0; mci < mixinConfigs.length; mci++) {
				var entry = mixinConfigs[mci];
				if (typeof entry === "string") {
					try { entry = JSON.parse(entry); } catch (e) { entry = null; }
				}
				if (!entry || typeof entry !== "object") { continue; }
				var cfg = (entry.config && typeof entry.config === "object") ? entry.config : entry;
				if (entry.refmap) { recordRefmap(entry.refmap); }
				var pkgDot = String(cfg.package || "").replace(/\.+$/, "");
				var pkg = pkgDot.replace(/\./g, "/").replace(/\/+$/, "");

				// Instantiate IMixinConfigPlugin if declared
				var pluginRec = null;
				if (typeof cfg.plugin === "string" && cfg.plugin.trim() && rt && typeof rt.newInstance === "function") {
					var pluginCls = normalizeAnnoType(cfg.plugin.trim());
					try {
						var pInst = rt.newInstance(pluginCls);
						if (pInst) {
							try { rt.invokeVirtual(pInst, "onLoad", "(Ljava/lang/String;)V", [pkgDot], pluginCls); } catch (eOnLoad) {}
							pluginRec = { cls: pluginCls, inst: pInst };
							try {
								var extraList = rt.invokeVirtual(pInst, "getMixins", "()Ljava/util/List;", [], pluginCls);
								if (extraList && Array.isArray(extraList._arr)) {
									for (var ei = 0; ei < extraList._arr.length; ei++) {
										var relE = toJsStr(extraList._arr[ei]).replace(/\./g, "/");
										if (relE) { addCand(pkg ? (pkg + "/" + relE) : relE, pluginRec); }
									}
								}
							} catch (eGetMx) {}
						}
					} catch (ePlug) { pluginRec = null; }
				}

				if (Array.isArray(cfg.server)) {
					for (var si0 = 0; si0 < cfg.server.length; si0++) {
						var relS = String(cfg.server[si0] || "").replace(/\./g, "/");
						if (relS) { serverOnlySet[pkg ? (pkg + "/" + relS) : relS] = true; }
					}
				}
				var lists = [cfg.mixins, cfg.client];
				for (var li = 0; li < lists.length; li++) {
					if (!Array.isArray(lists[li])) { continue; }
					for (var ci = 0; ci < lists[li].length; ci++) {
						var rel = String(lists[li][ci] || "").replace(/\./g, "/");
						if (rel) { addCand(pkg ? (pkg + "/" + rel) : rel, pluginRec); }
					}
				}
			}
		}
		// Include any parsed class carrying @Mixin even if omitted from config list (excluding server-only)
		var allParsedKeys = Object.keys(classMap);
		for (var ak = 0; ak < allParsedKeys.length; ak++) {
			var kName = allParsedKeys[ak];
			if (serverOnlySet[kName]) {
				skipped.push({ mixin: kName, reason: "Server-only mixin skipped on client" });
				continue;
			}
			if (findAnnotation(classMap[kName], "org/spongepowered/asm/mixin/Mixin")) {
				addCand(kName, null);
			}
		}

		// Sort candidate mixins by @Mixin(priority = N) ascending (default 1000)
		candidateNames.sort(function (a, b) {
			var ca = classMap[a], cb = classMap[b];
			var pa = ca ? unwrapAnnoNumber(annoVal(findAnnotation(ca, "org/spongepowered/asm/mixin/Mixin"), "priority"), 1000) : 1000;
			var pb = cb ? unwrapAnnoNumber(annoVal(findAnnotation(cb, "org/spongepowered/asm/mixin/Mixin"), "priority"), 1000) : 1000;
			return pa - pb;
		});

		var MIXIN_INJECTION_ANNOS = [
			"org/spongepowered/asm/mixin/Shadow",
			"org/spongepowered/asm/mixin/gen/Accessor",
			"org/spongepowered/asm/mixin/gen/Invoker",
			"org/spongepowered/asm/mixin/injection/Inject",
			"org/spongepowered/asm/mixin/injection/Redirect",
			"org/spongepowered/asm/mixin/injection/ModifyVariable",
			"org/spongepowered/asm/mixin/injection/ModifyConstant",
			"org/spongepowered/asm/mixin/injection/ModifyArg",
			"org/spongepowered/asm/mixin/injection/ModifyArgs",
			"org/spongepowered/asm/mixin/Overwrite",
			"com/llamalad7/mixinextras/injector/ModifyReturnValue",
			"com/llamalad7/mixinextras/injector/ModifyExpressionValue",
			"com/llamalad7/mixinextras/injector/ModifyReceiver",
			"com/llamalad7/mixinextras/injector/wrapoperation/WrapOperation",
			"com/llamalad7/mixinextras/injector/wrapmethod/WrapMethod",
			"com/llamalad7/mixinextras/injector/WrapWithCondition",
			"com/llamalad7/mixinextras/injector/v2/WrapWithCondition"
		];
		var wovenAnyModClass = false;
		var wovenClassPairs = Object.create(null);

		function recordBridgedRollback(fn) {
			if (!ctx._bridgedWeaveRollbacks[modId]) { ctx._bridgedWeaveRollbacks[modId] = []; }
			ctx._bridgedWeaveRollbacks[modId].push(fn);
		}

		function resolveModTargetClass(canonTarget) {
			if (!rt || !canonTarget) { return null; }
			if (rt.nativeClasses && typeof rt.nativeClasses.has === "function" && rt.nativeClasses.has(canonTarget)) { return null; }
			var hasDefined = rt.definedClasses && typeof rt.definedClasses.has === "function" && rt.definedClasses.has(canonTarget);
			var hasPending = !hasDefined && rt._pendingClassBuffers && typeof rt._pendingClassBuffers.has === "function" && rt._pendingClassBuffers.has(canonTarget);
			if (!hasDefined && !hasPending) { return null; }
			try {
				var clsObj = typeof rt._resolveClassNoInit === "function" ? rt._resolveClassNoInit(canonTarget) : rt.definedClasses.get(canonTarget);
				return (clsObj && !clsObj.isNative && !clsObj.isStub) ? clsObj : null;
			} catch (e) { return null; }
		}

		function makeCompiledMixinCaller(mxClsObj, mDef) {
			var compiled = null;
			var fn = function (rt0, args) {
				if (mxClsObj && mxClsObj.initState === 0 && typeof rt0._ensureInitialized === "function") {
					rt0._ensureInitialized(mxClsObj);
				}
				if (!compiled) {
					compiled = typeof rt0.compileMethod === "function" ? rt0.compileMethod(mxClsObj, mDef) : null;
				}
				return compiled ? compiled(rt0, args) : undefined;
			};
			fn.__isCompiled = true;
			return fn;
		}

		function extractImplementsPairs(clsInfo) {
			var pairs = [];
			var implAnn = findAnnotation(clsInfo, "org/spongepowered/asm/mixin/Implements");
			if (!implAnn) { return pairs; }
			var val = annoVal(implAnn, "value");
			var list = Array.isArray(val) ? val : (val ? [val] : []);
			for (var i = 0; i < list.length; i++) {
				var it = list[i];
				if (!it || typeof it !== "object") { continue; }
				var iface = normalizeAnnoType(unwrapAnnoStrings(annoVal(it, "iface"))[0] || "");
				var prefix = unwrapAnnoStrings(annoVal(it, "prefix"))[0] || "";
				if (iface) { pairs.push({ iface: iface, prefix: prefix }); }
			}
			return pairs;
		}

		function weaveClassLevelToModTarget(mxClsObj, mxClsInfo, targetClsObj, shadowEntries, implPairs) {
			if (!mxClsObj || !targetClsObj) { return; }
			var pairKey = mxClsObj.name + "->" + targetClsObj.name;
			if (wovenClassPairs[pairKey]) { return; }
			wovenClassPairs[pairKey] = true;
			wovenAnyModClass = true;

			// 1. Propagate declared interfaces, accessor/duck interface, and @Implements(@Interface)
			var mxIfaces = (mxClsInfo.interfaces || []).slice();
			if ((mxClsInfo.accessFlags || mxClsInfo.access || 0) & 0x0200) { mxIfaces.push(mxClsObj.name); }
			for (var ipi = 0; ipi < implPairs.length; ipi++) { mxIfaces.push(implPairs[ipi].iface); }
			for (var ii = 0; ii < mxIfaces.length; ii++) {
				var ifn = mxIfaces[ii];
				if (!ifn) { continue; }
				if (rt && typeof rt.addInterface === "function") {
					rt.addInterface(targetClsObj.name, ifn, modId);
				} else {
					if (!targetClsObj.interfaces) { targetClsObj.interfaces = []; }
					if (targetClsObj.interfaces.indexOf(ifn) < 0) { targetClsObj.interfaces.push(ifn); }
				}
			}

			// 2. Merge non-@Shadow instance fields and link @Shadow static fields (with aliases)
			var shadowMap = Object.create(null);
			for (var si = 0; si < shadowEntries.length; si++) { shadowMap[shadowEntries[si].name] = shadowEntries[si].targetName; }
			var mxFields = mxClsInfo.fields || [];
			for (var mfi = 0; mfi < mxFields.length; mfi++) {
				var mf = mxFields[mfi];
				if (!mf || !mf.name) { continue; }
				var isFStatic = !!((mf.accessFlags || mf.access || 0) & 0x0008);
				if (isFStatic) {
					if (shadowMap[mf.name] && mxClsObj.staticFields && targetClsObj.staticFields) {
						(function (fName, tgtFName) {
							try {
								Object.defineProperty(mxClsObj.staticFields, fName, {
									enumerable: true, configurable: true,
									get: function () {
										if (targetClsObj.initState === 0 && typeof rt._ensureInitialized === "function") { rt._ensureInitialized(targetClsObj); }
										return targetClsObj.staticFields[tgtFName];
									},
									set: function (v) {
										if (targetClsObj.initState === 0 && typeof rt._ensureInitialized === "function") { rt._ensureInitialized(targetClsObj); }
										targetClsObj.staticFields[tgtFName] = v;
									}
								});
							} catch (eDef) {}
						})(mf.name, shadowMap[mf.name]);
					} else if (!shadowMap[mf.name] && rt && typeof rt.addField === "function") {
						rt.addField(targetClsObj.name, { name: mf.name, descriptor: mf.descriptor || "Ljava/lang/Object;", accessFlags: mf.accessFlags || 0x0008 }, modId);
					}
				} else if (!shadowMap[mf.name]) {
					if (rt && typeof rt.addField === "function") {
						rt.addField(targetClsObj.name, { name: mf.name, descriptor: mf.descriptor || "Ljava/lang/Object;", accessFlags: mf.accessFlags || 0 }, modId);
					}
				}
			}

			// 3. Merge mixin <init>()V field initializers into target constructors
			var mxInitDef = mxClsObj.methodDefs && mxClsObj.methodDefs["<init>()V"];
			var mxInitCodeLen = mxInitDef && mxInitDef.code
				? (mxInitDef.code.bytes ? mxInitDef.code.bytes.length : (mxInitDef.code.code ? mxInitDef.code.code.length : (mxInitDef.code.length || 0))) : 0;
			if (mxInitDef && mxInitCodeLen > 5 && targetClsObj.methodDefs) {
				var mxInitCaller = makeCompiledMixinCaller(mxClsObj, mxInitDef);
				var tKeys = Object.keys(targetClsObj.methodDefs);
				for (var tki = 0; tki < tKeys.length; tki++) {
					var tk = tKeys[tki];
					if (tk.indexOf("<init>(") !== 0) { continue; }
					var ctorDesc = tk.slice(6);
					if (rt && typeof rt.addMethodWeave === "function") {
						rt.addMethodWeave(targetClsObj.name, "<init>", ctorDesc, {
							kind: "Inject",
							priority: 500,
							atList: [{ value: "CTOR_HEAD" }],
							run: function (mCtx) { if (mCtx && mCtx.self) { mxInitCaller(mCtx.rt, [mCtx.self]); } }
						}, modId);
					}
				}
			}

			// 4. Copy non-injection, non-@Shadow concrete helper / @Unique / @Intrinsic / @Implements methods onto targetClsObj
			var mxMeths = mxClsInfo.methods || [];
			for (var hmi = 0; hmi < mxMeths.length; hmi++) {
				var hm = mxMeths[hmi];
				if (!hm) { continue; }
				var hmName = hm.name || "";
				var hmDesc = hm.descriptor || hm.desc || "()V";
				var hmAcc = hm.accessFlags || hm.access || 0;
				var hmKey = hmName + hmDesc;
				if (hmName === "<init>" || hmName === "<clinit>") { continue; }
				var shMethAnn = findAnnotation(hm, "org/spongepowered/asm/mixin/Shadow");
				if ((hmAcc & 0x0400) && shMethAnn) {
					var shPrefix = unwrapAnnoStrings(annoVal(shMethAnn, "prefix"))[0] || "shadow$";
					var shAliases = unwrapAnnoStrings(annoVal(shMethAnn, "aliases"));
					var tgtSName = shAliases[0] || (shPrefix && hmName.indexOf(shPrefix) === 0 ? hmName.slice(shPrefix.length) : hmName);
					(function (sName, tgtName, sDesc, sStatic) {
						var fwd = function (rt0, args) {
							if (sStatic) { return rt0.invokeStatic(targetClsObj.name, tgtName, sDesc, args); }
							return rt0.invokeVirtual(args[0], tgtName, sDesc, args.slice(1), targetClsObj.name);
						};
						fwd.__isCompiled = true;
						mxClsObj.methods[sName + sDesc] = fwd;
					})(hmName, tgtSName, hmDesc, !!(hmAcc & 0x0008));
					continue;
				}
				if ((hmAcc & 0x0400) !== 0) { continue; }
				if (findAnnotation(hm, MIXIN_INJECTION_ANNOS)) { continue; }
				var hmDef = mxClsObj.methodDefs && mxClsObj.methodDefs[hmKey];
				if (!hmDef) { continue; }
				var callerFn = makeCompiledMixinCaller(mxClsObj, hmDef);
				var intrinsicAnn = findAnnotation(hm, "org/spongepowered/asm/mixin/Intrinsic");
				var displace = intrinsicAnn ? unwrapAnnoBool(annoVal(intrinsicAnn, "displace"), false) : false;
				var targetExists = !!(targetClsObj.methods[hmKey] || (targetClsObj.methodDefs && targetClsObj.methodDefs[hmKey]));
				if (!targetExists || (intrinsicAnn && displace)) {
					if (rt && typeof rt.addMethod === "function") {
						rt.addMethod(targetClsObj.name, hmName, hmDesc, callerFn, modId);
					} else {
						targetClsObj.methods[hmKey] = callerFn;
					}
				}
				// Strip @Implements(@Interface(prefix=...)) prefix so interface dispatch resolves cleanly
				for (var ipj = 0; ipj < implPairs.length; ipj++) {
					var pfx = implPairs[ipj].prefix;
					if (pfx && hmName.indexOf(pfx) === 0) {
						var stripped = hmName.slice(pfx.length);
						if (stripped) {
							if (rt && typeof rt.addMethod === "function") {
								rt.addMethod(targetClsObj.name, stripped, hmDesc, callerFn, modId);
							} else {
								targetClsObj.methods[stripped + hmDesc] = callerFn;
							}
						}
					}
				}
			}
		}

		// Build a Tier-1 bytecode weaveSpec for translator.js addMethodWeave()
		function buildBytecodeWeaveSpec(kind, priority, atList, sliceSpec, mixinName, mxMethod, mxDesc, isStatic, mxHCaller, paramMeta, ann) {
			var hParams = parseJvmParamTypes(mxDesc);
			var retIdx = mxDesc.lastIndexOf(")");
			var hRetDesc = retIdx >= 0 ? mxDesc.slice(retIdx + 1) : "V";
			var isNewAt = false;
			for (var ai = 0; ai < atList.length; ai++) {
				if (atList[ai].value === "NEW") { isNewAt = true; break; }
			}

			function invokeHandlerWithSugars(mCtx, fixedArgs, ciObj, pc) {
				var out = isStatic ? [] : [mCtx ? mCtx.self : null];
				var writebacks = null;
				var fIdx = 0;
				var meta = mCtx && mCtx.meta;
				var pSlots = meta ? meta.paramSlots : null;
				var pIdx = 0;
				for (var pi = 0; pi < paramMeta.length; pi++) {
					var pm = paramMeta[pi];
					if (pm.desc === "Lorg/spongepowered/asm/mixin/injection/callback/CallbackInfo;" ||
						pm.desc === "Lorg/spongepowered/asm/mixin/injection/callback/CallbackInfoReturnable;") {
						out.push(ciObj);
					} else if (pm.share) {
						out.push(getOrCreateShareRef(ctx, mCtx, pm.share, pm.refCls, mixinName));
					} else if (pm.local) {
						var wantD = pm.refCls ? localRefInnerDesc(pm.refCls) : pm.desc;
						var slot = resolveLocalSlotForWeave(mCtx, pm.local, wantD, pc);
						var curV = (mCtx && mCtx.locals && slot >= 0) ? mCtx.locals[slot] : null;
						if (pm.refCls) {
							var lRef = ctx.makeObj(pm.refCls, { _val: curV });
							out.push(lRef);
							if (!writebacks) { writebacks = []; }
							writebacks.push({ slot: slot, ref: lRef, desc: wantD });
						} else {
							out.push(curV);
						}
					} else if (fIdx < fixedArgs.length) {
						out.push(fixedArgs[fIdx++]);
					} else if (mCtx && mCtx.locals && pSlots && pIdx < pSlots.length) {
						out.push(mCtx.locals[pSlots[pIdx++]]);
					} else {
						out.push(unboxJvmValueForDesc(ctx, null, pm.desc));
					}
				}
				var res = mxHCaller(mCtx ? mCtx.rt : rt, out);
				if (writebacks && mCtx && mCtx.locals) {
					for (var wi = 0; wi < writebacks.length; wi++) {
						var wb = writebacks[wi];
						if (wb.slot >= 0) {
							mCtx.locals[wb.slot] = unboxJvmValueForDesc(ctx, wb.ref._val, wb.desc);
						}
					}
				}
				return res;
			}

			if (kind === "Overwrite") {
				return {
					kind: "Overwrite",
					priority: priority,
					run: function (rt0, callArgs) { return mxHCaller(rt0, callArgs); }
				};
			}
			if (kind === "WrapMethod") {
				return {
					kind: "WrapMethod",
					priority: priority,
					run: function (rt0, callArgs, prevFn) {
						var targetSelf = isStatic ? null : callArgs[0];
						var targetOnlyArgs = isStatic ? callArgs : callArgs.slice(1);
						var opObj = ctx.makeObj("com/llamalad7/mixinextras/injector/wrapoperation/Operation", {
							_orig: function (opArgs) {
								var a = opArgs || [];
								var nextCall = isStatic ? a.slice() : [targetSelf].concat(a);
								var r = prevFn ? prevFn(rt0, nextCall) : undefined;
								return boxJvmValueForDesc(ctx, rt0, r, hRetDesc);
							}
						});
						var fakeCtx = { rt: rt0, self: targetSelf, locals: null, meta: null, shares: null };
						var fixed = targetOnlyArgs.concat([opObj]);
						return invokeHandlerWithSugars(fakeCtx, fixed, null, 0);
					}
				};
			}
			if (kind === "ModifyReturnValue") {
				return {
					kind: "ModifyReturnValue",
					priority: priority,
					run: function (mCtx, retVal) {
						var usesCir = hParams.indexOf("Lorg/spongepowered/asm/mixin/injection/callback/CallbackInfoReturnable;") >= 0;
						var cir = usesCir ? acquireCir(ctx, mxMethod, boxJvmValueForDesc(ctx, mCtx.rt, retVal, mCtx.meta.retDesc)) : null;
						try {
							var out = invokeHandlerWithSugars(mCtx, [retVal], cir, -1);
							if (cir && cir._hasReturnValue) { return unboxJvmValueForDesc(ctx, cir._returnValue, mCtx.meta.retDesc); }
							return out !== undefined ? out : retVal;
						} finally {
							if (usesCir) { releaseCir(ctx); }
						}
					}
				};
			}
			if (kind === "Inject") {
				var usesCirI = hParams.indexOf("Lorg/spongepowered/asm/mixin/injection/callback/CallbackInfoReturnable;") >= 0;
				var usesCiI = !usesCirI && hParams.indexOf("Lorg/spongepowered/asm/mixin/injection/callback/CallbackInfo;") >= 0;
				return {
					kind: "Inject",
					priority: priority,
					atList: atList,
					slice: sliceSpec,
					run: function (mCtx, retVal, pc) {
						var ciObj = usesCirI ? acquireCir(ctx, mxMethod, boxJvmValueForDesc(ctx, mCtx.rt, retVal, mCtx.meta.retDesc))
							: (usesCiI ? acquireCi(ctx, mxMethod) : null);
						var targetParamVals = [];
						if (mCtx && mCtx.meta && mCtx.meta.paramSlots && mCtx.locals) {
							for (var i = 0; i < mCtx.meta.paramSlots.length; i++) {
								targetParamVals.push(mCtx.locals[mCtx.meta.paramSlots[i]]);
							}
						}
						try {
							invokeHandlerWithSugars(mCtx, targetParamVals, ciObj, pc);
							if (ciObj && ciObj._cancelled) {
								mCtx.cancelled = true;
								if (ciObj._hasReturnValue) {
									mCtx.returnValue = unboxJvmValueForDesc(ctx, ciObj._returnValue, mCtx.meta.retDesc);
								}
							}
						} finally {
							if (usesCirI) { releaseCir(ctx); }
							else if (usesCiI) { releaseCi(ctx); }
						}
					}
				};
			}
			if (kind === "Redirect") {
				var usesCirR = hParams.indexOf("Lorg/spongepowered/asm/mixin/injection/callback/CallbackInfoReturnable;") >= 0;
				var usesCiR = !usesCirR && hParams.indexOf("Lorg/spongepowered/asm/mixin/injection/callback/CallbackInfo;") >= 0;
				return {
					kind: "Redirect",
					priority: priority,
					atList: atList,
					slice: sliceSpec,
					run: function (mCtx, recv, callArgs, pc) {
						var fixed = (!isNewAt && recv !== null) ? [recv].concat(callArgs) : callArgs.slice();
						var ciObj = usesCirR ? acquireCir(ctx, mxMethod, null) : (usesCiR ? acquireCi(ctx, mxMethod) : null);
						try {
							var out = invokeHandlerWithSugars(mCtx, fixed, ciObj, pc);
							if (ciObj && ciObj._cancelled) {
								mCtx.cancelled = true;
								if (ciObj._hasReturnValue) { mCtx.returnValue = unboxJvmValueForDesc(ctx, ciObj._returnValue, mCtx.meta.retDesc); }
							}
							return out;
						} finally {
							if (usesCirR) { releaseCir(ctx); } else if (usesCiR) { releaseCi(ctx); }
						}
					}
				};
			}
			if (kind === "WrapOperation") {
				var usesCirW = hParams.indexOf("Lorg/spongepowered/asm/mixin/injection/callback/CallbackInfoReturnable;") >= 0;
				var usesCiW = !usesCirW && hParams.indexOf("Lorg/spongepowered/asm/mixin/injection/callback/CallbackInfo;") >= 0;
				return {
					kind: "WrapOperation",
					priority: priority,
					atList: atList,
					slice: sliceSpec,
					run: function (mCtx, recv, callArgs, prevOp, pc) {
						var fixedBase = (!isNewAt && recv !== null) ? [recv].concat(callArgs) : callArgs.slice();
						var opObj = ctx.makeObj("com/llamalad7/mixinextras/injector/wrapoperation/Operation", {
							_orig: function (opArgs) {
								var arr = opArgs || [];
								var rVal;
								if (isNewAt) {
									var uArgsN = new Array(arr.length);
									for (var ni = 0; ni < arr.length; ni++) { uArgsN[ni] = unboxJvmValueForDesc(ctx, arr[ni], hParams[ni]); }
									rVal = prevOp(recv, uArgsN);
								} else if (recv !== null) {
									var nextR = arr.length > 0 ? arr[0] : recv;
									var uArgsI = new Array(Math.max(0, arr.length - 1));
									for (var ii = 1; ii < arr.length; ii++) { uArgsI[ii - 1] = unboxJvmValueForDesc(ctx, arr[ii], hParams[ii]); }
									rVal = prevOp(nextR, uArgsI);
								} else {
									var uArgsS = new Array(arr.length);
									for (var si = 0; si < arr.length; si++) { uArgsS[si] = unboxJvmValueForDesc(ctx, arr[si], hParams[si]); }
									rVal = prevOp(null, uArgsS);
								}
								return boxJvmValueForDesc(ctx, mCtx.rt, rVal, hRetDesc);
							}
						});
						var fixed = fixedBase.concat([opObj]);
						var ciObj = usesCirW ? acquireCir(ctx, mxMethod, null) : (usesCiW ? acquireCi(ctx, mxMethod) : null);
						try {
							var out = invokeHandlerWithSugars(mCtx, fixed, ciObj, pc);
							if (ciObj && ciObj._cancelled) {
								mCtx.cancelled = true;
								if (ciObj._hasReturnValue) { mCtx.returnValue = unboxJvmValueForDesc(ctx, ciObj._returnValue, mCtx.meta.retDesc); }
							}
							return out;
						} finally {
							if (usesCirW) { releaseCir(ctx); } else if (usesCiW) { releaseCi(ctx); }
						}
					}
				};
			}
			if (kind === "WrapWithCondition") {
				return {
					kind: "WrapWithCondition",
					priority: priority,
					atList: atList,
					slice: sliceSpec,
					run: function (mCtx, recv, callArgs, pc) {
						var fixed = (recv !== null) ? [recv].concat(callArgs) : callArgs.slice();
						return toBool(invokeHandlerWithSugars(mCtx, fixed, null, pc));
					}
				};
			}
			if (kind === "ModifyExpressionValue" || kind === "ModifyConstant") {
				var usesCirE = hParams.indexOf("Lorg/spongepowered/asm/mixin/injection/callback/CallbackInfoReturnable;") >= 0;
				var usesCiE = !usesCirE && hParams.indexOf("Lorg/spongepowered/asm/mixin/injection/callback/CallbackInfo;") >= 0;
				return {
					kind: kind,
					priority: priority,
					atList: atList,
					slice: sliceSpec,
					run: function (mCtx, exprVal, pc) {
						var ciObj = usesCirE ? acquireCir(ctx, mxMethod, null) : (usesCiE ? acquireCi(ctx, mxMethod) : null);
						try {
							var out = invokeHandlerWithSugars(mCtx, [exprVal], ciObj, pc);
							if (ciObj && ciObj._cancelled) {
								mCtx.cancelled = true;
								if (ciObj._hasReturnValue) { mCtx.returnValue = unboxJvmValueForDesc(ctx, ciObj._returnValue, mCtx.meta.retDesc); }
							}
							return out !== undefined ? out : exprVal;
						} finally {
							if (usesCirE) { releaseCir(ctx); } else if (usesCiE) { releaseCi(ctx); }
						}
					}
				};
			}
			if (kind === "ModifyReceiver") {
				return {
					kind: "ModifyReceiver",
					priority: priority,
					atList: atList,
					slice: sliceSpec,
					run: function (mCtx, recv, callArgs, pc) {
						var fixed = [recv].concat(callArgs);
						var out = invokeHandlerWithSugars(mCtx, fixed, null, pc);
						return out !== undefined ? out : recv;
					}
				};
			}
			if (kind === "ModifyArg") {
				var explicitIdx = unwrapAnnoNumber(annoVal(ann, "index"), -1);
				return {
					kind: "ModifyArg",
					priority: priority,
					atList: atList,
					slice: sliceSpec,
					run: function (mCtx, recv, callArgs, pc) {
						var nextArgs = callArgs.slice();
						var argIdx = explicitIdx >= 0 ? explicitIdx : 0;
						if (argIdx < nextArgs.length) {
							var out = invokeHandlerWithSugars(mCtx, [nextArgs[argIdx]], null, pc);
							if (out !== undefined) { nextArgs[argIdx] = out; }
						}
						return nextArgs;
					}
				};
			}
			if (kind === "ModifyArgs") {
				return {
					kind: "ModifyArgs",
					priority: priority,
					atList: atList,
					slice: sliceSpec,
					run: function (mCtx, recv, callArgs, pc) {
						var boxed = new Array(callArgs.length);
						for (var bi = 0; bi < callArgs.length; bi++) {
							var v = callArgs[bi];
							boxed[bi] = (typeof v === "number") ? { __cls: "java/lang/Integer", _numValue: v | 0, value: v | 0, _rawNum: v } : v;
						}
						var argsObj = ctx.makeObj("org/spongepowered/asm/mixin/injection/invoke/arg/Args", { _values: boxed });
						invokeHandlerWithSugars(mCtx, [argsObj], null, pc);
						var nextArgs = new Array(callArgs.length);
						for (var ui = 0; ui < callArgs.length; ui++) {
							var nv = argsObj._values[ui];
							if (typeof callArgs[ui] === "number") {
								nextArgs[ui] = (nv && typeof nv._rawNum === "number") ? nv._rawNum : toNum(nv);
							} else if (typeof callArgs[ui] === "bigint") {
								nextArgs[ui] = makeLong(ctx, nv);
							} else {
								nextArgs[ui] = nv;
							}
						}
						return nextArgs;
					}
				};
			}
			if (kind === "ModifyVariable") {
				var mvSpec = {
					index: unwrapAnnoNumber(annoVal(ann, "index"), -1),
					ordinal: unwrapAnnoNumber(annoVal(ann, "ordinal"), -1),
					names: unwrapAnnoStrings(annoVal(ann, "name")),
					argsOnly: unwrapAnnoBool(annoVal(ann, "argsOnly"), false)
				};
				var mvDesc = hParams[0] || "Ljava/lang/Object;";
				return {
					kind: "ModifyVariable",
					priority: priority,
					atList: atList,
					slice: sliceSpec,
					run: function (mCtx, storeSlotOrUndef, pc) {
						var slot = (typeof storeSlotOrUndef === "number" && storeSlotOrUndef >= 0)
							? storeSlotOrUndef
							: resolveLocalSlotForWeave(mCtx, mvSpec, mvDesc, pc);
						if (mCtx && mCtx.locals && slot >= 0) {
							var cur = mCtx.locals[slot];
							var nv = invokeHandlerWithSugars(mCtx, [cur], null, pc);
							if (nv !== undefined) { mCtx.locals[slot] = unboxJvmValueForDesc(ctx, nv, mvDesc); }
						}
					}
				};
			}
			return null;
		}

		function ensureBridgedTargetDef(canonTarget) {
			if (ctx.nativeDefs[canonTarget]) { return ctx.nativeDefs[canonTarget]; }
			var nCls = (rt && rt.nativeClasses && typeof rt.nativeClasses.get === "function")
				? rt.nativeClasses.get(canonTarget) : null;
			if (nCls) {
				var methods = Object.create(null);
				if (nCls.methods) {
					var mks = Object.keys(nCls.methods);
					for (var mi = 0; mi < mks.length; mi++) {
						methods[mks[mi]] = nCls.methods[mks[mi]];
					}
				}
				var sFields = nCls.staticFields || {};
				var def = {
					name: canonTarget,
					superName: nCls.superName !== undefined ? nCls.superName : (canonTarget === "java/lang/Object" ? null : "java/lang/Object"),
					interfaces: Array.isArray(nCls.interfaces) ? nCls.interfaces.slice() : [],
					isInterface: !!nCls.isInterface,
					statics: sFields,
					staticFields: sFields,
					fields: {},
					methods: methods,
					_ownMethods: true,
					staticMethods: Object.create(null),
					ctor: nCls.ctor || null,
					construct: nCls.ctor || null
				};
				ctx.nativeDefs[canonTarget] = def;
				return def;
			}
			return ctx.regClass(canonTarget, {});
		}

		// Tier-3: Universal Bridged-Method Weaving on ctx.nativeDefs[canonTarget]
		function weaveBridgedMethod(canonTarget, targetDef, resolvedSpec, kind, atPos, mixinName, mxMethod, mxDesc, mxStatic, mxClsObj, mxDef, paramMeta) {
			var wantName = stripMethodSpec(resolvedSpec);
			var paren = resolvedSpec.indexOf("(");
			var wantDesc = (paren >= 0 && wantName.charAt(0) !== "/") ? resolvedSpec.slice(paren) : null;
			var keysToWrap = [];
			if (wantName && wantName.charAt(0) !== "/" && wantName.indexOf("*") < 0) {
				if (wantDesc) {
					var fullSpecKey = wantName + wantDesc;
					keysToWrap.push(fullSpecKey);
					var nClsCheck = (rt && rt.nativeClasses && typeof rt.nativeClasses.get === "function")
						? rt.nativeClasses.get(canonTarget) : null;
					var hasFullNow = !!((targetDef.methods && Object.prototype.hasOwnProperty.call(targetDef.methods, fullSpecKey)) ||
						(targetDef.staticMethods && Object.prototype.hasOwnProperty.call(targetDef.staticMethods, fullSpecKey)) ||
						(nClsCheck && nClsCheck.methods && Object.prototype.hasOwnProperty.call(nClsCheck.methods, fullSpecKey)));
					var hasBareNow = !!((targetDef.methods && Object.prototype.hasOwnProperty.call(targetDef.methods, wantName)) ||
						(targetDef.staticMethods && Object.prototype.hasOwnProperty.call(targetDef.staticMethods, wantName)) ||
						(nClsCheck && nClsCheck.methods && Object.prototype.hasOwnProperty.call(nClsCheck.methods, wantName)));
					if (hasBareNow || !hasFullNow) {
						if (keysToWrap.indexOf(wantName) < 0) { keysToWrap.push(wantName); }
					}
				} else {
					keysToWrap.push(wantName);
				}
			} else {
				// Wildcard / regex against existing bridged & translator native methods
				var existingKeyMap = Object.create(null);
				var defKeys = Object.keys(targetDef.methods || {});
				for (var di = 0; di < defKeys.length; di++) { existingKeyMap[defKeys[di]] = true; }
				var nClsWild = (rt && rt.nativeClasses && typeof rt.nativeClasses.get === "function")
					? rt.nativeClasses.get(canonTarget) : null;
				if (nClsWild && nClsWild.methods) {
					var nKeys = Object.keys(nClsWild.methods);
					for (var ni = 0; ni < nKeys.length; ni++) { existingKeyMap[nKeys[ni]] = true; }
				}
				var existingKeys = Object.keys(existingKeyMap);
				for (var ei = 0; ei < existingKeys.length; ei++) {
					var ek = existingKeys[ei];
					var ep = ek.indexOf("(");
					var eN = ep >= 0 ? ek.slice(0, ep) : ek;
					var eD = ep >= 0 ? ek.slice(ep) : "";
					if (matchMethodSelector(resolvedSpec, eN, eD, rt)) { keysToWrap.push(ek); }
				}
				if (keysToWrap.length === 0) { keysToWrap.push(mxMethod); }
			}
			var mxCaller = mxDef ? makeCompiledMixinCaller(mxClsObj, mxDef) : null;
			var tail = atPos === "TAIL" || atPos === "RETURN" || kind === "ModifyReturnValue" || kind === "ModifyExpressionValue";
			var hParams = parseJvmParamTypes(mxDesc);
			var usesCirB = hParams.indexOf("Lorg/spongepowered/asm/mixin/injection/callback/CallbackInfoReturnable;") >= 0;
			var usesCiB = !usesCirB && hParams.indexOf("Lorg/spongepowered/asm/mixin/injection/callback/CallbackInfo;") >= 0;
			var retIdx = mxDesc.lastIndexOf(")");
			var hRetDesc = retIdx >= 0 ? mxDesc.slice(retIdx + 1) : "V";
			var patchMethods = {};
			var hasPatchM = false;

			function wrapKey(kName) {
				if (!targetDef.methods) { targetDef.methods = {}; }
				var hasInStatic = !!(targetDef.staticMethods && Object.prototype.hasOwnProperty.call(targetDef.staticMethods, kName));
				var hasInInst = Object.prototype.hasOwnProperty.call(targetDef.methods, kName);
				var nClsSnap = (rt && rt.nativeClasses && typeof rt.nativeClasses.get === "function")
					? rt.nativeClasses.get(canonTarget) : null;
				var hasInNative = !!(nClsSnap && nClsSnap.methods && Object.prototype.hasOwnProperty.call(nClsSnap.methods, kName));
				var prevFnM = hasInInst ? targetDef.methods[kName] : null;
				var prevFnS = hasInStatic ? targetDef.staticMethods[kName] : null;
				var prevFnNative = hasInNative ? nClsSnap.methods[kName] : null;
				var isTargetStatic = hasInStatic || (mxStatic && !hasInInst);
				var prevFn = isTargetStatic
					? (hasInStatic ? prevFnS : (hasInInst ? prevFnM : prevFnNative))
					: (hasInInst ? prevFnM : prevFnNative);
				if (typeof prevFn !== "function" && wantDesc && kName === wantName + wantDesc) {
					var bareFallback = (isTargetStatic && targetDef.staticMethods && targetDef.staticMethods[wantName])
						|| targetDef.methods[wantName]
						|| (nClsSnap && nClsSnap.methods && nClsSnap.methods[wantName]);
					if (typeof bareFallback === "function") { prevFn = bareFallback; }
				}
				var prevIsFn = typeof prevFn === "function";
				var prevIsCompiled = prevIsFn && !!prevFn.__isCompiled;
				var isTailMod = kind === "ModifyReturnValue" || kind === "ModifyExpressionValue" || kind === "ModifyConstant";
				var kp = kName.indexOf(")");
				var wp = kp < 0 && wantDesc ? wantDesc.indexOf(")") : -1;
				var retD = kp >= 0 ? kName.slice(kp + 1) : (wp >= 0 ? wantDesc.slice(wp + 1) : null);
				function callOrig(r, a) {
					if (prevIsFn) {
						return prevIsCompiled
							? prevFn(rt, isTargetStatic ? a : [r].concat(a))
							: prevFn.apply(r, a);
					}
					return undefined;
				}
				function buildArgs(selfObj, baseVals, ciObj) {
					var out = mxStatic ? [] : [selfObj || resolveTargetLiveObject(ctx, canonTarget)];
					var bi = 0;
					for (var pi = 0; pi < paramMeta.length; pi++) {
						var pm = paramMeta[pi];
						if (pm.desc === "Lorg/spongepowered/asm/mixin/injection/callback/CallbackInfo;" ||
							pm.desc === "Lorg/spongepowered/asm/mixin/injection/callback/CallbackInfoReturnable;") {
							out.push(ciObj);
						} else if (pm.refCls) {
							out.push(ctx.makeObj(pm.refCls, { _val: bi < baseVals.length ? baseVals[bi++] : null }));
						} else if (bi < baseVals.length) {
							out.push(baseVals[bi++]);
						} else {
							out.push(unboxJvmValueForDesc(ctx, null, pm.desc));
						}
					}
					return out;
				}
				var wrapped = function () {
					var selfObj = isTargetStatic ? null : this;
					var argc = arguments.length;
					var callArgs = new Array(argc);
					for (var ai = 0; ai < argc; ai++) { callArgs[ai] = arguments[ai]; }
					if (!mxCaller) { return callOrig(selfObj, callArgs); }
					if (kind === "Overwrite") {
						return mxCaller(rt, buildArgs(selfObj, callArgs, null));
					}
					if (kind === "WrapMethod" || kind === "WrapOperation") {
						var op = ctx.makeObj("com/llamalad7/mixinextras/injector/wrapoperation/Operation", {
							_orig: function (opArgs) {
								var r = callOrig(selfObj, opArgs && opArgs.length ? opArgs : callArgs);
								return boxJvmValueForDesc(ctx, rt, r, retD || hRetDesc);
							}
						});
						return mxCaller(rt, buildArgs(selfObj, callArgs.concat([op]), null));
					}
					if (kind === "WrapWithCondition") {
						if (!toBool(mxCaller(rt, buildArgs(selfObj, callArgs, null)))) { return undefined; }
						return callOrig(selfObj, callArgs);
					}
					if (kind === "Redirect") {
						return mxCaller(rt, buildArgs(selfObj, callArgs, null));
					}
					if (kind === "ModifyArgs") {
						var aObj = ctx.makeObj("org/spongepowered/asm/mixin/injection/invoke/arg/Args", { _values: callArgs.slice() });
						mxCaller(rt, buildArgs(selfObj, [aObj], null));
						return callOrig(selfObj, aObj._values || callArgs);
					}
					if (kind === "ModifyArg" || kind === "ModifyVariable") {
						if (callArgs.length > 0) {
							var mRes = mxCaller(rt, buildArgs(selfObj, [callArgs[0]], null));
							if (mRes !== undefined) { callArgs[0] = mRes; }
						}
						return callOrig(selfObj, callArgs);
					}
					if (!tail) {
						var ci0 = usesCirB ? acquireCir(ctx, mxMethod, null) : (usesCiB ? acquireCi(ctx, mxMethod) : null);
						try {
							mxCaller(rt, buildArgs(selfObj, callArgs, ci0));
							if (ci0 && ci0._cancelled) {
								if (!ci0._hasReturnValue) { return undefined; }
								return retD ? unboxJvmValueForDesc(ctx, ci0._returnValue, retD) : ci0._returnValue;
							}
						} finally {
							if (usesCirB) { releaseCir(ctx); } else if (usesCiB) { releaseCi(ctx); }
						}
					}
					var origRes = callOrig(selfObj, callArgs);
					if (tail) {
						var cirInit = (usesCirB && retD) ? boxJvmValueForDesc(ctx, rt, origRes, retD) : origRes;
						var ci1 = usesCirB ? acquireCir(ctx, mxMethod, cirInit) : (usesCiB ? acquireCi(ctx, mxMethod) : null);
						try {
							var tailBase = isTailMod ? [origRes].concat(callArgs) : callArgs;
							var hOut = mxCaller(rt, buildArgs(selfObj, tailBase, ci1));
							if (isTailMod && hOut !== undefined) {
								origRes = hOut;
							} else if (ci1 && ci1._hasReturnValue) {
								origRes = retD ? unboxJvmValueForDesc(ctx, ci1._returnValue, retD) : ci1._returnValue;
							}
						} finally {
							if (usesCirB) { releaseCir(ctx); } else if (usesCiB) { releaseCi(ctx); }
						}
					}
					return origRes;
				};
				targetDef.methods[kName] = wrapped;
				if (isTargetStatic) {
					if (!targetDef.staticMethods) { targetDef.staticMethods = {}; }
					targetDef.staticMethods[kName] = wrapped;
				}
				if (kName.indexOf("(") < 0 && ctx.nativeProtos && ctx.nativeProtos[canonTarget]) {
					delete ctx.nativeProtos[canonTarget];
				}
				patchMethods[kName] = wrapped;
				hasPatchM = true;
				recordBridgedRollback(function () {
					if (hasInInst) { targetDef.methods[kName] = prevFnM; } else { delete targetDef.methods[kName]; }
					if (isTargetStatic && targetDef.staticMethods) {
						if (hasInStatic) { targetDef.staticMethods[kName] = prevFnS; } else { delete targetDef.staticMethods[kName]; }
					}
					if (kName.indexOf("(") < 0 && ctx.nativeProtos && ctx.nativeProtos[canonTarget]) {
						delete ctx.nativeProtos[canonTarget];
					}
					var restoreFn = hasInNative ? prevFnNative : (hasInInst ? prevFnM : (hasInStatic ? prevFnS : null));
					var hasRestore = hasInNative || hasInInst || hasInStatic;
					var nCls = rt && rt.nativeClasses && typeof rt.nativeClasses.get === "function" ? rt.nativeClasses.get(canonTarget) : null;
					if (nCls) {
						if (nCls.methods) {
							if (hasRestore) { nCls.methods[kName] = restoreFn; } else { delete nCls.methods[kName]; }
						}
						if (typeof rt._invalidateCaches === "function") { rt._invalidateCaches(); }
					} else if (rt && typeof rt.registerNativeClass === "function") {
						var rbSpec = { methods: {} };
						if (hasRestore) { rbSpec.methods[kName] = restoreFn; }
						try { rt.registerNativeClass(canonTarget, rbSpec); } catch (eRb) {}
					}
				});
			}

			for (var ki = 0; ki < keysToWrap.length; ki++) {
				wrapKey(keysToWrap[ki]);
			}
			if (hasPatchM && rt && typeof rt.registerNativeClass === "function") {
				try { rt.registerNativeClass(canonTarget, { methods: patchMethods }); } catch (eReg) {}
			}
			return true;
		}

		function processSingleMixinClass(mixinName, clsInfo, rmMap, pluginRec, allowDefer) {
			var mixinAnn = findAnnotation(clsInfo, "org/spongepowered/asm/mixin/Mixin");
			if (!mixinAnn) { return; }

			// Evaluate @Restriction (ConditionalMixin)
			if (!evaluateRestrictionAnno(ctx, clsInfo)) {
				skipped.push({ mixin: mixinName, reason: "@Restriction conditions not met" });
				return;
			}

			var isPseudo = !!findAnnotation(clsInfo, "org/spongepowered/asm/mixin/Pseudo");
			var priority = unwrapAnnoNumber(annoVal(mixinAnn, "priority"), 1000);
			var implPairs = extractImplementsPairs(clsInfo);

			var rawTargets = unwrapAnnoStrings(annoVal(mixinAnn, "value"))
				.concat(unwrapAnnoStrings(annoVal(mixinAnn, "targets")));
			var targets = [];
			for (var ti = 0; ti < rawTargets.length; ti++) {
				var mappedTgt = (rmMap && rmMap[rawTargets[ti]]) || rawTargets[ti];
				var tn = normalizeAnnoType(mappedTgt);
				if (tn) {
					var canon = ctx.aliases[tn] || tn;
					if (targets.indexOf(canon) < 0) { targets.push(canon); }
				}
			}
			if (!targets.length) {
				if (isPseudo) { skipped.push({ mixin: mixinName, reason: "@Pseudo mixin with no target" }); }
				else { unsupported.push({ mixin: mixinName, target: "", method: "", annotation: "@Mixin", reason: "No target class specified" }); }
				return;
			}

			// Ask IMixinConfigPlugin.shouldApplyMixin(targetClassName, mixinClassName) for each target
			if (pluginRec && pluginRec.inst && rt && typeof rt.invokeVirtual === "function") {
				var mxDot = mixinName.replace(/\//g, ".");
				var allowedTargets = [];
				for (var pti = 0; pti < targets.length; pti++) {
					var tDot = targets[pti].replace(/\//g, ".");
					var allow = true;
					try {
						var res = rt.invokeVirtual(pluginRec.inst, "shouldApplyMixin", "(Ljava/lang/String;Ljava/lang/String;)Z", [tDot, mxDot], pluginRec.cls);
						allow = toBool(res);
					} catch (eShA) { allow = true; }
					if (allow) { allowedTargets.push(targets[pti]); }
					else { skipped.push({ mixin: mixinName, target: targets[pti], reason: "Skipped by IMixinConfigPlugin.shouldApplyMixin" }); }
				}
				targets = allowedTargets;
				if (!targets.length) { return; }
			}

			// Collect @Shadow fields (including aliases & prefix)
			var shadowEntries = [];
			var fields = clsInfo.fields || [];
			for (var fi = 0; fi < fields.length; fi++) {
				var shAnn = findAnnotation(fields[fi], "org/spongepowered/asm/mixin/Shadow");
				if (shAnn) {
					var fName = fields[fi].name;
					var shPfx = unwrapAnnoStrings(annoVal(shAnn, "prefix"))[0] || "shadow$";
					var shAli = unwrapAnnoStrings(annoVal(shAnn, "aliases"));
					var tgtF = shAli[0] || (shPfx && fName.indexOf(shPfx) === 0 ? fName.slice(shPfx.length) : fName);
					shadowEntries.push({ name: fName, targetName: tgtF });
				}
			}

			var methods = clsInfo.methods || [];
			var shadowClsObj = null;
			if (rt && (typeof rt._resolveClassNoInit === "function" || typeof rt.loadClass === "function")) {
				try {
					shadowClsObj = typeof rt._resolveClassNoInit === "function" ? rt._resolveClassNoInit(mixinName) : rt.loadClass(mixinName);
				} catch (eSh0) { shadowClsObj = null; }
			}

			// Partition targets into Tier-1 bytecode, bridged/platform, or deferred unloaded third-party mod targets
			var activeTargets = [];
			for (var tCheck = 0; tCheck < targets.length; tCheck++) {
				var candTgt = targets[tCheck];
				var modT = resolveModTargetClass(candTgt);
				if (modT || ctx.nativeDefs[candTgt] || isPlatformOrMcClass(candTgt)) {
					activeTargets.push(candTgt);
				} else if (isPseudo) {
					skipped.push({ mixin: mixinName, target: candTgt, reason: "@Pseudo target not loaded" });
				} else if (allowDefer) {
					ctx.deferredMixins.push({
						modId: modId,
						target: candTgt,
						mixinName: mixinName,
						clsInfo: clsInfo,
						rmMap: rmMap,
						pluginRec: pluginRec
					});
					skipped.push({ mixin: mixinName, target: candTgt, reason: "Deferred until target mod class loads" });
				} else {
					activeTargets.push(candTgt);
				}
			}
			if (!activeTargets.length) { return; }

			// Class-level weaving for ALL active targets (interfaces, @Implements, @Shadow, duck methods)
			if (shadowClsObj && shadowClsObj.methods) {
				for (var ctIdx = 0; ctIdx < activeTargets.length; ctIdx++) {
					var curTarget = activeTargets[ctIdx];
					var curModTarget = resolveModTargetClass(curTarget);
					if (curModTarget) {
						weaveClassLevelToModTarget(shadowClsObj, clsInfo, curModTarget, shadowEntries, implPairs);
					} else {
						if (ctIdx === 0 && (ctx.nativeDefs[curTarget] || (rt && rt.nativeClasses && rt.nativeClasses.has(curTarget))) &&
							(!shadowClsObj.superName || shadowClsObj.superName === "java/lang/Object" ||
								(rt && typeof rt._isAssignableFrom === "function" && rt._isAssignableFrom(curTarget, shadowClsObj.superName)))) {
							shadowClsObj.superName = curTarget;
						}
						var tgtDef = ensureBridgedTargetDef(curTarget);
						var allClassIfaces = (clsInfo.interfaces || []).slice();
						for (var ipk = 0; ipk < implPairs.length; ipk++) { allClassIfaces.push(implPairs[ipk].iface); }
						if (allClassIfaces.length > 0) {
							var addedIfaces = [];
							for (var dii = 0; dii < allClassIfaces.length; dii++) {
								var dif = allClassIfaces[dii];
								if (dif && tgtDef.interfaces.indexOf(dif) < 0) {
									tgtDef.interfaces.push(dif);
									addedIfaces.push(dif);
								}
							}
							var duckPatch = {};
							var hasDuckPatch = false;
							for (var dmi = 0; dmi < methods.length; dmi++) {
								var dm = methods[dmi];
								if (!dm) { continue; }
								var dmName = dm.name || "";
								var dmDesc = dm.descriptor || dm.desc || "()V";
								var dmAcc = dm.accessFlags || dm.access || 0;
								if (dmName === "<init>" || dmName === "<clinit>" || (dmAcc & 0x0408) !== 0) { continue; }
								if (findAnnotation(dm, MIXIN_INJECTION_ANNOS)) { continue; }
								if (tgtDef.methods[dmName + dmDesc] || tgtDef.methods[dmName]) { continue; }
								(function (mxClsRef, dKey, dName, dDesc) {
									var compiledDuck = null;
									var duckFn = function () {
										if (!compiledDuck && rt && typeof rt._lookupMethodHierarchy === "function") {
											var fnd = rt._lookupMethodHierarchy(mxClsRef, dName, dDesc, false);
											if (fnd && typeof fnd.fn === "function") { compiledDuck = fnd.fn; }
										}
										if (!compiledDuck) { return null; }
										if (compiledDuck.__isCompiled) {
											var cArgs = new Array(arguments.length + 1);
											cArgs[0] = this;
											for (var ai = 0; ai < arguments.length; ai++) { cArgs[ai + 1] = arguments[ai]; }
											return compiledDuck(rt, cArgs);
										}
										return compiledDuck.apply(this, arguments);
									};
									tgtDef.methods[dKey] = duckFn;
									duckPatch[dKey] = duckFn;
									hasDuckPatch = true;
									for (var ipl = 0; ipl < implPairs.length; ipl++) {
										var pfx = implPairs[ipl].prefix;
										if (pfx && dName.indexOf(pfx) === 0) {
											var stripped = dName.slice(pfx.length);
											if (stripped) {
												tgtDef.methods[stripped + dDesc] = duckFn;
												duckPatch[stripped + dDesc] = duckFn;
											}
										}
									}
								})(shadowClsObj, dmName + dmDesc, dmName, dmDesc);
							}
							if ((addedIfaces.length > 0 || hasDuckPatch) && rt && typeof rt.registerNativeClass === "function") {
								var patchSpec = {};
								if (addedIfaces.length > 0) { patchSpec.interfaces = tgtDef.interfaces.slice(); }
								if (hasDuckPatch) { patchSpec.methods = duckPatch; }
								rt.registerNativeClass(curTarget, patchSpec);
							}
							if (addedIfaces.length > 0 || hasDuckPatch) {
								(function (rbTarget, rbDef, rbIfaces, rbKeys) {
									recordBridgedRollback(function () {
										var nCls = rt && rt.nativeClasses && typeof rt.nativeClasses.get === "function" ? rt.nativeClasses.get(rbTarget) : null;
										for (var ii = 0; ii < rbIfaces.length; ii++) {
											var ix = rbDef.interfaces.indexOf(rbIfaces[ii]);
											if (ix >= 0) { rbDef.interfaces.splice(ix, 1); }
											if (nCls && Array.isArray(nCls.interfaces)) {
												var nix = nCls.interfaces.indexOf(rbIfaces[ii]);
												if (nix >= 0) { nCls.interfaces.splice(nix, 1); }
											}
										}
										for (var ki = 0; ki < rbKeys.length; ki++) {
											delete rbDef.methods[rbKeys[ki]];
											if (nCls && nCls.methods) { delete nCls.methods[rbKeys[ki]]; }
										}
										if (rt && typeof rt._invalidateCaches === "function") { rt._invalidateCaches(); }
									});
								})(curTarget, tgtDef, addedIfaces.slice(), Object.keys(duckPatch));
							}
						}
						if (curTarget === "net/minecraft/client/gui/screens/Screen" ||
							curTarget === "net/minecraft/client/gui/screens/TitleScreen" ||
							curTarget === "net/minecraft/client/gui/screens/PauseScreen" ||
							curTarget === "net/minecraft/client/gui/screens/inventory/AbstractContainerScreen") {
							if (!shadowClsObj.interfaces) { shadowClsObj.interfaces = []; }
							if (shadowClsObj.interfaces.indexOf("net/fabricmc/fabric/impl/client/screen/ScreenExtensions") < 0) {
								shadowClsObj.interfaces.push("net/fabricmc/fabric/impl/client/screen/ScreenExtensions");
							}
						}
						if (ctIdx === 0) {
							var nTgtClsSh = rt && rt.nativeClasses && typeof rt.nativeClasses.get === "function" ? rt.nativeClasses.get(curTarget) : null;
							if (nTgtClsSh && nTgtClsSh.staticFields && shadowClsObj.staticFields && shadowEntries.length > 0) {
								var shNameToTarget = Object.create(null);
								for (var sei = 0; sei < shadowEntries.length; sei++) { shNameToTarget[shadowEntries[sei].name] = shadowEntries[sei].targetName; }
								for (var sfi = 0; sfi < fields.length; sfi++) {
									var sf = fields[sfi];
									if (!sf || !((sf.accessFlags || sf.access || 0) & 0x0008)) { continue; }
									var sfTgt = shNameToTarget[sf.name];
									if (!sfTgt) { continue; }
									var sfMapped = (rt && typeof rt.resolveMemberAlias === "function") ? rt.resolveMemberAlias(curTarget, sfTgt) : sfTgt;
									var sfKey = Object.prototype.hasOwnProperty.call(nTgtClsSh.staticFields, sfMapped)
										? sfMapped
										: (Object.prototype.hasOwnProperty.call(nTgtClsSh.staticFields, sfTgt) ? sfTgt : null);
									if (sfKey) {
										(function (mSf, tSf, mKey, tKey) {
											try {
												Object.defineProperty(mSf, mKey, {
													configurable: true, enumerable: true,
													get: function () { return tSf[tKey]; },
													set: function (v) { tSf[tKey] = v; }
												});
											} catch (eShDef) {}
										})(shadowClsObj.staticFields, nTgtClsSh.staticFields, sf.name, sfKey);
									}
								}
							}
							for (var smi = 0; smi < methods.length; smi++) {
								var sm = methods[smi];
								if (!sm) { continue; }
								var smAcc = sm.accessFlags || sm.access || 0;
								var smShAnn = findAnnotation(sm, "org/spongepowered/asm/mixin/Shadow");
								if ((smAcc & 0x0400) && smShAnn) {
									var smPfx = unwrapAnnoStrings(annoVal(smShAnn, "prefix"))[0] || "shadow$";
									var smAli = unwrapAnnoStrings(annoVal(smShAnn, "aliases"));
									var smRawName = sm.name || "";
									var smTgtName = smAli[0] || (smPfx && smRawName.indexOf(smPfx) === 0 ? smRawName.slice(smPfx.length) : smRawName);
									(function (tCls, sName, tgtName, sDesc) {
										var mapped = (rt && typeof rt.resolveMemberAlias === "function")
											? rt.resolveMemberAlias(tCls, tgtName) : tgtName;
										var fwd = function () {
											var live = resolveTargetLiveObject(ctx, tCls);
											if (!live) { return null; }
											if (typeof live[tgtName + sDesc] === "function") { return live[tgtName + sDesc].apply(live, arguments); }
											if (typeof live[mapped] === "function") { return live[mapped].apply(live, arguments); }
											if (typeof live[tgtName] === "function") { return live[tgtName].apply(live, arguments); }
											var tDef = ctx.nativeDefs[tCls];
											if (tDef && tDef.methods) {
												var mf = tDef.methods[tgtName + sDesc] || tDef.methods[mapped] || tDef.methods[tgtName];
												if (typeof mf === "function") { return mf.apply(live, arguments); }
											}
											return null;
										};
										shadowClsObj.methods[sName + sDesc] = fwd;
										shadowClsObj.methods[sName] = fwd;
									})(curTarget, smRawName, smTgtName, sm.descriptor || sm.desc || "()V");
								}
							}
						}
					}
				}
			}

			var mixinReceiverBox = { receiver: null };
			var isMixinIface = !!((clsInfo.accessFlags || clsInfo.access || 0) & 0x0200);
			var attachedAnyMember = false;

			for (var mi = 0; mi < methods.length; mi++) {
				var meth = methods[mi];
				if (!meth) { continue; }
				var mName = meth.name || "";
				var mDesc = meth.descriptor || meth.desc || "()V";
				var isStatic = !!((meth.accessFlags || meth.access || 0) & 0x0008);

				// Check @Accessor / @Invoker (applied to ALL active targets, with descriptor-based setter detection & <init> support)
				var accAnn = findAnnotation(meth, "org/spongepowered/asm/mixin/gen/Accessor");
				var invAnn = findAnnotation(meth, "org/spongepowered/asm/mixin/gen/Invoker");
				if (accAnn || invAnn) {
					var explicitVal = mapRefmapEntry(rmMap, unwrapAnnoStrings(annoVal(accAnn || invAnn, "value"))[0]);
					var strippedPrefix = mName.replace(/^[a-z0-9_]+\$/i, "");
					var isCtorInv = !!invAnn && (explicitVal === "<init>" || /^(create|new|init)[A-Z_]/.test(strippedPrefix));
					var memberName = explicitVal || (isCtorInv ? "<init>" : strippedPrefix.replace(/^(get|set|is|invoke|call)/, ""));
					if (memberName && memberName !== "<init>") { memberName = memberName.charAt(0).toLowerCase() + memberName.slice(1); }
					var accParams = parseJvmParamTypes(mDesc);
					var accRet = mDesc.slice(mDesc.lastIndexOf(")") + 1);
					var isSetter = !!accAnn && (accParams.length === 1 && accRet === "V");

					for (var ati = 0; ati < activeTargets.length; ati++) {
						var targetCls = activeTargets[ati];
						var modAccTarget = resolveModTargetClass(targetCls);
						if (modAccTarget) {
							weaveClassLevelToModTarget(shadowClsObj, clsInfo, modAccTarget, shadowEntries, implPairs);
							(function (tModCls, methName, methDesc, mem, isAcc, setFlag, ctorFlag, methStatic, mxClsObj) {
								var fn = function (arg) {
									if (ctorFlag) {
										var inst = rt.newInstance(tModCls.name);
										var initDesc = methDesc.slice(0, methDesc.lastIndexOf(")") + 1) + "V";
										if (rt.invokeSpecial) { rt.invokeSpecial(inst, tModCls.name, "<init>", initDesc, Array.prototype.slice.call(arguments)); }
										return inst;
									}
									if (methStatic) {
										if (tModCls.initState === 0 && typeof rt._ensureInitialized === "function") { rt._ensureInitialized(tModCls); }
										if (isAcc) {
											if (setFlag) { tModCls.staticFields[mem] = arg; return; }
											return tModCls.staticFields[mem];
										}
										return rt.invokeStatic(tModCls.name, mem, methDesc, Array.prototype.slice.call(arguments));
									}
									if (!this) { return null; }
									if (isAcc) {
										if (setFlag) { this[mem] = arg; return; }
										return this[mem];
									}
									return rt.invokeVirtual(this, mem, methDesc, Array.prototype.slice.call(arguments), tModCls.name);
								};
								var wrappedFn = methDesc.slice(-2) === ")Z" ? wrapJvmBoolFn(fn) : fn;
								if (rt && typeof rt.addMethod === "function") {
									rt.addMethod(tModCls.name, methName, methDesc, wrappedFn, modId);
								} else {
									tModCls.methods[methName + methDesc] = wrappedFn;
								}
								if (mxClsObj && mxClsObj.methods) { mxClsObj.methods[methName + methDesc] = wrappedFn; }
							})(modAccTarget, mName, mDesc, memberName || mName, !!accAnn, isSetter, isCtorInv, isStatic, shadowClsObj);
							wovenAnyModClass = true;
							attachedAnyMember = true;
							attached.push({ mixin: mixinName, target: targetCls, method: mName, annotation: accAnn ? "@Accessor" : "@Invoker", hook: "mod-accessor:" + (memberName || mName) });
							continue;
						}
						var targetDef = ensureBridgedTargetDef(targetCls);
						var addedAccIface = false;
						if (isMixinIface && targetDef.interfaces.indexOf(mixinName) < 0) {
							targetDef.interfaces.push(mixinName);
							addedAccIface = true;
							if (rt && typeof rt.registerNativeClass === "function") {
								rt.registerNativeClass(targetCls, { interfaces: targetDef.interfaces.slice() });
							}
						}
						(function (tCls, tDef, methName, methDesc, mem, isAcc, setFlag, ctorFlag, methStatic, mxClsObj, rmIfaceName) {
							var mappedMem = (rt && typeof rt.resolveMemberAlias === "function")
								? rt.resolveMemberAlias(tCls, mem) : mem;
							var fn = function (arg) {
								var nClsLive = (rt && rt.nativeClasses && typeof rt.nativeClasses.get === "function")
									? rt.nativeClasses.get(tCls) : null;
								if (ctorFlag) {
									var obj = ctx.makeObj(tCls, {});
									var initDescB = methDesc.slice(0, methDesc.lastIndexOf(")") + 1) + "V";
									var initFn = (tDef.methods && (tDef.methods["<init>" + initDescB] || tDef.methods["<init>"]))
										|| (nClsLive && nClsLive.methods && (nClsLive.methods["<init>" + initDescB] || nClsLive.methods["<init>"]));
									if (typeof initFn === "function") {
										initFn.apply(obj, arguments);
									}
									return obj;
								}
								if (methStatic) {
									if (isAcc) {
										if (setFlag && arguments.length >= 1) {
											if (rt && typeof rt.putStatic === "function") {
												try { rt.putStatic(tCls, mappedMem, "Ljava/lang/Object;", arg); return; } catch (e) {}
											}
											if (tDef.statics) { tDef.statics[mappedMem] = arg; }
											return;
										}
										if (rt && typeof rt.getStatic === "function") {
											try { return rt.getStatic(tCls, mappedMem, "Ljava/lang/Object;"); } catch (e) {}
										}
										return tDef.statics ? (tDef.statics[mappedMem] !== undefined ? tDef.statics[mappedMem] : tDef.statics[mem]) : null;
									}
									if (tDef.staticMethods) {
										var smf = tDef.staticMethods[mappedMem + methDesc] || tDef.staticMethods[mappedMem] || tDef.staticMethods[mem];
										if (typeof smf === "function") { return smf.apply(null, arguments); }
									}
									if (tDef.methods) {
										var mf = tDef.methods[mappedMem + methDesc] || tDef.methods[mappedMem] || tDef.methods[mem];
										if (typeof mf === "function") { return mf.apply(null, arguments); }
									}
									if (nClsLive && nClsLive.methods) {
										var nmf = nClsLive.methods[mappedMem + methDesc] || nClsLive.methods[mappedMem] || nClsLive.methods[mem];
										if (typeof nmf === "function") { return nmf.apply(null, arguments); }
									}
									return null;
								}
								var live = (this && getClassNameOf(this) === tCls) ? this : (resolveTargetLiveObject(ctx, tCls) || this);
								if (!live) { return null; }
								if (isAcc) {
									if (setFlag && arguments.length >= 1) {
										if (rt && typeof rt.putField === "function") {
											try { rt.putField(live, tCls, mappedMem, "Ljava/lang/Object;", arg); return; } catch (e) {}
										}
										live[mappedMem] = arg;
										return;
									}
									if (rt && typeof rt.getField === "function") {
										try { return rt.getField(live, tCls, mappedMem, "Ljava/lang/Object;"); } catch (e) {}
									}
									return live[mappedMem] !== undefined ? live[mappedMem] : live[mem];
								}
								if (tDef.methods && typeof tDef.methods[mappedMem + methDesc] === "function") {
									return tDef.methods[mappedMem + methDesc].apply(live, arguments);
								}
								if (nClsLive && nClsLive.methods && typeof nClsLive.methods[mappedMem + methDesc] === "function") {
									return nClsLive.methods[mappedMem + methDesc].apply(live, arguments);
								}
								if (typeof live[mappedMem] === "function") { return live[mappedMem].apply(live, arguments); }
								if (typeof live[mem] === "function") { return live[mem].apply(live, arguments); }
								if (tDef.methods) {
									var imf = tDef.methods[mappedMem] || tDef.methods[mem];
									if (typeof imf === "function") { return imf.apply(live, arguments); }
								}
								if (nClsLive && nClsLive.methods) {
									var nimf = nClsLive.methods[mappedMem] || nClsLive.methods[mem];
									if (typeof nimf === "function") { return nimf.apply(live, arguments); }
								}
								return null;
							};
							var wrappedFn = methDesc.slice(-2) === ")Z" ? wrapJvmBoolFn(fn) : fn;
							var fullKey = methName + methDesc;
							var nClsSnap = (rt && rt.nativeClasses && typeof rt.nativeClasses.get === "function") ? rt.nativeClasses.get(tCls) : null;
							var hadBare = Object.prototype.hasOwnProperty.call(tDef.methods, methName);
							var prevBare = hadBare ? tDef.methods[methName] : undefined;
							var hadFull = Object.prototype.hasOwnProperty.call(tDef.methods, fullKey);
							var prevFull = hadFull ? tDef.methods[fullKey] : undefined;
							var hadNativeBare = !!(nClsSnap && nClsSnap.methods && Object.prototype.hasOwnProperty.call(nClsSnap.methods, methName));
							var prevNativeBare = hadNativeBare ? nClsSnap.methods[methName] : undefined;
							var hadNativeFull = !!(nClsSnap && nClsSnap.methods && Object.prototype.hasOwnProperty.call(nClsSnap.methods, fullKey));
							var prevNativeFull = hadNativeFull ? nClsSnap.methods[fullKey] : undefined;
							tDef.methods[methName] = wrappedFn;
							tDef.methods[fullKey] = wrappedFn;
							if (mxClsObj && mxClsObj.methods) {
								mxClsObj.methods[fullKey] = wrappedFn;
								mxClsObj.methods[methName] = wrappedFn;
							}
							if (rt && typeof rt.registerNativeClass === "function") {
								var mPatch = {};
								mPatch[methName] = wrappedFn;
								mPatch[fullKey] = wrappedFn;
								rt.registerNativeClass(tCls, { methods: mPatch });
							}
							recordBridgedRollback(function () {
								var nCls = rt && rt.nativeClasses && typeof rt.nativeClasses.get === "function" ? rt.nativeClasses.get(tCls) : null;
								if (hadBare) { tDef.methods[methName] = prevBare; } else { delete tDef.methods[methName]; }
								if (hadFull) { tDef.methods[fullKey] = prevFull; } else { delete tDef.methods[fullKey]; }
								if (nCls && nCls.methods) {
									if (hadNativeBare) { nCls.methods[methName] = prevNativeBare; }
									else if (hadBare) { nCls.methods[methName] = prevBare; }
									else { delete nCls.methods[methName]; }
									if (hadNativeFull) { nCls.methods[fullKey] = prevNativeFull; }
									else if (hadFull) { nCls.methods[fullKey] = prevFull; }
									else { delete nCls.methods[fullKey]; }
								}
								if (rmIfaceName) {
									var ix = tDef.interfaces.indexOf(rmIfaceName);
									if (ix >= 0) { tDef.interfaces.splice(ix, 1); }
									if (nCls && Array.isArray(nCls.interfaces)) {
										var nix = nCls.interfaces.indexOf(rmIfaceName);
										if (nix >= 0) { nCls.interfaces.splice(nix, 1); }
									}
								}
								if (rt && typeof rt._invalidateCaches === "function") { rt._invalidateCaches(); }
							});
						})(targetCls, targetDef, mName, mDesc, memberName || mName, !!accAnn, isSetter, isCtorInv, isStatic, shadowClsObj, addedAccIface ? mixinName : null);
						attachedAnyMember = true;
						attached.push({ mixin: mixinName, target: targetCls, method: mName, annotation: accAnn ? "@Accessor" : "@Invoker", hook: "accessor:" + (memberName || mName) });
					}
					continue;
				}

				// Detect all 13 Mixin & MixinExtras injection/modification annotations with exact kind preservation
				var injAnn = findAnnotation(meth, "org/spongepowered/asm/mixin/injection/Inject");
				var mrvAnn = findAnnotation(meth, ["com/llamalad7/mixinextras/injector/ModifyReturnValue", "ModifyReturnValue"]);
				var mevAnn = findAnnotation(meth, ["com/llamalad7/mixinextras/injector/ModifyExpressionValue", "ModifyExpressionValue"]);
				var mrcAnn = findAnnotation(meth, ["com/llamalad7/mixinextras/injector/ModifyReceiver", "ModifyReceiver"]);
				var mvarAnn = findAnnotation(meth, "org/spongepowered/asm/mixin/injection/ModifyVariable");
				var mconAnn = findAnnotation(meth, "org/spongepowered/asm/mixin/injection/ModifyConstant");
				var margAnn = findAnnotation(meth, "org/spongepowered/asm/mixin/injection/ModifyArg");
				var margsAnn = findAnnotation(meth, "org/spongepowered/asm/mixin/injection/ModifyArgs");
				var redAnn = findAnnotation(meth, "org/spongepowered/asm/mixin/injection/Redirect");
				var wopAnn = findAnnotation(meth, "com/llamalad7/mixinextras/injector/wrapoperation/WrapOperation");
				var wmAnn = findAnnotation(meth, "com/llamalad7/mixinextras/injector/wrapmethod/WrapMethod");
				var wwcAnn = findAnnotation(meth, [
					"com/llamalad7/mixinextras/injector/v2/WrapWithCondition",
					"com/llamalad7/mixinextras/injector/WrapWithCondition"
				]);
				var ovwAnn = findAnnotation(meth, "org/spongepowered/asm/mixin/Overwrite");
				var activeAnn = injAnn || mrvAnn || mevAnn || mrcAnn || mvarAnn || mconAnn || margAnn || margsAnn || redAnn || wopAnn || wmAnn || wwcAnn || ovwAnn;
				if (!activeAnn) { continue; }

				var annKind = injAnn ? "Inject" : (mrvAnn ? "ModifyReturnValue" : (mevAnn ? "ModifyExpressionValue" :
					(mrcAnn ? "ModifyReceiver" : (mvarAnn ? "ModifyVariable" : (mconAnn ? "ModifyConstant" :
						(margAnn ? "ModifyArg" : (margsAnn ? "ModifyArgs" : (redAnn ? "Redirect" :
							(wopAnn ? "WrapOperation" : (wmAnn ? "WrapMethod" : (wwcAnn ? "WrapWithCondition" : "Overwrite")))))))))));

				var defs = extractDefinitions(meth, rmMap);
				var atSpecs = extractAtSpecs(activeAnn, rmMap, defs, annKind);
				var atPos = atSpecs[0] ? atSpecs[0].value : "HEAD";
				var sliceMap = extractSliceMap(activeAnn, rmMap);
				var sliceSpec = sliceMap ? (sliceMap[(atSpecs[0] && atSpecs[0].slice) || ""] || sliceMap[""] || null) : null;
				var targetMethodSpecs = extractMethodSelectors(activeAnn, rmMap, mName, !!ovwAnn);
				var hParams = parseJvmParamTypes(mDesc);
				var paramMeta = parseHandlerParamMeta(meth, hParams);
				var mxHDef = (shadowClsObj && shadowClsObj.methodDefs) ? shadowClsObj.methodDefs[mName + mDesc] : null;

				var wiredAny = false;
				for (var tIdx = 0; tIdx < activeTargets.length; tIdx++) {
					var canonTarget = activeTargets[tIdx];

					// TIER 1: Real Bytecode Weaving via translator.js addMethodWeave()
					var modTargetCls = resolveModTargetClass(canonTarget);
					if (modTargetCls && shadowClsObj && mxHDef && modTargetCls.methodDefs) {
						weaveClassLevelToModTarget(shadowClsObj, clsInfo, modTargetCls, shadowEntries, implPairs);
						var mxHCaller = makeCompiledMixinCaller(shadowClsObj, mxHDef);
						var weaveSpec = buildBytecodeWeaveSpec(annKind, priority, atSpecs, sliceSpec, mixinName, mName, mDesc, isStatic, mxHCaller, paramMeta, activeAnn);
						var modKeys = Object.keys(modTargetCls.methodDefs);
						var tier1Matched = false;
						for (var msIdxM = 0; msIdxM < targetMethodSpecs.length; msIdxM++) {
							var specM = mapRefmapEntry(rmMap, targetMethodSpecs[msIdxM]);
							for (var mki = 0; mki < modKeys.length; mki++) {
								var tkM = modKeys[mki];
								var tParen = tkM.indexOf("(");
								var tNameM = tParen >= 0 ? tkM.slice(0, tParen) : tkM;
								var tDescM = tParen >= 0 ? tkM.slice(tParen) : "";
								if (!matchMethodSelector(specM, tNameM, tDescM, rt) &&
									(specM === targetMethodSpecs[msIdxM] || !matchMethodSelector(targetMethodSpecs[msIdxM], tNameM, tDescM, rt))) {
									continue;
								}
								if (weaveSpec && rt && typeof rt.addMethodWeave === "function") {
									rt.addMethodWeave(canonTarget, tNameM, tDescM, weaveSpec, modId);
									wovenAnyModClass = true;
									tier1Matched = true;
									wiredAny = true;
									attachedAnyMember = true;
									attached.push({
										mixin: mixinName, target: canonTarget,
										method: tNameM, handler: mName,
										annotation: "@" + annKind, hook: "bytecode-weave:" + canonTarget + "." + tNameM
									});
								}
							}
						}
						if (tier1Matched) { continue; }
					}

					// TIER 2: Live WasmGC Game-Loop Event Hooks via MIXIN_HOOK_TABLE
					var tier2Matched = false;
					for (var msIdx = 0; msIdx < targetMethodSpecs.length; msIdx++) {
						var rawSpec = targetMethodSpecs[msIdx];
						var resolvedSpec = mapRefmapEntry(rmMap, rawSpec);
						var hookName = resolveMixinHookName(canonTarget, resolvedSpec, atPos) ||
							(resolvedSpec !== rawSpec ? resolveMixinHookName(canonTarget, rawSpec, atPos) : null);
						if (!hookName) { continue; }
						tier2Matched = true;
						wiredAny = true;
						attachedAnyMember = true;

						(function (mxCls, cTarget, mxMethod, mxDesc, mxStatic, hkName, aKind, shList, rcvBox, tgtMethod) {
							var plan = compileMixinParamPlan(mxDesc, hkName, aKind);
							var isRetMod = (aKind === "ModifyReturnValue" || aKind === "ModifyExpressionValue" || aKind === "ModifyConstant" || aKind === "Overwrite" || aKind === "Redirect" || aKind === "WrapOperation" || aKind === "WrapMethod");
							var receiver = null;
							var compiledFn = null;
							var nativeFn = null;
							var nativeOwner = null;
							var resolvedOnce = false;

							function resolveHandlerOnce() {
								if (resolvedOnce) { return; }
								resolvedOnce = true;
								if (!mxStatic && !receiver) {
									if (!rcvBox.receiver) {
										try { rcvBox.receiver = createMixinReceiver(ctx, mxCls, cTarget, shList); } catch (e0) { rcvBox.receiver = null; }
									}
									receiver = rcvBox.receiver;
								}
								if (rt && typeof rt.loadClass === "function" && typeof rt._lookupMethodHierarchy === "function") {
									try {
										var mxClsObj = rt.loadClass(mxCls);
										var found = rt._lookupMethodHierarchy(mxClsObj, mxMethod, mxDesc, false);
										if (found && typeof found.fn === "function") {
											if (found.fn.__isCompiled) {
												compiledFn = found.fn;
											} else {
												nativeFn = found.fn;
												nativeOwner = found.owner;
											}
										}
									} catch (e1) {}
								}
							}

							var compiledOffset = mxStatic ? 0 : 1;
							var reusableCompiledArgs = new Array(compiledOffset + plan.length);
							var reusablePlainArgs = new Array(plan.length);
							var busy = false;

							var hookFn = function (ev) {
								if (!resolvedOnce) {
									resolveHandlerOnce();
									if (!mxStatic) { reusableCompiledArgs[0] = receiver; }
								}
								if (!mxStatic && !receiver) {
									receiver = createMixinReceiver(ctx, mxCls, cTarget, shList);
									reusableCompiledArgs[0] = receiver;
								}
								var thisObj = receiver;
								if (!mxStatic && hkName === "keyDisplayName" && ev && ev.keyObj) {
									thisObj = ev.keyObj;
								}
								var ciObj = null;
								var acquiredKind = 0;
								if (plan.needsCir) {
									var initCir = (ev && ev.value !== undefined) ? ev.value : (hkName === "containerOpen" ? ctx._optIntOne : null);
									ciObj = acquireCir(ctx, mxMethod, initCir);
									acquiredKind = 2;
								} else if (plan.needsCi) {
									ciObj = acquireCi(ctx, mxMethod);
									acquiredKind = 1;
								}
								var useReuse = !busy;
								if (useReuse) { busy = true; }
								var retVal;
								try {
									if (compiledFn) {
										var cArgs = useReuse ? reusableCompiledArgs : new Array(compiledOffset + plan.length);
										if (!mxStatic) { cArgs[0] = thisObj; }
										fillMixinArgs(ctx, plan, cArgs, compiledOffset, ev, ciObj);
										retVal = compiledFn(rt, cArgs);
									} else if (nativeFn) {
										var nArgs = useReuse ? reusablePlainArgs : new Array(plan.length);
										fillMixinArgs(ctx, plan, nArgs, 0, ev, ciObj);
										retVal = nativeFn.apply(mxStatic ? nativeOwner : thisObj, nArgs);
									} else if (rt) {
										var pArgs = useReuse ? reusablePlainArgs : new Array(plan.length);
										fillMixinArgs(ctx, plan, pArgs, 0, ev, ciObj);
										if (mxStatic && typeof rt.invokeStatic === "function") {
											retVal = rt.invokeStatic(mxCls, mxMethod, mxDesc, pArgs);
										} else if (!mxStatic && typeof rt.invokeVirtual === "function") {
											retVal = rt.invokeVirtual(thisObj, mxMethod, mxDesc, pArgs, mxCls);
										} else if (!mxStatic && typeof rt.invokeSpecial === "function") {
											retVal = rt.invokeSpecial(thisObj, mxCls, mxMethod, mxDesc, pArgs);
										} else if (typeof rt.invoke === "function") {
											retVal = rt.invoke(mxStatic ? null : thisObj, mxCls, mxMethod, mxDesc, pArgs);
										}
									}
									if (ev && typeof ev === "object") {
										if (ciObj) {
											if (ciObj._cancelled) { ev.cancelled = true; }
											if (ciObj._hasReturnValue) {
												ev.returnValue = ciObj._returnValue;
												ev.value = ciObj._returnValue;
											} else if (isRetMod && retVal !== undefined) {
												ev.returnValue = retVal;
												ev.value = retVal;
											}
										} else if (isRetMod && retVal !== undefined) {
											ev.returnValue = retVal;
											ev.value = retVal;
										}
									}
									return ev && ev.returnValue !== undefined ? ev.returnValue : retVal;
								} finally {
									if (useReuse) {
										for (var rci = compiledOffset; rci < reusableCompiledArgs.length; rci++) { reusableCompiledArgs[rci] = undefined; }
										for (var rpi = 0; rpi < reusablePlainArgs.length; rpi++) { reusablePlainArgs[rpi] = undefined; }
										busy = false;
									}
									if (acquiredKind === 1) { releaseCi(ctx); }
									else if (acquiredKind === 2) { releaseCir(ctx); }
								}
							};

							if (hkName === "clientStarted") {
								if (!ctx._clientStartedFns) { ctx._clientStartedFns = []; }
								ctx._clientStartedFns.push({ modId: modId, fn: function () { hookFn({}); } });
								if (typeof ctx._ensureClientStartedDrainHook === "function") { ctx._ensureClientStartedDrainHook(); }
							} else if (hkName === "chatSend" && (tgtMethod === "sendCommand" || tgtMethod === "method_45730"
								|| tgtMethod === "sendChat" || tgtMethod === "method_45729")) {
								// sendChat and sendCommand share the chatSend hook, which sees every line typed.
								// Run each mixin only for its own method, with sendCommand's argument as vanilla
								// passes it (no leading "/"); otherwise fabric-api's client-command mixin
								// cancelled every chat message.
								var forCommand = tgtMethod === "sendCommand" || tgtMethod === "method_45730";
								registerHookOn(ctx, modId, hkName, function (ev) {
									var msg = String((ev && ev.message) || "");
									var isCommand = msg.charAt(0) === "/";
									if (isCommand !== forCommand) { return undefined; }
									if (!forCommand) { return hookFn(ev); }
									// Only commands a mod registered on the client belong to client-side handlers;
									// the stand-in dispatcher can't raise brigadier's "unknown command", which is how
									// fabric-api tells a server command apart, so server commands skip these mixins.
									var root = msg.slice(1).trim().split(/\s+/)[0];
									var roots = (ctx.commandDispatcher && ctx.commandDispatcher._roots) || [];
									var clientCommand = false;
									for (var ri = 0; ri < roots.length; ri++) {
										if (roots[ri] && roots[ri]._literal === root) { clientCommand = true; break; }
									}
									if (!clientCommand) { return undefined; }
									var sub = { message: msg.slice(1), cancelled: false };
									var r = hookFn(sub);
									if (sub.cancelled) { ev.cancelled = true; }
									return r;
								});
							} else {
								registerHookOn(ctx, modId, hkName, hookFn);
							}
						})(mixinName, canonTarget, mName, mDesc, isStatic, hookName, annKind, shadowEntries, mixinReceiverBox, stripMethodSpec(resolvedSpec));

						attached.push({
							mixin: mixinName, target: canonTarget,
							method: stripMethodSpec(resolvedSpec),
							handler: mName, annotation: "@" + annKind, hook: hookName
						});
					}
					if (tier2Matched) { continue; }

					// TIER 3: Universal Bridged-Method Weaving on ctx.nativeDefs[canonTarget]
					var bridgedDef = ensureBridgedTargetDef(canonTarget);
					for (var msIdx3 = 0; msIdx3 < targetMethodSpecs.length; msIdx3++) {
						var spec3 = mapRefmapEntry(rmMap, targetMethodSpecs[msIdx3]);
						if (weaveBridgedMethod(canonTarget, bridgedDef, spec3, annKind, atPos, mixinName, mName, mDesc, isStatic, shadowClsObj, mxHDef, paramMeta)) {
							wiredAny = true;
							attachedAnyMember = true;
							attached.push({
								mixin: mixinName, target: canonTarget,
								method: stripMethodSpec(spec3),
								handler: mName, annotation: "@" + annKind, hook: "bridged-weave:" + canonTarget + "." + stripMethodSpec(spec3)
							});
						}
					}
				}

				if (!wiredAny) {
					unsupported.push({
						mixin: mixinName, target: activeTargets.join(","),
						method: targetMethodSpecs.join(","),
						handler: mName, annotation: "@" + annKind,
						reason: "Target method could not be attached"
					});
				}
			}

			// Pure interface/field/duck mixins (e.g. @Mixin adding @Unique fields or @Implements interfaces without injection handlers)
			if (!attachedAnyMember && (implPairs.length > 0 || (clsInfo.interfaces && clsInfo.interfaces.length > 0) || fields.length > 0)) {
				attached.push({
					mixin: mixinName, target: activeTargets.join(","),
					method: "<class-weave>", handler: "<class>", annotation: "@Mixin", hook: "class-weave"
				});
			}
		}

		var prevAttachDefer = !!(rt && rt._deferInvalidate);
		if (rt && typeof rt === "object") { rt._deferInvalidate = true; }
		try {
			for (var i = 0; i < candidateNames.length; i++) {
				var mixinName = candidateNames[i];
				var clsInfo = classMap[mixinName];
				if (!clsInfo) { continue; }
				processSingleMixinClass(mixinName, clsInfo, refmapByMixin[mixinName] || null, pluginByMixin[mixinName] || null, true);
			}

			// Drain any previously deferred cross-mod mixins whose targets are now loaded
			if (ctx.deferredMixins && ctx.deferredMixins.length > 0) {
				drainDeferredMixinsImpl(rt);
			}
		} finally {
			if (rt && typeof rt === "object") {
				rt._deferInvalidate = prevAttachDefer;
				if (!prevAttachDefer && typeof rt._invalidateCaches === "function") {
					rt._invalidateCaches();
				}
			}
		}
		if (typeof ctx._replayCustomEntrypointsForMod === "function" && modRecord) {
			try { ctx._replayCustomEntrypointsForMod(modRecord); } catch (eRep) {}
		}

		var unsupportedTargets = [];
		for (var ui = 0; ui < unsupported.length; ui++) {
			var u = unsupported[ui];
			unsupportedTargets.push((u.target || u.mixin) + (u.method ? ("." + u.method) : ""));
		}
		return {
			attached: attached,
			unsupported: unsupported,
			skipped: skipped,
			mixinsAttached: attached.length,
			mixinsUnsupported: unsupported.length,
			mixinsSkipped: skipped.length,
			unsupportedTargets: unsupportedTargets,
			errors: []
		};
	}

	function drainDeferredMixinsImpl(rt) {
		var ctx = (rt && rt.__bridgeCtx) || activeBridgeCtx;
		if (!ctx || !ctx.deferredMixins || ctx.deferredMixins.length === 0) { return 0; }
		var remaining = [];
		var drained = 0;
		var list = ctx.deferredMixins;
		ctx.deferredMixins = remaining;
		for (var i = 0; i < list.length; i++) {
			var item = list[i];
			var hasTarget = rt && ((rt.definedClasses && typeof rt.definedClasses.has === "function" && rt.definedClasses.has(item.target)) ||
				(rt._pendingClassBuffers && typeof rt._pendingClassBuffers.has === "function" && rt._pendingClassBuffers.has(item.target)));
			if (hasTarget) {
				drained++;
				var singleParsed = Object.create(null);
				singleParsed[item.mixinName] = item.clsInfo;
				var singleCfg = [{ config: { mixins: [item.mixinName] }, refmap: item.rmMap ? { mappings: (function () { var m = {}; m[item.mixinName] = item.rmMap; return m; })() } : null }];
				try {
					attachMixinsImpl(rt, { id: item.modId }, singleCfg, singleParsed);
				} catch (eDr) {}
			} else {
				remaining.push(item);
			}
		}
		return drained;
	}

	function renderHudOverlayImpl(renderCtx) {
		var ctx = (renderCtx && renderCtx.rt && renderCtx.rt.__bridgeCtx) || activeBridgeCtx;
		if (!ctx) { return; }

		var hudFns = ctx._hudRenderFns;
		var hasFabricHud = hudFns.length > 0;
		var hasHookHud = hasRegisteredHooks(ctx, "hudRender");
		var hasDebugHud = hasRegisteredHooks(ctx, "debugHudRender");
		var hasContainerRender = !!(renderCtx && renderCtx.containerScreen && hasRegisteredHooks(ctx, "containerRender"));
		var hasCustomCb = !!(renderCtx && typeof renderCtx.callback === "function");

		if (!hasFabricHud && !hasHookHud && !hasDebugHud && !hasContainerRender && !hasCustomCb) {
			clearHudOverlayForCtx(ctx);
			return;
		}

		ctx.dispatchDepth++;
		try {
			var frameSeq = (renderCtx && renderCtx.frameInfo && typeof renderCtx.frameInfo.frame === "number")
				? renderCtx.frameInfo.frame : -1;
			var st = ctx.refreshStateCache(renderCtx && renderCtx.state, frameSeq);

			// Respect Minecraft F1 hideGui option
			if (ctx.hideGuiLocal || (ctx.optionsSingleton && ctx.optionsSingleton.hideGui)) {
				clearHudOverlayForCtx(ctx);
				return;
			}

			var m = computeWindowMetrics(ctx);
			var tickDelta = (renderCtx && typeof renderCtx.tickDelta === "number")
				? renderCtx.tickDelta
				: Math.min(1, Math.max(0, (Date.now() - ctx.lastTickTimeMs) / 50));

			var gg = getGuiGraphicsInstance(ctx);
			gg._ctx = ctx;
			gg._guiWidth = m.guiWidth;
			gg._guiHeight = m.guiHeight;
			gg._guiScale = m.guiScale;
			var dt = getDeltaTrackerInstance(ctx, tickDelta);

			// Immediate fallback only when a caller supplies a custom raw-c2d callback
			if (hasCustomCb) {
				var ovImm = ensureOverlayCanvas(ctx);
				if (!ovImm || !ovImm.ctx2d) { return; }
				var c2dImm = ovImm.ctx2d;
				if (!ctx._overlayVisible) {
					ovImm.canvas.style.display = "block";
					ctx._overlayVisible = true;
				}
				c2dImm.clearRect(0, 0, ovImm.canvas.width, ovImm.canvas.height);
				gg._recording = false;
				gg._ctx2d = c2dImm;
				c2dImm.save();
				c2dImm.scale(m.guiScale, m.guiScale);
				c2dImm.imageSmoothingEnabled = false;
				try {
					if (hasHookHud) {
						var evImm = ctx._hudEv;
						evImm.guiGraphics = gg; evImm.deltaTracker = dt; evImm.tickDelta = tickDelta;
						evImm.guiWidth = m.guiWidth; evImm.guiHeight = m.guiHeight; evImm.guiScale = m.guiScale; evImm.state = st;
						fireHooks(ctx, "hudRender", evImm);
					} else if (hasFabricHud) {
						for (var ii = 0, inLen = hudFns.length; ii < inLen; ii++) {
							try { hudFns[ii](gg, dt); } catch (e0) { console.error("[jvm-bridge] HUD listener error:", e0); }
						}
					}
					renderCtx.callback(gg, dt, c2dImm, m);
					ctx._overlayDirty = true;
					ctx._cmdPrevCount = -1;
				} catch (e) {
					console.error("[jvm-bridge] HUD render error:", e);
				} finally {
					c2dImm.restore();
				}
				return;
			}

			// Record frame draw commands into flat reusable buffer for dirty-check
			ctx._cmdCurCount = 0;
			ctx._cmdCurHash = 0x811c9dc5 | 0;
			gg._recording = true;
			gg._ctx2d = null;
			try {
				if (hasHookHud) {
					var ev = ctx._hudEv;
					ev.guiGraphics = gg; ev.deltaTracker = dt; ev.tickDelta = tickDelta;
					ev.guiWidth = m.guiWidth; ev.guiHeight = m.guiHeight; ev.guiScale = m.guiScale; ev.state = st;
					fireHooks(ctx, "hudRender", ev);
				} else if (hasFabricHud) {
					for (var hi = 0, hn = hudFns.length; hi < hn; hi++) {
						try { hudFns[hi](gg, dt); } catch (e1) { console.error("[jvm-bridge] HUD listener error:", e1); }
					}
				}
				if (hasDebugHud && st && st.debugOverlay) {
					var dev = ctx._hudEv;
					dev.guiGraphics = gg; dev.deltaTracker = dt; dev.tickDelta = tickDelta;
					dev.guiWidth = m.guiWidth; dev.guiHeight = m.guiHeight; dev.guiScale = m.guiScale; dev.state = st;
					fireHooks(ctx, "debugHudRender", dev);
				}
				if (hasContainerRender) {
					var cev = ctx._hudEv;
					cev.guiGraphics = gg; cev.deltaTracker = dt; cev.tickDelta = tickDelta;
					cev.guiWidth = m.guiWidth; cev.guiHeight = m.guiHeight; cev.guiScale = m.guiScale; cev.state = st;
					fireHooks(ctx, "containerRender", cev);
				}
			} catch (e) {
				console.error("[jvm-bridge] HUD render error:", e);
			} finally {
				gg._recording = false;
			}

			// 0 commands drawn: clear once and hide overlay canvas so compositor skips it completely
			if (ctx._cmdCurCount === 0) {
				if (ctx._overlayVisible || ctx._overlayDirty || ctx._cmdPrevCount > 0) {
					clearHudOverlayForCtx(ctx);
				}
				return;
			}

			var ov = ensureOverlayCanvas(ctx);
			if (!ov || !ov.ctx2d) { return; }
			var c2d = ov.ctx2d;
			m = ov.metrics;

			// Steady HUD frame fast path: identical commands + size + guiScale -> 0 clearRect, 0 GPU redraw!
			if (ctx._overlayVisible &&
				m.fbW === ctx._lastRenderW &&
				m.fbH === ctx._lastRenderH &&
				m.guiScale === ctx._lastRenderScale &&
				hudCmdsEqual(ctx)) {
				return;
			}

			if (!ctx._overlayVisible) {
				ov.canvas.style.display = "block";
				ctx._overlayVisible = true;
			}

			c2d.clearRect(0, 0, ov.canvas.width, ov.canvas.height);
			c2d.save();
			c2d.scale(m.guiScale, m.guiScale);
			c2d.imageSmoothingEnabled = false;
			try {
				replayHudCmds(ctx, c2d);
			} catch (e2) {
				console.error("[jvm-bridge] HUD replay error:", e2);
			} finally {
				c2d.restore();
			}

			// Swap current & previous command buffers with zero allocation
			var tmpN = ctx._cmdPrevNum; ctx._cmdPrevNum = ctx._cmdCurNum; ctx._cmdCurNum = tmpN;
			var tmpS = ctx._cmdPrevStr; ctx._cmdPrevStr = ctx._cmdCurStr; ctx._cmdCurStr = tmpS;
			ctx._cmdPrevCount = ctx._cmdCurCount;
			ctx._cmdPrevHash = ctx._cmdCurHash;
			ctx._lastRenderW = m.fbW;
			ctx._lastRenderH = m.fbH;
			ctx._lastRenderScale = m.guiScale;
			ctx._overlayDirty = true;
		} finally {
			ctx.dispatchDepth--;
		}
	}

	function applyLiveDynamicModifiers(ctx) {
		var em = ctx.eagler();
		if (!em) { return; }
		if (hasRegisteredHooks(ctx, "fovModifier") && typeof em.getFov === "function" && typeof em.setFov === "function") {
			var curFov = em.getFov();
			if (!ctx.fovOverrideActive) { ctx.baseFov = curFov; }
			var baseF = ctx.baseFov !== null ? ctx.baseFov : curFov;
			var fovEv = ctx._fovEv;
			fovEv.value = baseF;
			fovEv.returnValue = undefined;
			fovEv.cancelled = false;
			fireHooks(ctx, "fovModifier", fovEv);
			var targetFov = fovEv.returnValue !== undefined ? toNum(fovEv.returnValue) : toNum(fovEv.value);
			if (!isNaN(targetFov) && Math.abs(targetFov - baseF) > 0.25) {
				ctx.fovOverrideActive = true;
				var clampedFov = Math.max(30, Math.min(110, Math.round(targetFov)));
				if (clampedFov !== curFov) { em.setFov(clampedFov); }
			} else if (ctx.fovOverrideActive && ctx.baseFov !== null) {
				ctx.fovOverrideActive = false;
				if (ctx.baseFov !== curFov) { em.setFov(ctx.baseFov); }
			}
		}

		if (hasRegisteredHooks(ctx, "gammaModifier") && typeof em.getGamma === "function" && typeof em.setGamma === "function") {
			var curG = em.getGamma();
			if (!ctx.gammaOverrideActive) { ctx.baseGamma = curG; }
			var baseG = ctx.baseGamma !== null ? ctx.baseGamma : curG;
			var gEv = ctx._gammaEv;
			gEv.value = baseG;
			gEv.returnValue = undefined;
			gEv.cancelled = false;
			fireHooks(ctx, "gammaModifier", gEv);
			var targetG = gEv.returnValue !== undefined ? toNum(gEv.returnValue) : toNum(gEv.value);
			if (!isNaN(targetG) && Math.abs(targetG - baseG) > 0.01) {
				ctx.gammaOverrideActive = true;
				if (Math.abs(targetG - curG) > 1e-4) { em.setGamma(targetG); }
			} else if (ctx.gammaOverrideActive && ctx.baseGamma !== null) {
				ctx.gammaOverrideActive = false;
				if (Math.abs(ctx.baseGamma - curG) > 1e-4) { em.setGamma(ctx.baseGamma); }
			}
		}
	}

	function resetWorldSingletons(ctx) {
		if (!ctx) { return; }
		ctx.playerSingleton = null;
		ctx.levelSingleton = null;
		ctx.foodDataSingleton = null;
	}

	function attachLiveEventPump(ctx) {
		if (ctx.pumpInstalled) { return; }
		var em = ctx.eagler();
		if (!em || typeof em.onTick !== "function") {
			// Retry shortly in browser environments until WebMods.install() populates window.EaglerMods
			ctx._pumpRetries = (ctx._pumpRetries || 0) + 1;
			if (ctx._pumpRetries <= 80 && typeof window !== "undefined" && typeof window.addEventListener === "function" && typeof setTimeout === "function") {
				setTimeout(function () { attachLiveEventPump(ctx); }, 250);
			}
			return;
		}
		ctx.pumpInstalled = true;

		// When WebMods.java drives JVM lifecycle hooks directly (jsEmitJvmTick, jsEmitJvmHudRender,
		// jsDispatchJvmScreenInit/WorldJoin/WorldLeave, jsDispatchJvmChatSend), skip registering permanent
		// __global__ EaglerMods listeners and sendChat wrappers to avoid double dispatch.
		if (root.__mcWebModsDrivesJvm) {
			return;
		}

		// Wrap EaglerMods.sendChat once so Brigadier client commands & ClientSendMessageEvents intercept cleanly
		if (typeof em.sendChat === "function" && !em.__jvmSendChatWrapped) {
			var origSendChat = em.sendChat.bind(em);
			em.__jvmSendChatWrapped = true;
			em.sendChat = function (msg) {
				var ev = { message: String(msg == null ? "" : msg), cancelled: false };
				fireHooks(ctx, "chatSend", ev);
				if (ev.cancelled) { return; }
				return origSendChat(ev.message);
			};
		}

		em.onTick(function (st, tickNum) {
			if (typeof tickNum === "number" && tickNum === ctx.lastTickNumber) { return; }
			ctx.lastTickNumber = tickNum;
			ctx.lastTickTimeMs = Date.now();
			ctx.sprintingLocal = null;
			ctx.yawLocal = null;
			ctx.pitchLocal = null;

			ctx.dispatchDepth++;
			try {
				// Refresh cached state ONCE at tickStart (0 WASM / 0 JSON calls on all subsequent getters)
				var curState = ctx.refreshStateCache(st, -1);
				var inWorld = !!(curState && curState.inWorld);

				var tickEv = ctx._tickEv;
				tickEv.tick = tickNum;
				tickEv.state = curState;
				tickEv.cancelled = false;

				// 1. tickStart (single dense Fabric dispatcher hook + Mixin hooks)
				if (hasRegisteredHooks(ctx, "tickStart")) {
					fireHooks(ctx, "tickStart", tickEv);
				}

				// 2. playerTick (Mixin hooks)
				if (inWorld && curState.player && hasRegisteredHooks(ctx, "playerTick")) {
					fireHooks(ctx, "playerTick", tickEv);
				}

				// 3. tickEnd (single dense Fabric dispatcher hook + Mixin hooks)
				if (hasRegisteredHooks(ctx, "tickEnd")) {
					fireHooks(ctx, "tickEnd", tickEv);
				}

				applyLiveDynamicModifiers(ctx);
			} finally {
				ctx.dispatchDepth--;
			}
		});

		if (typeof em.onFrame === "function") {
			em.onFrame(function (info) {
				if (info && typeof info.frame === "number" && info.frame === ctx.lastFrameNumber) { return; }
				if (info && typeof info.frame === "number") { ctx.lastFrameNumber = info.frame; }
				var fCtx = ctx._frameRenderCtx;
				fCtx.rt = ctx.rt;
				fCtx.frameInfo = info;
				renderHudOverlayImpl(fCtx);
			});
		}
		if (typeof em.onScreenChange === "function") {
			em.onScreenChange(function (next, prev, title) {
				ctx.cachedStateSeq = -1;
				ctx.cachedStateTime = 0;
				ctx.refreshStateCache(null, -1);
				fireHooks(ctx, "screenInit", { screen: next, prev: prev, title: title, screenObj: makeScreenObj(ctx, next, title) });
			});
		}
		if (typeof em.onWorldJoin === "function") {
			em.onWorldJoin(function (dim) {
				ctx.cachedStateSeq = -1;
				ctx.cachedStateTime = 0;
				ctx.refreshStateCache(null, -1);
				fireHooks(ctx, "worldJoin", { dimension: dim });
			});
		}
		if (typeof em.onWorldLeave === "function") {
			em.onWorldLeave(function () {
				ctx.cachedStateSeq = -1;
				ctx.cachedStateTime = 0;
				ctx.refreshStateCache(null, -1);
				fireHooks(ctx, "worldLeave", {});
				resetWorldSingletons(ctx);
			});
		}
	}

	// Hook bitmask layout shared with WebMods.java (Lo: bits 0..31, Hi: bits 0..31)
	var HOOK_BIT_NAMES_LO = [
		"fovModifier", "gammaModifier", "debugHudRender", "hudRender",
		"tickStart", "playerTick", "tickEnd", "screenInit",
		"screenChange", "containerOpen", "containerClose", "containerRender",
		"worldJoin", "worldLeave", "serverStart", "recipesUpdated",
		"tagsUpdated", "playerChangeDimension", "entityHurt", "entityDeath",
		"playerRespawn", "entityMount", "entityDismount", "chatSend",
		"chatReceive", "mouse", "clientLeftClick", "clientRightClick",
		"scroll", "mouseTurn", "tooltipRender", "optionsSave"
	];
	var HOOK_BIT_NAMES_HI = [
		"fogSetup", "entityLoad", "entityJoin", "entityUnload",
		"soundPlay", "key", "optionsLoad", "frameStart",
		"frameEnd", "worldRenderStart", "worldRenderEnd", "levelExtract",
		"cameraUpdate", "mouseGrab", "mouseRelease", "gameEvent",
		"chunkLoad", "blockUse", "blockBreak", "entityInteract",
		"itemUse", "resourceReload"
	];

	function computeHookMask(ctx, names) {
		if (!ctx) { return 0; }
		var mask = 0;
		for (var i = 0; i < names.length; i++) {
			if (hasRegisteredHooks(ctx, names[i])) { mask |= (1 << i); }
		}
		return mask | 0;
	}

	var Bridge = {
		version: "1.1.0",
		fs: VFS,
		GLFW_KEYS: GLFW_KEYS,
		install: function (rt) {
			var ctx = buildBridgeContext(rt);
			if (rt && typeof rt === "object") {
				rt.__bridgeCtx = ctx;
				// Wrap unregisterMod so unloading mods cleans dense Fabric listeners & hides empty HUD overlay
				if (typeof rt.unregisterMod === "function" && !rt.__bridgeUnregisterWrapped) {
					var origUnregisterMod = rt.unregisterMod.bind(rt);
					rt.__bridgeUnregisterWrapped = true;
					rt.unregisterMod = function (modId) {
						var res = origUnregisterMod(modId);
						ctx.removeModListeners(modId);
						if (ctx._hudRenderFns.length === 0 && !hasRegisteredHooks(ctx, "hudRender")
							&& !hasRegisteredHooks(ctx, "debugHudRender") && !hasRegisteredHooks(ctx, "containerRender")) {
							clearHudOverlayForCtx(ctx);
						}
						return res;
					};
				}
			}
			activeBridgeCtx = ctx;
			var replacedRt = false;
			for (var ari = 0; ari < InputState.activeRuntimes.length; ari++) {
				var existing = InputState.activeRuntimes[ari];
				if (existing === ctx || (rt && existing && existing.rt === rt)) {
					InputState.activeRuntimes[ari] = ctx;
					replacedRt = true;
					break;
				}
			}
			if (!replacedRt) {
				InputState.activeRuntimes.push(ctx);
			}
			var hadDefer = !!(rt && rt._deferInvalidate);
			if (rt && typeof rt === "object") { rt._deferInvalidate = true; }
			try {
				installJavaLang(ctx);
				installJavaIoAndSystem(ctx);
				installJavaUtil(ctx);
				installGsonAndLoggers(ctx);
				installFabricAndBrigadier(ctx);
				installMinecraftBridge(ctx);
				installMixinClasses(ctx);
			} finally {
				if (rt && typeof rt === "object") {
					rt._deferInvalidate = hadDefer;
					if (!hadDefer && typeof rt._invalidateCaches === "function") {
						rt._invalidateCaches();
					}
				}
			}
			InputState.attachDomListeners();
			attachLiveEventPump(ctx);
			return ctx;
		},
		attachMixins: function (rt, modRecord, mixinConfigs, parsedClasses) {
			return attachMixinsImpl(rt, modRecord, mixinConfigs, parsedClasses);
		},
		drainDeferredMixins: function (rt) {
			return drainDeferredMixinsImpl(rt);
		},
		getHookBitmaskLo: function () {
			if (!activeBridgeCtx) { return 0; }
			var lo = computeHookMask(activeBridgeCtx, HOOK_BIT_NAMES_LO);
			if (activeBridgeCtx._hudRenderFns && activeBridgeCtx._hudRenderFns.length > 0) { lo |= (1 << 3); }
			return lo | 0;
		},
		getHookBitmaskHi: function () {
			return computeHookMask(activeBridgeCtx, HOOK_BIT_NAMES_HI);
		},
		getHookEpoch: function () {
			return activeBridgeCtx ? (activeBridgeCtx._hookEpoch | 0) : 0;
		},
		hasAnyRealHooks: function () {
			var ctx0 = activeBridgeCtx;
			if (!ctx0) { return false; }
			if (ctx0._hudRenderFns && ctx0._hudRenderFns.length > 0) { return true; }
			var rt0 = ctx0.rt;
			if (rt0 && rt0.hooks) {
				if (typeof rt0.hooks.forEach === "function") {
					var found = false;
					rt0.hooks.forEach(function (bucket) {
						if (Array.isArray(bucket) && bucket.length > 0) { found = true; }
					});
					if (found) { return true; }
				} else {
					var ks = Object.keys(rt0.hooks);
					for (var i = 0; i < ks.length; i++) {
						var bucket = rt0.hooks[ks[i]];
						if (Array.isArray(bucket) && bucket.length > 0) { return true; }
					}
				}
			}
			return false;
		},
		renderHudOverlayDispatchesHud: true,
		renderHudOverlay: function (ctx) {
			return renderHudOverlayImpl(ctx);
		},
		prepareTick: function (tickNum, passedState) {
			if (!activeBridgeCtx) { return; }
			activeBridgeCtx.lastTickNumber = tickNum;
			activeBridgeCtx.lastTickTimeMs = Date.now();
			activeBridgeCtx.sprintingLocal = null;
			activeBridgeCtx.yawLocal = null;
			activeBridgeCtx.pitchLocal = null;
			activeBridgeCtx.refreshStateCache(passedState || null, -1);
			if (typeof activeBridgeCtx._drainClientStarted === "function") {
				activeBridgeCtx._drainClientStarted();
			}
		},
		drainClientStarted: function () {
			if (activeBridgeCtx && typeof activeBridgeCtx._drainClientStarted === "function") {
				activeBridgeCtx._drainClientStarted();
			}
		},
		dispatchChatSend: function (msg) {
			if (!activeBridgeCtx || !hasRegisteredHooks(activeBridgeCtx, "chatSend")) { return false; }
			var ev = { message: String(msg == null ? "" : msg), cancelled: false };
			fireHooks(activeBridgeCtx, "chatSend", ev);
			return !!ev.cancelled;
		},
		dispatchChatSendEx: function (msg) {
			var orig = String(msg == null ? "" : msg);
			if (!activeBridgeCtx || !hasRegisteredHooks(activeBridgeCtx, "chatSend")) { return orig; }
			var ev = { message: orig, cancelled: false };
			fireHooks(activeBridgeCtx, "chatSend", ev);
			if (ev.cancelled) { return null; }
			return ev.message != null ? String(ev.message) : orig;
		},
		dispatchChatReceive: function (msg) {
			if (!activeBridgeCtx || !hasRegisteredHooks(activeBridgeCtx, "chatReceive")) { return false; }
			var ev = { message: String(msg == null ? "" : msg), cancelled: false };
			fireHooks(activeBridgeCtx, "chatReceive", ev);
			return !!ev.cancelled;
		},
		dispatchKey: function (key, scancode, action, modifiers) {
			if (!activeBridgeCtx || !hasRegisteredHooks(activeBridgeCtx, "key")) { return false; }
			var ev = InputState._keyEv;
			ev.key = key | 0;
			ev.scancode = scancode | 0;
			ev.action = action | 0;
			ev.modifiers = modifiers | 0;
			ev.cancelled = false;
			fireHooks(activeBridgeCtx, "key", ev);
			return !!ev.cancelled;
		},
		dispatchMouseButton: function (button, action, modifiers) {
			if (!activeBridgeCtx) { return false; }
			var ctx0 = activeBridgeCtx;
			var btn = button | 0;
			var act = action | 0;
			if (hasRegisteredHooks(ctx0, "mouse")) {
				var ev = InputState._mouseEv;
				ev.button = btn;
				ev.action = act;
				ev.modifiers = modifiers | 0;
				ev.cancelled = false;
				fireHooks(ctx0, "mouse", ev);
				if (ev.cancelled) { return true; }
			}
			if (act === 1) {
				var st = ctx0.getGameState(false);
				if (st && st.inWorld && !st.screen) {
					if (btn === 0 && hasRegisteredHooks(ctx0, "clientLeftClick")) {
						var lEv = InputState._clickEv;
						lEv.button = 0; lEv.cancelled = false;
						fireHooks(ctx0, "clientLeftClick", lEv);
						if (lEv.cancelled) { return true; }
					} else if (btn === 1 && hasRegisteredHooks(ctx0, "clientRightClick")) {
						var rEv = InputState._clickEv;
						rEv.button = 1; rEv.cancelled = false;
						fireHooks(ctx0, "clientRightClick", rEv);
						if (rEv.cancelled) { return true; }
					}
				}
			}
			return false;
		},
		dispatchMouseScroll: function (dx, dy) {
			if (!activeBridgeCtx || !hasRegisteredHooks(activeBridgeCtx, "scroll")) { return false; }
			var ev = InputState._scrollEv;
			ev.horizontal = toNum(dx);
			ev.vertical = toNum(dy);
			ev.xoffset = ev.horizontal;
			ev.yoffset = ev.vertical;
			ev.cancelled = false;
			fireHooks(activeBridgeCtx, "scroll", ev);
			return !!ev.cancelled;
		},
		dispatchMouseTurn: function (sensMod) {
			if (!activeBridgeCtx || !hasRegisteredHooks(activeBridgeCtx, "mouseTurn")) { return sensMod; }
			var ev = InputState._turnEv;
			ev.value = toNum(sensMod);
			ev.returnValue = undefined;
			ev.cancelled = false;
			fireHooks(activeBridgeCtx, "mouseTurn", ev);
			if (ev.cancelled) { return 0; }
			var out = ev.returnValue !== undefined ? toNum(ev.returnValue) : toNum(ev.value);
			return isNaN(out) ? sensMod : out;
		},
		dispatchTooltip: function (itemId, count, linesArr, x, y, damage, maxDamage) {
			if (!activeBridgeCtx || !hasRegisteredHooks(activeBridgeCtx, "tooltipRender")) { return null; }
			var ctx0 = activeBridgeCtx;
			var idStr = String(itemId || "minecraft:air");
			var itemObj = ctx0.makeObj("net/minecraft/world/item/Item", { _id: idStr, _name: idStr });
			var stack = (!itemId || idStr === "minecraft:air" || (count | 0) <= 0)
				? ctx0.emptyItemStack
				: ctx0.makeObj("net/minecraft/world/item/ItemStack", {
					_id: idStr, _name: (linesArr && linesArr[0]) || idStr, _count: count | 0,
					_damage: (damage | 0), _maxDamage: (maxDamage | 0), _item: itemObj
				});
			var compLines = [];
			if (linesArr && linesArr.length) {
				for (var i = 0; i < linesArr.length; i++) {
					compLines.push(makeComponentLiteral(ctx0, linesArr[i]));
				}
			}
			var jList = makeJavaList(ctx0, compLines);
			var origLen = compLines.length;
			var ev = { itemStack: stack, list: jList, x: x | 0, y: y | 0, guiGraphics: getGuiGraphicsInstance(ctx0), cancelled: false };
			fireHooks(ctx0, "tooltipRender", ev);
			var arr = jList._items || jList._arr || compLines;
			var out = [];
			var changed = arr.length !== origLen;
			for (var j = 0; j < arr.length; j++) {
				var txt = componentToText(arr[j]);
				if (!changed && (!linesArr || txt !== String(linesArr[j] == null ? "" : linesArr[j]))) {
					changed = true;
				}
				out.push(txt);
			}
			return changed ? out : null;
		},
		dispatchFogSetup: function (envStart, envEnd, renderDistance, rdStart, rdEnd, skyEnd, cloudEnd) {
			if (!activeBridgeCtx || !hasRegisteredHooks(activeBridgeCtx, "fogSetup")) { return null; }
			var ctx0 = activeBridgeCtx;
			var fogObj = ctx0._scratchFogObj;
			if (!fogObj) {
				fogObj = ctx0.makeObj("net/minecraft/client/renderer/fog/FogData", {
					environmentalStart: 0, environmentalEnd: 0,
					renderDistanceStart: 0, renderDistanceEnd: 0,
					skyEnd: 0, cloudEnd: 0
				});
				ctx0._scratchFogObj = fogObj;
			}
			var es = Math.fround(toNum(envStart));
			var ee = Math.fround(toNum(envEnd));
			fogObj.environmentalStart = es;
			fogObj.environmentalEnd = ee;
			fogObj.renderDistanceStart = rdStart !== undefined ? Math.fround(toNum(rdStart)) : es;
			fogObj.renderDistanceEnd = rdEnd !== undefined ? Math.fround(toNum(rdEnd)) : ee;
			fogObj.skyEnd = skyEnd !== undefined ? Math.fround(toNum(skyEnd)) : ee;
			fogObj.cloudEnd = cloudEnd !== undefined ? Math.fround(toNum(cloudEnd)) : ee;
			var ev = InputState._fogEv;
			ev.fogData = fogObj;
			ev.renderDistance = toNum(renderDistance);
			ev.value = fogObj;
			ev.cancelled = false;
			fireHooks(ctx0, "fogSetup", ev);
			ev.fogData = null;
			ev.value = null;
			var res = InputState._fogRes;
			res.cancelled = !!ev.cancelled;
			res.environmentalStart = fogObj.environmentalStart;
			res.environmentalEnd = fogObj.environmentalEnd;
			res.renderDistanceStart = fogObj.renderDistanceStart;
			res.renderDistanceEnd = fogObj.renderDistanceEnd;
			res.skyEnd = fogObj.skyEnd;
			res.cloudEnd = fogObj.cloudEnd;
			return res;
		},
		dispatchEntityLoad: function (entityId, entityType) {
			if (!activeBridgeCtx) { return; }
			var ctx0 = activeBridgeCtx;
			var hasL = hasRegisteredHooks(ctx0, "entityLoad");
			var hasJ = hasRegisteredHooks(ctx0, "entityJoin");
			if (!hasL && !hasJ) { return; }
			var ent = ctx0.makeObj("net/minecraft/world/entity/Entity", { _entityId: entityId | 0, _typeId: String(entityType || "minecraft:entity") });
			var ev = InputState._entityEv;
			ev.entity = ent;
			ev.level = getLevelInstance(ctx0);
			ev.cancelled = false;
			if (hasL) { fireHooks(ctx0, "entityLoad", ev); }
			if (hasJ) { fireHooks(ctx0, "entityJoin", ev); }
			ev.entity = null;
			ev.level = null;
		},
		dispatchEntityUnload: function (entityId, entityType) {
			if (!activeBridgeCtx || !hasRegisteredHooks(activeBridgeCtx, "entityUnload")) { return; }
			var ctx0 = activeBridgeCtx;
			var ent = ctx0.makeObj("net/minecraft/world/entity/Entity", { _entityId: entityId | 0, _typeId: String(entityType || "minecraft:entity") });
			var ev = InputState._entityEv;
			ev.entity = ent;
			ev.level = getLevelInstance(ctx0);
			ev.cancelled = false;
			fireHooks(ctx0, "entityUnload", ev);
			ev.entity = null;
			ev.level = null;
		},
		dispatchSoundPlay: function (soundId, volume, pitch) {
			if (!activeBridgeCtx || !hasRegisteredHooks(activeBridgeCtx, "soundPlay")) { return false; }
			var ctx0 = activeBridgeCtx;
			var idDef = ctx0.nativeDefs["net/minecraft/resources/Identifier"];
			var parsedId = (idDef && idDef.staticMethods && typeof idDef.staticMethods.parse === "function")
				? idDef.staticMethods.parse(soundId || "minecraft:empty")
				: ctx0.makeObj("net/minecraft/resources/Identifier", { _ns: "minecraft", _path: String(soundId || "empty") });
			var snd = ctx0.makeObj("net/minecraft/client/resources/sounds/SoundInstance", {
				_id: parsedId,
				_volume: Math.fround(volume != null ? toNum(volume) : 1.0),
				_pitch: Math.fround(pitch != null ? toNum(pitch) : 1.0)
			});
			var ev = InputState._soundEv;
			ev.sound = snd;
			ev.cancelled = false;
			fireHooks(ctx0, "soundPlay", ev);
			var cancelled = !!ev.cancelled;
			ev.sound = null;
			return cancelled;
		},
		dispatchSimpleEvent: function (hookName, payload) {
			if (!activeBridgeCtx || !hasRegisteredHooks(activeBridgeCtx, hookName)) { return false; }
			var ev;
			if (payload && typeof payload === "object") {
				ev = payload;
				if (ev.cancelled === undefined) { ev.cancelled = false; }
			} else {
				ev = InputState._simpleEv;
				ev.cancelled = false;
			}
			fireHooks(activeBridgeCtx, hookName, ev);
			return !!ev.cancelled;
		},
		dispatchBlockAction: function (hookName, x, y, z) {
			if (!activeBridgeCtx || !hasRegisteredHooks(activeBridgeCtx, hookName)) { return false; }
			var ev = InputState._blockEv;
			ev.pos = makeBlockPosObj(activeBridgeCtx, x | 0, y | 0, z | 0);
			ev.level = getLevelInstance(activeBridgeCtx);
			ev.cancelled = false;
			fireHooks(activeBridgeCtx, hookName, ev);
			var cancelled = !!ev.cancelled;
			ev.pos = null;
			ev.level = null;
			return cancelled;
		},
		invalidateStateCache: function () {
			if (!activeBridgeCtx) { return; }
			activeBridgeCtx.cachedStateSeq = -1;
			activeBridgeCtx.cachedStateTime = 0;
			activeBridgeCtx.refreshStateCache(null, -1);
		},
		makeScreenObj: function (next, title) {
			return activeBridgeCtx ? makeScreenObj(activeBridgeCtx, next, title) : null;
		},
		clearHudOverlay: function () {
			if (activeBridgeCtx) { clearHudOverlayForCtx(activeBridgeCtx); }
		},
		resetWorldSingletons: function () {
			if (activeBridgeCtx) { resetWorldSingletons(activeBridgeCtx); }
		},
		refreshStateCache: function (passedState, frameSeq) {
			return activeBridgeCtx ? activeBridgeCtx.refreshStateCache(passedState, frameSeq) : null;
		},
		dispatchCommand: function (rawCommand) {
			return activeBridgeCtx ? activeBridgeCtx.tryExecuteClientCommand(rawCommand) : false;
		},
		isKeyDown: function (glfwCode) {
			var k = glfwCode | 0;
			return k >= 0 && k < 512 && InputState.keyDownBits[k] !== 0;
		},
		getOverlayCanvas: function () {
			return activeBridgeCtx ? activeBridgeCtx.overlayCanvas : null;
		}
	};

	root.EaglerJvmBridge = Bridge;
	root.MinecraftWebJvmBridge = Bridge;
	if (typeof module !== "undefined" && module.exports) {
		module.exports = Bridge;
	}
})(typeof globalThis !== "undefined" ? globalThis : (typeof window !== "undefined" ? window : this));
