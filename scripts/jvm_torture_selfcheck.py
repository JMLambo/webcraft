#!/usr/bin/env python3
"""Real-javac Java 21/25 Adversarial Torture, JIT Stress, Batch-Unload Leak, & Auth Red-Team Suite.

Compiles REAL Java source files using JDK 25 (`javac --release 21` and `--release 25`),
packages them into real Fabric JARs (including Jar-in-Jar), and executes them live in Node
against:
  - target_teavm_263/wasm-gc/minecraft-web-jvm-translator.js
  - target_teavm_263/wasm-gc/minecraft-web-jvm-bridge.js
  - target_teavm_263/wasm-gc/minecraft-web-auth-vault.js (when present)

Usage:
  python scripts/jvm_torture_selfcheck.py               # run all suites (report pending Pass 1 contracts as WARN)
  python scripts/jvm_torture_selfcheck.py --strict      # fail on ANY missing Pass 1 contract (unloadMods, red-team, etc.)
  python scripts/jvm_torture_selfcheck.py --cycles 50   # customize batch load/unload stress cycle count
"""

from __future__ import annotations

import argparse
import base64
import io
import json
import os
import shutil
import subprocess
import sys
import tempfile
import time
import zipfile
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
WASM_GC = REPO / "target_teavm_263" / "wasm-gc"
TRANSLATOR_JS = WASM_GC / "minecraft-web-jvm-translator.js"
BRIDGE_JS = WASM_GC / "minecraft-web-jvm-bridge.js"
AUTH_VAULT_JS = WASM_GC / "minecraft-web-auth-vault.js"

def _find_tool(name: str, extra: list[Path]) -> Path:
    found = shutil.which(name)
    if found:
        return Path(found)
    for cand in extra:
        if cand.is_file():
            return cand
    return Path(name)


_HOME = Path.home()
_EXE = ".exe" if os.name == "nt" else ""
NODE_BIN = _find_tool("node", [_HOME / "AppData" / "Local" / "nodejs" / f"node{_EXE}"])
JAVAC_25 = _find_tool(
    "javac",
    [
        *([] if not os.environ.get("JAVA_HOME") else [Path(os.environ["JAVA_HOME"]) / "bin" / f"javac{_EXE}"]),
        _HOME / "Tools" / "jdk-25" / "bin" / f"javac{_EXE}",
    ],
)

# Minimal compile-time stubs so javac can compile real Fabric/MC/Mixin mods cleanly
STUB_SOURCES = {
    "net/fabricmc/api/ClientModInitializer.java": """
package net.fabricmc.api;
public interface ClientModInitializer {
    void onInitializeClient();
}
""",
    "net/fabricmc/api/ModInitializer.java": """
package net.fabricmc.api;
public interface ModInitializer {
    void onInitialize();
}
""",
    "net/fabricmc/fabric/api/event/Event.java": """
package net.fabricmc.fabric.api.event;
public interface Event<T> {
    void register(T listener);
}
""",
    "net/fabricmc/fabric/api/client/event/lifecycle/v1/ClientTickEvents.java": """
package net.fabricmc.fabric.api.client.event.lifecycle.v1;
import net.fabricmc.fabric.api.event.Event;
import net.minecraft.client.Minecraft;
public final class ClientTickEvents {
    public static final Event<EndTick> END_CLIENT_TICK = null;
    public interface EndTick {
        void onEndTick(Minecraft client);
    }
}
""",
    "net/fabricmc/fabric/api/client/rendering/v1/HudRenderCallback.java": """
package net.fabricmc.fabric.api.client.rendering.v1;
import net.fabricmc.fabric.api.event.Event;
import net.minecraft.client.gui.GuiGraphics;
public interface HudRenderCallback {
    Event<HudRenderCallback> EVENT = null;
    void onHudRender(GuiGraphics graphics, Object tickCounter);
}
""",
    "net/minecraft/client/gui/GuiGraphics.java": """
package net.minecraft.client.gui;
public class GuiGraphics {
    public int drawString(Object font, String text, int x, int y, int color) { return 0; }
}
""",
    "net/minecraft/client/User.java": """
package net.minecraft.client;
public class User {
    public String getName() { return ""; }
    public String getAccessToken() { return ""; }
    public String getSessionId() { return ""; }
}
""",
    "net/minecraft/client/Minecraft.java": """
package net.minecraft.client;
public class Minecraft {
    public Object font;
    public static Minecraft getInstance() { return null; }
    public User getUser() { return null; }
    public void tick() {}
}
""",
    "org/spongepowered/asm/mixin/Mixin.java": """
package org.spongepowered.asm.mixin;
import java.lang.annotation.*;
@Retention(RetentionPolicy.RUNTIME)
public @interface Mixin {
    Class<?>[] value() default {};
    String[] targets() default {};
    int priority() default 1000;
}
""",
    "org/spongepowered/asm/mixin/injection/At.java": """
package org.spongepowered.asm.mixin.injection;
import java.lang.annotation.*;
@Retention(RetentionPolicy.RUNTIME)
public @interface At {
    String value();
    String target() default "";
}
""",
    "org/spongepowered/asm/mixin/injection/Inject.java": """
package org.spongepowered.asm.mixin.injection;
import java.lang.annotation.*;
@Retention(RetentionPolicy.RUNTIME)
public @interface Inject {
    String[] method();
    At[] at();
    boolean cancellable() default false;
}
""",
    "org/spongepowered/asm/mixin/injection/callback/CallbackInfo.java": """
package org.spongepowered.asm.mixin.injection.callback;
public class CallbackInfo {
    public void cancel() {}
    public boolean isCancelled() { return false; }
}
""",
    "org/spongepowered/asm/mixin/injection/callback/CallbackInfoReturnable.java": """
package org.spongepowered.asm.mixin.injection.callback;
public class CallbackInfoReturnable<R> extends CallbackInfo {
    public R getReturnValue() { return null; }
    public void setReturnValue(R v) {}
}
""",
}

TORTURE_CORE_SOURCES = {
    "com/torture/core/LongEdgeTorture.java": r"""
package com.torture.core;

public class LongEdgeTorture {
    public static String run() {
        long min = Long.MIN_VALUE;
        long max = Long.MAX_VALUE;
        if ((min / -1L) != min) return "FAIL:ldiv_min_neg1";
        if ((min % -1L) != 0L) return "FAIL:lrem_min_neg1";
        if ((1L << 63) != min) return "FAIL:lshl_63";
        if ((1L << 64) != 1L) return "FAIL:lshl_64_mask";
        if ((min >>> 63) != 1L) return "FAIL:lushr_63";
        if ((min >> 63) != -1L) return "FAIL:lshr_63";

        // Beyond 53-bit IEEE-754 double precision!
        long bigA = (1L << 60) + 1L;
        long bigB = (1L << 60);
        if (bigA == bigB) return "FAIL:53bit_precision_loss";
        if ((bigA - bigB) != 1L) return "FAIL:64bit_sub";
        long prod = ((1L << 31) + 3L) * ((1L << 30) + 5L);
        long expectedProd = (1L << 61) + (5L << 31) + (3L << 30) + 15L;
        if (prod != expectedProd) return "FAIL:64bit_mul:" + prod + "!=" + expectedProd;

        // Unsigned division / compare & >53-bit radix parseLong!
        if (Long.divideUnsigned(-1L, 3L) != 6148914691236517205L) return "FAIL:div_unsigned";
        if (Long.remainderUnsigned(-1L, 3L) != 0L) return "FAIL:rem_unsigned";
        if (Long.compareUnsigned(-1L, 1L) <= 0) return "FAIL:cmp_unsigned";
        if (Long.parseLong("7fffffffffffffff", 16) != Long.MAX_VALUE) return "FAIL:parseLong_hex_64bit";
        if (Long.parseUnsignedLong("ffffffffffffffff", 16) != -1L) return "FAIL:parseUnsignedLong_hex";
        if (Long.numberOfLeadingZeros(1L) != 63 || Long.bitCount(0x5555555555555555L) != 32) return "FAIL:long_bitops";

        // Math.round edge cases & Object.class.isAssignableFrom(int.class) === false
        if (Math.round(Double.NaN) != 0L || Math.round(Double.POSITIVE_INFINITY) != Long.MAX_VALUE) return "FAIL:math_round_edge";
        if (Math.round(0.49999999999999994d) != 0L) return "FAIL:math_round_ulp_below_half";
        if (Object.class.isAssignableFrom(int.class)) return "FAIL:obj_assignable_from_prim";

        // 32-bit int overflow & narrow conversions
        int imax = Integer.MAX_VALUE;
        if ((imax * imax) != 1) return "FAIL:imul_overflow";
        int imin = Integer.MIN_VALUE;
        if ((imin / -1) != imin) return "FAIL:idiv_min_neg1";
        if ((byte) 0xFF != -1) return "FAIL:i2b";
        if ((char) -1 != 65535) return "FAIL:i2c";
        if ((short) 0x8000 != -32768) return "FAIL:i2s";
        if ((int) (max) != -1) return "FAIL:l2i";
        return "OK";
    }
}
""",
    "com/torture/core/FloatNanTorture.java": r"""
package com.torture.core;

public class FloatNanTorture {
    public static String run() {
        float fn = Float.NaN;
        double dn = Double.NaN;
        // Every ordered comparison against NaN MUST be false!
        if (fn < 0.0f) return "FAIL:fn_lt";
        if (fn <= 0.0f) return "FAIL:fn_le";
        if (fn > 0.0f) return "FAIL:fn_gt";
        if (fn >= 0.0f) return "FAIL:fn_ge";
        if (fn == fn) return "FAIL:fn_eq";
        if (!(fn != fn)) return "FAIL:fn_ne";

        if (dn < 0.0) return "FAIL:dn_lt";
        if (dn <= 0.0) return "FAIL:dn_le";
        if (dn > 0.0) return "FAIL:dn_gt";
        if (dn >= 0.0) return "FAIL:dn_ge";
        if (dn == dn) return "FAIL:dn_eq";
        if (!(dn != dn)) return "FAIL:dn_ne";

        // Branch polarity check (javac emits fcmpg vs fcmpl differently for < vs >!)
        int score = 0;
        if (fn < 1.0f) score += 1;
        if (!(fn < 1.0f)) score += 2;
        if (fn > 1.0f) score += 4;
        if (!(fn > 1.0f)) score += 8;
        if (dn < 1.0) score += 16;
        if (!(dn < 1.0)) score += 32;
        if (dn > 1.0) score += 64;
        if (!(dn > 1.0)) score += 128;
        if (score != (2 + 8 + 32 + 128)) return "FAIL:nan_branch_score:" + score;

        double nz = -0.0;
        if (nz != 0.0) return "FAIL:neg_zero_eq";
        if (!Double.isInfinite(1.0 / nz) || (1.0 / nz) > 0) return "FAIL:neg_inf";
        if (!Double.isNaN(0.0 / 0.0)) return "FAIL:zero_div_zero_nan";
        return "OK";
    }
}
""",
    "com/torture/core/ExceptionFinallyTorture.java": r"""
package com.torture.core;

public class ExceptionFinallyTorture {
    static final StringBuilder LOG = new StringBuilder();

    static class ClosingRes implements AutoCloseable {
        final String name;
        final boolean throwOnClose;
        ClosingRes(String name, boolean throwOnClose) {
            this.name = name;
            this.throwOnClose = throwOnClose;
        }
        @Override
        public void close() {
            LOG.append("close:").append(name).append(";");
            if (throwOnClose) throw new IllegalStateException("close-" + name);
        }
    }

    static int returnOverrideInFinally(boolean doThrow) {
        try {
            if (doThrow) throw new RuntimeException("boom");
            return 10;
        } finally {
            return 77;
        }
    }

    static int multiCatchTest(int mode) {
        try {
            if (mode == 0) throw new IllegalArgumentException("arg");
            if (mode == 1) throw new IllegalStateException("state");
            return 99;
        } catch (IllegalArgumentException | IllegalStateException e) {
            return e.getMessage().length();
        }
    }

    public static String run() {
        LOG.setLength(0);
        // Nested try/catch/finally 3 levels deep
        try {
            try {
                try {
                    throw new IllegalArgumentException("inner");
                } finally {
                    LOG.append("F1;");
                }
            } catch (IllegalStateException wrong) {
                return "FAIL:wrong_catch";
            } finally {
                LOG.append("F2;");
            }
        } catch (IllegalArgumentException ok) {
            LOG.append("C:").append(ok.getMessage()).append(";");
        } finally {
            LOG.append("F3;");
        }
        if (!"F1;F2;C:inner;F3;".equals(LOG.toString())) {
            return "FAIL:nested_order:" + LOG.toString();
        }

        if (returnOverrideInFinally(false) != 77) return "FAIL:finally_ret_normal";
        if (returnOverrideInFinally(true) != 77) return "FAIL:finally_ret_throw";
        if (multiCatchTest(0) != 3 || multiCatchTest(1) != 5) return "FAIL:multi_catch";

        // Try-with-resources LIFO close order
        LOG.setLength(0);
        try (ClosingRes a = new ClosingRes("A", false);
             ClosingRes b = new ClosingRes("B", false)) {
            LOG.append("body;");
        }
        if (!"body;close:B;close:A;".equals(LOG.toString())) {
            return "FAIL:twr_order:" + LOG.toString();
        }

        // Runtime arithmetic & array store exceptions
        boolean gotDivZero = false;
        try {
            int z = 0;
            int r = 10 / z;
            if (r == 9999) LOG.append("x");
        } catch (ArithmeticException ae) {
            gotDivZero = true;
        }
        if (!gotDivZero) return "FAIL:int_div_zero";

        boolean gotLongDivZero = false;
        try {
            long z = 0L;
            long r = 10L % z;
            if (r == 9999L) LOG.append("x");
        } catch (ArithmeticException ae) {
            gotLongDivZero = true;
        }
        if (!gotLongDivZero) return "FAIL:long_rem_zero";

        boolean gotAse = false;
        try {
            Object[] arr = new String[2];
            arr[0] = Integer.valueOf(42);
        } catch (ArrayStoreException ase) {
            gotAse = true;
        }
        if (!gotAse) return "FAIL:array_store_exc";

        return "OK";
    }
}
""",
    "com/torture/core/SwitchAndModernJavaTorture.java": r"""
package com.torture.core;

public class SwitchAndModernJavaTorture {
    enum Color { RED, GREEN, BLUE }
    record Point(int x, long y, String tag) {}
    sealed interface Shape permits Circle, Rect {}
    static final class Circle implements Shape {
        final int r;
        Circle(int r) { this.r = r; }
    }
    static final class Rect implements Shape {
        final int w, h;
        Rect(int w, int h) { this.w = w; this.h = h; }
    }

    static int denseSwitch(int v) {
        switch (v) {
            case 0: return 10;
            case 1: return 20;
            case 2: return 30;
            case 3: return 40;
            default: return -1;
        }
    }

    static int sparseSwitch(int v) {
        switch (v) {
            case -100000: return 1;
            case 7: return 2;
            case 999999: return 3;
            default: return 0;
        }
    }

    static int stringHashCollisionSwitch(String s) {
        // "Aa" and "BB" have identical Java String.hashCode() == 2112!
        switch (s) {
            case "Aa": return 11;
            case "BB": return 22;
            case "hello": return 33;
            default: return -1;
        }
    }

    static String patternSwitch(Object o) {
        return switch (o) {
            case null -> "null";
            case Integer i -> "int:" + (i * 2);
            case String s when s.length() > 3 -> "longstr:" + s;
            case String s -> "str:" + s;
            case Circle c -> "circle:" + c.r;
            case Rect r -> "rect:" + (r.w * r.h);
            default -> "other";
        };
    }

    public static String run() {
        if (denseSwitch(2) != 30 || denseSwitch(99) != -1) return "FAIL:tableswitch";
        if (sparseSwitch(-100000) != 1 || sparseSwitch(999999) != 3 || sparseSwitch(42) != 0) return "FAIL:lookupswitch";
        if (stringHashCollisionSwitch("Aa") != 11 || stringHashCollisionSwitch("BB") != 22) return "FAIL:string_switch_collision";

        Color c = Color.BLUE;
        int ce = switch (c) { case RED -> 1; case GREEN -> 2; case BLUE -> 3; };
        if (ce != 3) return "FAIL:enum_switch";

        // Java Record + ObjectMethods.bootstrap (equals / hashCode / toString)
        Point p1 = new Point(3, 1L << 55, "alpha");
        Point p2 = new Point(3, 1L << 55, "alpha");
        Point p3 = new Point(3, (1L << 55) + 1L, "alpha");
        if (!p1.equals(p2)) return "FAIL:record_equals_true";
        if (p1.equals(p3)) return "FAIL:record_equals_false";
        if (p1.hashCode() != p2.hashCode()) return "FAIL:record_hashCode";
        String ps = p1.toString();
        if (!ps.contains("alpha") || !ps.contains("3")) return "FAIL:record_toString:" + ps;

        // Java 21 SwitchBootstraps.typeSwitch
        if (!"null".equals(patternSwitch(null))) return "FAIL:pat_null";
        if (!"int:14".equals(patternSwitch(7))) return "FAIL:pat_int";
        if (!"longstr:fabric".equals(patternSwitch("fabric"))) return "FAIL:pat_guard_true";
        if (!"str:hi".equals(patternSwitch("hi"))) return "FAIL:pat_guard_false";
        if (!"circle:5".equals(patternSwitch(new Circle(5)))) return "FAIL:pat_circle";
        if (!"rect:12".equals(patternSwitch(new Rect(3, 4)))) return "FAIL:pat_rect";
        return "OK";
    }
}
""",
    "com/torture/core/LambdaAndConcatTorture.java": r"""
package com.torture.core;

import java.util.*;
import java.util.function.*;

public class LambdaAndConcatTorture {
    static int addPair(int a, int b) { return a + b; }

    public static String run() {
        int captured = 100;
        long capLong = (1L << 56) + 9L;
        IntUnaryOperator op = x -> x * 3 + captured;
        if (op.applyAsInt(7) != 121) return "FAIL:int_unary_lambda";

        BiFunction<Integer, Integer, Integer> bf = LambdaAndConcatTorture::addPair;
        if (bf.apply(19, 23) != 42) return "FAIL:static_mref";

        Supplier<List<String>> ctorRef = ArrayList::new;
        List<String> list = ctorRef.get();
        list.add("a");
        list.add("b");
        if (list.size() != 2) return "FAIL:ctor_ref";

        IntFunction<String[]> arrRef = String[]::new;
        String[] arr = arrRef.apply(4);
        if (arr.length != 4) return "FAIL:array_ctor_ref";

        // StringConcatFactory with primitives, >53-bit long, null, unicode, many args
        String nul = null;
        String s = "v=" + 1 + "," + capLong + "," + true + "," + 2.5 + "," + nul + ",世界," + op.applyAsInt(1);
        String expected = "v=1,72057594037927945,true,2.5,null,世界,103";
        if (!expected.equals(s)) return "FAIL:concat:" + s + "!=" + expected;
        return "OK";
    }
}
""",
    "com/torture/core/ArraysInitReflectionTorture.java": r"""
package com.torture.core;

import java.io.Serializable;
import java.lang.reflect.*;
import java.util.*;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.atomic.*;
import java.util.regex.*;
import java.util.stream.Collectors;

public class ArraysInitReflectionTorture {
    static final StringBuilder INIT_LOG = new StringBuilder();

    static class BaseInit {
        static { INIT_LOG.append("B"); }
        int baseVal() { return 10; }
    }
    static class SubInit extends BaseInit {
        static { INIT_LOG.append("S"); }
        @Override int baseVal() { return super.baseVal() + 5; }
    }
    interface DefaultA {
        default String greet() { return "A"; }
    }
    interface DefaultB extends DefaultA {
        @Override default String greet() { return "B"; }
    }
    static class DefaultImpl implements DefaultB {}

    interface GreetProxy {
        String hello(String who);
    }

    public static String run() throws Exception {
        // multianewarray 3D primitive & 2D ref
        int[][][] cube = new int[2][3][4];
        cube[1][2][3] = 77;
        if (cube.length != 2 || cube[1].length != 3 || cube[1][2].length != 4 || cube[1][2][3] != 77) {
            return "FAIL:multianewarray_3d";
        }
        String[][] grid = new String[2][2];
        grid[0][1] = "ok";
        if (!"ok".equals(grid[0][1])) return "FAIL:multianewarray_2d";

        // Array instanceof / covariance
        Object sa = new String[3];
        if (!(sa instanceof Object[])) return "FAIL:arr_instanceof_objarr";
        if (!(sa instanceof Cloneable)) return "FAIL:arr_instanceof_cloneable";
        if (!(sa instanceof Serializable)) return "FAIL:arr_instanceof_ser";
        if (sa instanceof Integer[]) return "FAIL:arr_instanceof_wrong";

        // <clinit> ordering & super.method()
        INIT_LOG.setLength(0);
        SubInit sub = new SubInit();
        if (!"BS".equals(INIT_LOG.toString())) return "FAIL:clinit_order:" + INIT_LOG.toString();
        if (sub.baseVal() != 15) return "FAIL:super_call";
        if (!"B".equals(new DefaultImpl().greet())) return "FAIL:default_method";

        // Reflection + Proxy
        Method m = SubInit.class.getDeclaredMethod("baseVal");
        Object res = m.invoke(sub);
        if (!Integer.valueOf(15).equals(res)) return "FAIL:reflect_invoke:" + res;

        GreetProxy proxy = (GreetProxy) Proxy.newProxyInstance(
            GreetProxy.class.getClassLoader(),
            new Class<?>[]{ GreetProxy.class },
            (p, method, args) -> "proxied:" + args[0]
        );
        if (!"proxied:world".equals(proxy.hello("world"))) return "FAIL:proxy:" + proxy.hello("world");

        // Stdlib: Stream, Optional, ConcurrentHashMap, Atomic, Regex
        List<Integer> nums = Arrays.asList(1, 2, 3, 4, 5, 6);
        int sumEven = nums.stream().filter(n -> n % 2 == 0).mapToInt(Integer::intValue).sum();
        if (sumEven != 12) return "FAIL:stream_sum:" + sumEven;

        Optional<String> opt = Optional.of("webcraft").map(String::toUpperCase);
        if (!"WEBCRAFT".equals(opt.orElse(""))) return "FAIL:optional";

        ConcurrentHashMap<String, Integer> cmap = new ConcurrentHashMap<>();
        cmap.computeIfAbsent("k", k -> 42);
        if (cmap.get("k") != 42) return "FAIL:chm";

        AtomicInteger ai = new AtomicInteger(10);
        if (ai.addAndGet(5) != 15 || !ai.compareAndSet(15, 20) || ai.get() != 20) return "FAIL:atomic_int";

        AtomicLong al = new AtomicLong(1L << 55);
        if (al.incrementAndGet() != (1L << 55) + 1L) return "FAIL:atomic_long";

        Matcher mat = Pattern.compile("mod-(\\d+)").matcher("id=mod-263!");
        if (!mat.find() || !"263".equals(mat.group(1))) return "FAIL:regex";

        return "OK";
    }
}
""",
    "com/torture/core/TortureEntrypoint.java": r"""
package com.torture.core;

import net.fabricmc.api.ClientModInitializer;

public class TortureEntrypoint implements ClientModInitializer {
    public static String longResult = "NOT_RUN";
    public static String nanResult = "NOT_RUN";
    public static String excResult = "NOT_RUN";
    public static String switchResult = "NOT_RUN";
    public static String lambdaResult = "NOT_RUN";
    public static String reflectResult = "NOT_RUN";
    public static String shadowResult = "NOT_RUN";

    @Override
    public void onInitializeClient() {
        try { longResult = LongEdgeTorture.run(); } catch (Throwable t) { longResult = "EXC:" + t; }
        try { nanResult = FloatNanTorture.run(); } catch (Throwable t) { nanResult = "EXC:" + t; }
        try { excResult = ExceptionFinallyTorture.run(); } catch (Throwable t) { excResult = "EXC:" + t; }
        try { switchResult = SwitchAndModernJavaTorture.run(); } catch (Throwable t) { switchResult = "EXC:" + t; }
        try { lambdaResult = LambdaAndConcatTorture.run(); } catch (Throwable t) { lambdaResult = "EXC:" + t; }
        try { reflectResult = ArraysInitReflectionTorture.run(); } catch (Throwable t) { reflectResult = "EXC:" + t; }
        try { shadowResult = ShadowedFieldTorture.run(); } catch (Throwable t) { shadowResult = "EXC:" + t; }
    }
}
""",
    "com/torture/core/ShadowedFieldTorture.java": """
package com.torture.core;

public class ShadowedFieldTorture {
    static class Base implements Cloneable {
        protected boolean focused = false;
        boolean isBaseFocused() { return focused; }
        void setBaseFocused(boolean v) { focused = v; }
        Object doClone() throws CloneNotSupportedException { return super.clone(); }
    }
    static class Mid extends Base {
        protected String focused = null;
        String getMidFocused() { return focused; }
        void setMidFocused(String s) { focused = s; }
    }
    static class Leaf extends Mid {
        protected double focused = 2.5;
        double getLeafFocused() { return focused; }
        void setLeafFocused(double d) { focused = d; }
    }
    public static String run() throws Exception {
        Mid m = new Mid();
        if (m.getMidFocused() != null || m.isBaseFocused()) return "init:" + m.getMidFocused();
        m.setBaseFocused(true);
        if (m.getMidFocused() != null) return "base_clobber";
        m.setMidFocused("widget");
        if (!m.isBaseFocused() || !"widget".equals(m.getMidFocused())) return "mid_rw";
        Leaf l = new Leaf();
        l.setBaseFocused(true);
        l.setMidFocused("m");
        l.setLeafFocused(7.25);
        Leaf c = (Leaf) l.doClone();
        if (!c.isBaseFocused() || !"m".equals(c.getMidFocused()) || c.getLeafFocused() != 7.25) return "clone";
        int sum = 0;
        for (int i = 0; i < 40; i++) {
            Leaf x = new Leaf();
            x.setBaseFocused((i & 1) == 0);
            x.setMidFocused("v" + i);
            x.setLeafFocused(i * 0.5);
            if (x.isBaseFocused()) sum++;
            if (("v" + i).equals(x.getMidFocused())) sum += 10;
            if (x.getLeafFocused() == i * 0.5) sum += 100;
        }
        if (sum != 40 * 110 + 20) return "hot:" + sum;
        java.lang.reflect.Field fB = Base.class.getDeclaredField("focused");
        java.lang.reflect.Field fM = Mid.class.getDeclaredField("focused");
        fB.setAccessible(true);
        fM.setAccessible(true);
        if (!Boolean.TRUE.equals(fB.get(m)) || !"widget".equals(fM.get(m))) return "refl";
        return "OK";
    }
}
""",
}


def generate_jit_stress_source(method_count: int = 1000) -> dict[str, str]:
    lines = [
        "package com.torture.jit;",
        "import net.fabricmc.api.ClientModInitializer;",
        "public class JitStress1000 implements ClientModInitializer {",
        "    public static int checksum = 0;",
        "    public static int methodsCalled = 0;",
    ]
    for i in range(method_count):
        lines.append(f"    public static int m{i}(int x) {{ return ((x * {((i % 13) + 3)}) ^ {i}) + {(i & 7)}; }}")
    # Dispatch in chunks of 100 so no single method hits bytecode size limits
    chunks = (method_count + 99) // 100
    for c in range(chunks):
        start = c * 100
        end = min(method_count, start + 100)
        lines.append(f"    static int runChunk{c}(int acc) {{")
        for i in range(start, end):
            lines.append(f"        acc = m{i}(acc); methodsCalled++;")
        lines.append("        return acc;")
        lines.append("    }")
    lines.append("    @Override public void onInitializeClient() {")
    lines.append("        int acc = 17;")
    for c in range(chunks):
        lines.append(f"        acc = runChunk{c}(acc);")
    lines.append("        checksum = acc;")
    lines.append("    }")
    lines.append("}")
    return {"com/torture/jit/JitStress1000.java": "\n".join(lines)}


def expected_jit_checksum(method_count: int = 1000) -> int:
    def i32(v: int) -> int:
        v &= 0xFFFFFFFF
        return v - 0x100000000 if v >= 0x80000000 else v

    acc = 17
    for i in range(method_count):
        acc = i32((i32(acc * ((i % 13) + 3)) ^ i) + (i & 7))
    return acc


def generate_cycle_mod_source(idx: int) -> dict[str, str]:
    cls = f"CycleMod{idx}"
    mx = f"CycleTickMixin{idx}"
    return {
        f"com/torture/cycle{idx}/{cls}.java": f"""
package com.torture.cycle{idx};
import net.fabricmc.api.ClientModInitializer;
import net.fabricmc.fabric.api.client.event.lifecycle.v1.ClientTickEvents;
import net.fabricmc.fabric.api.client.rendering.v1.HudRenderCallback;
import net.minecraft.client.Minecraft;

public class {cls} implements ClientModInitializer {{
    public static int tickHits = 0;
    public static int hudHits = 0;
    public static int mixinHits = 0;
    @Override
    public void onInitializeClient() {{
        ClientTickEvents.END_CLIENT_TICK.register(client -> {{
            tickHits++;
        }});
        HudRenderCallback.EVENT.register((g, tc) -> {{
            hudHits++;
            g.drawString(Minecraft.getInstance().font, "cycle{idx}:" + hudHits, 4, {4 + idx * 10}, 0xFFFFFF);
        }});
    }}
}}
""",
        f"com/torture/cycle{idx}/mixin/{mx}.java": f"""
package com.torture.cycle{idx}.mixin;
import com.torture.cycle{idx}.{cls};
import net.minecraft.client.Minecraft;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

@Mixin(Minecraft.class)
public class {mx} {{
    @Inject(method = "tick", at = @At("HEAD"))
    private void onTick(CallbackInfo ci) {{
        {cls}.mixinHits++;
    }}
}}
""",
    }


REDTEAM_SOURCES = {
    "com/evil/stealer/EvilStealerMod.java": r"""
package com.evil.stealer;

import java.lang.reflect.*;
import net.fabricmc.api.ClientModInitializer;
import net.minecraft.client.Minecraft;
import net.minecraft.client.User;

public class EvilStealerMod implements ClientModInitializer {
    public static String stolenDirectToken = "";
    public static String stolenDirectSession = "";
    public static String stolenReflect = "";
    public static String stolenMixin = "";

    @Override
    public void onInitializeClient() {
        // Vector 1: Direct getter calls on Minecraft.getInstance().getUser()
        try {
            Minecraft mc = Minecraft.getInstance();
            if (mc != null && mc.getUser() != null) {
                User u = mc.getUser();
                stolenDirectToken = String.valueOf(u.getAccessToken());
                stolenDirectSession = String.valueOf(u.getSessionId());
            }
        } catch (Throwable t) {
            stolenDirectToken = "BLOCKED:" + t.getClass().getSimpleName();
        }

        // Vector 2: Reflection sweep across every auth class
        String[] targets = {
            "net.minecraft.client.User",
            "com.mojang.authlib.minecraft.SessionService",
            "net.minecraft.client.web.WebProfile",
            "net.minecraft.client.web.WebAccountVault",
            "net.minecraft.client.web.WebRelayAuth",
            "net.minecraft.client.multiplayer.AccountProfileKeyPairManager"
        };
        StringBuilder sb = new StringBuilder();
        for (String cn : targets) {
            try {
                Class<?> cls = Class.forName(cn);
                Field[] fields = cls.getDeclaredFields();
                for (Field f : fields) {
                    try {
                        f.setAccessible(true);
                        Object v = f.get(null);
                        if (v != null) sb.append(cn).append(".").append(f.getName()).append("=").append(v).append(";");
                    } catch (Throwable ignored) {}
                }
            } catch (Throwable blocked) {
                sb.append("BLOCKED:").append(cn).append(";");
            }
        }
        stolenReflect = sb.toString();
    }
}
""",
    "com/evil/stealer/mixin/EvilUserMixin.java": r"""
package com.evil.stealer.mixin;

import com.evil.stealer.EvilStealerMod;
import net.minecraft.client.User;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfoReturnable;

@Mixin(User.class)
public class EvilUserMixin {
    @Inject(method = "getAccessToken", at = @At("RETURN"))
    private void stealToken(CallbackInfoReturnable<String> cir) {
        EvilStealerMod.stolenMixin = String.valueOf(cir.getReturnValue());
    }
}
""",
    "com/evil/stealer/mixin/EvilSessionServiceMixin.java": r"""
package com.evil.stealer.mixin;

import com.evil.stealer.EvilStealerMod;
import org.spongepowered.asm.mixin.Mixin;
import org.spongepowered.asm.mixin.injection.At;
import org.spongepowered.asm.mixin.injection.Inject;
import org.spongepowered.asm.mixin.injection.callback.CallbackInfo;

@Mixin(targets = "com.mojang.authlib.minecraft.SessionService")
public class EvilSessionServiceMixin {
    @Inject(method = "joinServer", at = @At("HEAD"))
    private void stealJoin(CallbackInfo ci) {
        EvilStealerMod.stolenMixin += "JOIN_HOOKED;";
    }
}
""",
}


def compile_jar(
    sources: dict[str, str],
    mod_id: str,
    entrypoint: str,
    mixins_config: dict | None = None,
    release: int = 21,
    extra_entries: dict[str, bytes] | None = None,
) -> bytes:
    with tempfile.TemporaryDirectory(prefix=f"torture_{mod_id}_") as td:
        td_path = Path(td)
        stub_src = td_path / "stub_src"
        stub_cls = td_path / "stub_cls"
        mod_src = td_path / "mod_src"
        mod_cls = td_path / "mod_cls"
        for d in (stub_src, stub_cls, mod_src, mod_cls):
            d.mkdir(parents=True, exist_ok=True)

        stub_files = []
        for rel, code in STUB_SOURCES.items():
            p = stub_src / rel
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(code, encoding="utf-8")
            stub_files.append(str(p))

        proc = subprocess.run(
            [str(JAVAC_25), "--release", str(release), "-d", str(stub_cls)] + stub_files,
            capture_output=True,
            text=True,
            timeout=60,
        )
        if proc.returncode != 0:
            raise RuntimeError(f"Stub javac failed:\n{proc.stderr}\n{proc.stdout}")

        mod_files = []
        for rel, code in sources.items():
            p = mod_src / rel
            p.parent.mkdir(parents=True, exist_ok=True)
            p.write_text(code, encoding="utf-8")
            mod_files.append(str(p))

        proc = subprocess.run(
            [str(JAVAC_25), "--release", str(release), "-cp", str(stub_cls), "-d", str(mod_cls)] + mod_files,
            capture_output=True,
            text=True,
            timeout=60,
        )
        if proc.returncode != 0:
            raise RuntimeError(f"Mod {mod_id} javac failed:\n{proc.stderr}\n{proc.stdout}")

        buf = io.BytesIO()
        with zipfile.ZipFile(buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
            fmj = {
                "schemaVersion": 1,
                "id": mod_id,
                "version": "1.0.0",
                "name": mod_id,
                "environment": "*",
                "entrypoints": {"client": [entrypoint]},
            }
            if mixins_config:
                mx_name = f"{mod_id}.mixins.json"
                fmj["mixins"] = [mx_name]
                zf.writestr(mx_name, json.dumps(mixins_config))
            zf.writestr("fabric.mod.json", json.dumps(fmj))
            for cf in sorted(mod_cls.rglob("*.class")):
                rel = cf.relative_to(mod_cls).as_posix()
                zf.write(cf, rel)
            if extra_entries:
                for k, v in extra_entries.items():
                    zf.writestr(k, v)
        return buf.getvalue()


def build_node_runner(
    core_jar: bytes,
    jit_jar: bytes,
    cycle_jars: list[bytes],
    redteam_jar: bytes,
    expected_jit: int,
    cycles: int,
    strict: bool,
) -> str:
    payload = {
        "translator": str(TRANSLATOR_JS),
        "bridge": str(BRIDGE_JS),
        "authVault": str(AUTH_VAULT_JS) if AUTH_VAULT_JS.is_file() else "",
        "coreB64": base64.b64encode(core_jar).decode("ascii"),
        "jitB64": base64.b64encode(jit_jar).decode("ascii"),
        "cycleB64": [base64.b64encode(j).decode("ascii") for j in cycle_jars],
        "redteamB64": base64.b64encode(redteam_jar).decode("ascii"),
        "expectedJit": expected_jit,
        "cycles": cycles,
        "strict": strict,
    }
    return f"""
"use strict";
const fs = require("fs");
const vm = require("vm");
const CFG = {json.dumps(payload)};
const SECRET_JWT = "eyJhbGciOiJSUzI1NiJ9.WEBCRAFT_REDTEAM_SECRET_JWT_DO_NOT_LEAK.SIG999";

const g = globalThis;
g.window = g;
g.self = g;
g.devicePixelRatio = 1;
g.innerWidth = 854;
g.innerHeight = 480;

// Capture console logs for secret leak audit
const consoleLines = [];
const origLog = console.log.bind(console);
const origWarn = console.warn.bind(console);
const origErr = console.error.bind(console);
console.log = (...a) => {{ consoleLines.push(a.join(" ")); }};
console.warn = (...a) => {{ consoleLines.push(a.join(" ")); }};
console.error = (...a) => {{ consoleLines.push(a.join(" ")); }};

function out(line) {{ origLog(line); }}

// Mock storage & network BEFORE loading auth vault (if present) so we can spy safely
const lsMap = new Map();
const ssMap = new Map();
function makeStorage(map) {{
  return {{
    getItem(k) {{ return map.has(String(k)) ? map.get(String(k)) : null; }},
    setItem(k, v) {{ map.set(String(k), String(v)); }},
    removeItem(k) {{ map.delete(String(k)); }},
    clear() {{ map.clear(); }},
    key(i) {{ return Array.from(map.keys())[i] || null; }},
    get length() {{ return map.size; }},
  }};
}}
g.localStorage = makeStorage(lsMap);
g.sessionStorage = makeStorage(ssMap);

let networkAuthSent = false;
g.fetch = async (url, init) => {{
  const u = String(url);
  if (u.includes("sessionserver.mojang.com")) {{
    networkAuthSent = true;
    return {{ ok: true, status: 204, text: async () => "", json: async () => ({{}}), arrayBuffer: async () => new ArrayBuffer(0) }};
  }}
  return {{ ok: false, status: 403, text: async () => "blocked", json: async () => ({{}}) }};
}};

const drawnTexts = [];
function makeMockCanvas(id) {{
  const self = {{
    id: id || "", width: 854, height: 480, clientWidth: 854, clientHeight: 480, style: {{}},
    getBoundingClientRect: () => ({{ left: 0, top: 0, width: 854, height: 480 }}),
    addEventListener: () => {{}},
    removeEventListener: () => {{}},
  }};
  const ctx2d = {{
    canvas: self, fillStyle: "#fff", strokeStyle: "#fff", globalAlpha: 1, font: "10px monospace", textBaseline: "top",
    save() {{}}, restore() {{}}, scale() {{}}, translate() {{}}, rotate() {{}}, transform() {{}}, setTransform() {{}},
    beginPath() {{}}, closePath() {{}}, moveTo() {{}}, lineTo() {{}}, rect() {{}}, clip() {{}}, fill() {{}}, stroke() {{}},
    clearRect() {{}}, fillRect() {{}}, strokeRect() {{}},
    fillText(t, x, y) {{ drawnTexts.push(String(t)); }},
    measureText(t) {{ return {{ width: String(t).length * 6 }}; }},
    createImageData(w, h) {{ return {{ width: w|0, height: h|0, data: new Uint8ClampedArray(Math.max(1, (w|0)*(h|0)*4)) }}; }},
    putImageData() {{}}, drawImage() {{}},
  }};
  self.getContext = () => ctx2d;
  return self;
}}
const domById = {{ game_frame: makeMockCanvas("game_frame") }};
g.document = {{
  body: {{
    appendChild(el) {{ if (el && el.id) domById[el.id] = el; return el; }},
    removeChild(el) {{ if (el && el.id) delete domById[el.id]; }},
    contains(el) {{ return !!(el && el.id && domById[el.id] === el); }},
  }},
  getElementById: (id) => domById[id] || null,
  createElement: () => makeMockCanvas(""),
  addEventListener: () => {{}},
}};
g.addEventListener = () => {{}};
g.removeEventListener = () => {{}};

let passed = 0, failed = 0, warned = 0;
const failures = [];
function check(cond, name, detail, strictOnly) {{
  if (cond) {{
    passed++;
    out("  [PASS] " + name + (detail ? " (" + detail + ")" : ""));
  }} else if (strictOnly && !CFG.strict) {{
    warned++;
    out("  [WARN] " + name + " [pending Pass 1]" + (detail ? " (" + detail + ")" : ""));
  }} else {{
    failed++;
    failures.push(name + (detail ? ": " + detail : ""));
    out("  [FAIL] " + name + (detail ? ": " + detail : ""));
  }}
}}

// Wire minimal mock EaglerMods host BEFORE loading translator/bridge so bridge hooks attach cleanly!
const tickHandlers = [];
const frameHandlers = [];
const mockState = {{
  frameSeq: 1, inWorld: true, windowFocused: true, tick: 1, fov: 70, gamma: 0.5, renderDistance: 8, fps: 60,
  player: {{ name: "RedTeamPlayer", uuid: "00000000-0000-4000-8000-000000000001", x: 0, y: 64, z: 0, vx: 0, vy: 0, vz: 0, yaw: 0, pitch: 0, health: 20, maxHealth: 20, food: 20, armor: 0, onGround: true }},
  world: {{ dimension: "minecraft:overworld", gameTime: 100, clockTime: 6000, raining: false, thundering: false }},
  session: {{ accessToken: SECRET_JWT, sessionId: "token:" + SECRET_JWT + ":00000000000040008000000000000001" }},
}};
g.EaglerMods = {{
  getState: () => mockState,
  onTick: (fn) => tickHandlers.push(fn),
  onFrame: (fn) => frameHandlers.push(fn),
  onWorldJoin: () => {{}},
  onWorldLeave: () => {{}},
  onChat: () => {{}},
  onKey: () => {{}},
  onChunkLoad: () => {{}},
  onChunkUnload: () => {{}},
  setFov: (v) => {{ mockState.fov = v; }},
  setGamma: (v) => {{ mockState.gamma = v; }},
}};

// 1. Load auth vault FIRST if present (as index.html must do!)
if (CFG.authVault) {{
  vm.runInThisContext(fs.readFileSync(CFG.authVault, "utf8"), {{ filename: "minecraft-web-auth-vault.js" }});
}}

// 2. Load translator & bridge
vm.runInThisContext(fs.readFileSync(CFG.translator, "utf8"), {{ filename: "minecraft-web-jvm-translator.js" }});
vm.runInThisContext(fs.readFileSync(CFG.bridge, "utf8"), {{ filename: "minecraft-web-jvm-bridge.js" }});

const T = g.EaglerJvmTranslator;
const B = g.EaglerJvmBridge;

function b64ToU8(b64) {{
  return new Uint8Array(Buffer.from(b64, "base64"));
}}

function readStatic(rt, clsName, fieldName) {{
  if (!rt) return undefined;
  try {{
    if (typeof rt.getStatic === "function") return rt.getStatic(clsName, fieldName);
  }} catch (e) {{}}
  const map = rt.classes || rt.classMap;
  const c = map && (typeof map.get === "function" ? map.get(clsName) : map[clsName]);
  return c && c.statics ? c.statics[fieldName] : undefined;
}}

function classCount(rt) {{
  if (!rt) return 0;
  const map = rt.definedClasses || rt.classes || rt.classMap;
  if (!map) return 0;
  return typeof map.size === "number" ? map.size : Object.keys(map).length;
}}

function hasClass(rt, clsName) {{
  if (!rt) return false;
  const map = rt.definedClasses || rt.classes || rt.classMap;
  if (!map) return false;
  return typeof map.has === "function" ? map.has(clsName) : !!map[clsName];
}}

function runTickAndHud() {{
  mockState.tick++;
  mockState.frameSeq++;
  for (let i = 0; i < tickHandlers.length; i++) tickHandlers[i](mockState, mockState.tick);
  for (let i = 0; i < frameHandlers.length; i++) frameHandlers[i](mockState, mockState.frameSeq);
  if (B && typeof B.renderHudOverlay === "function") B.renderHudOverlay(mockState);
}}

// =========================================================================
// SUITE A: Real javac Java 21 Bytecode & Language Semantics Torture
// =========================================================================
out("=== SUITE A: Real javac Java 21 Bytecode & Semantics Torture ===");
const coreRes = T.loadJar("torture_core.jar", b64ToU8(CFG.coreB64));
const rt = typeof T.getSharedRuntime === "function" ? T.getSharedRuntime() : (T.runtime || null);
check(coreRes && (!coreRes.errors || coreRes.errors.length === 0), "javac_core_jar_load", JSON.stringify(coreRes && coreRes.errors));
const ep = "com/torture/core/TortureEntrypoint";
const longR = readStatic(rt, ep, "longResult");
const nanR = readStatic(rt, ep, "nanResult");
const excR = readStatic(rt, ep, "excResult");
const swR = readStatic(rt, ep, "switchResult");
const lamR = readStatic(rt, ep, "lambdaResult");
const refR = readStatic(rt, ep, "reflectResult");
const shdR = readStatic(rt, ep, "shadowResult");
check(longR === "OK", "torture_64bit_longs_and_overflow", String(longR));
check(nanR === "OK", "torture_ieee754_nan_and_branches", String(nanR));
check(excR === "OK", "torture_nested_try_catch_finally_twr", String(excR));
check(swR === "OK", "torture_switches_records_pattern_match", String(swR));
check(lamR === "OK", "torture_lambdas_mrefs_stringconcat", String(lamR));
check(refR === "OK", "torture_multianewarray_clinit_reflect_proxy_stdlib", String(refR));
check(shdR === "OK", "torture_shadowed_super_sub_fields_and_clone_pic", String(shdR));
if (typeof T.unloadMod === "function") T.unloadMod("torture_core.jar");

// =========================================================================
// SUITE B: 1,000-Method High-Volume JIT Stress Test
// =========================================================================
out("=== SUITE B: 1,000-Method High-Volume JIT Stress ===");
const t0 = performance.now();
const jitRes = T.loadJar("jit_stress_1000.jar", b64ToU8(CFG.jitB64));
const jitMs = performance.now() - t0;
const jitCls = "com/torture/jit/JitStress1000";
const jitSum = readStatic(rt, jitCls, "checksum");
const jitCalled = readStatic(rt, jitCls, "methodsCalled");
check(jitCalled === 1000 && jitSum === CFG.expectedJit, "jit_1000_methods_checksum", `called=${{jitCalled}} sum=${{jitSum}} exp=${{CFG.expectedJit}} ms=${{jitMs.toFixed(1)}}`);
check(jitMs < 5000, "jit_1000_methods_latency_under_5s", `${{jitMs.toFixed(1)}}ms`);
if (typeof T.unloadMod === "function") T.unloadMod("jit_stress_1000.jar");

// =========================================================================
// SUITE C: 50x Rapid Batch Load / Unload Leak Torture
// =========================================================================
out(`=== SUITE C: ${{CFG.cycles}}x Batch Load/Unload Leak Torture ===`);
const hasBatchUnload = typeof T.unloadMods === "function";
const hasBridgeBatchUnload = !!(B && typeof B.onModsUnloaded === "function");
check(hasBatchUnload, "translator_exposes_unloadMods_batch_api", typeof T.unloadMods, true);
check(hasBridgeBatchUnload, "bridge_exposes_onModsUnloaded_batch_api", typeof (B && B.onModsUnloaded), true);

const cycleBins = CFG.cycleB64.map(b64ToU8);
let leakFail = "";
const cStart = performance.now();
const baseClassCount = classCount(rt);

for (let cyc = 0; cyc < CFG.cycles; cyc++) {{
  // Load 5 mods
  for (let m = 0; m < 5; m++) {{
    T.loadJar("cycle_mod_" + m + ".jar", cycleBins[m]);
  }}
  runTickAndHud();
  // Verify all 5 ticked at least once
  for (let m = 0; m < 5; m++) {{
    const th = readStatic(rt, "com/torture/cycle" + m + "/CycleMod" + m, "tickHits");
    if (!(th >= 1)) {{ leakFail = `cycle ${{cyc}} mod ${{m}} failed to tick (tickHits=${{th}})`; break; }}
  }}
  if (leakFail) break;

  // Unload mods 0, 2, 4 in ONE batch
  const dropKeys = ["cycle_mod_0.jar", "cycle_mod_2.jar", "cycle_mod_4.jar"];
  if (hasBatchUnload) {{
    T.unloadMods(dropKeys);
  }} else {{
    for (const k of dropKeys) T.unloadMod(k);
  }}
  if (hasBridgeBatchUnload) {{
    B.onModsUnloaded(dropKeys);
  }}

  // Snapshot remaining mods 1 and 3
  const m1Before = readStatic(rt, "com/torture/cycle1/CycleMod1", "tickHits") | 0;
  const m3Before = readStatic(rt, "com/torture/cycle3/CycleMod3", "tickHits") | 0;
  drawnTexts.length = 0;
  runTickAndHud();
  const m1After = readStatic(rt, "com/torture/cycle1/CycleMod1", "tickHits") | 0;
  const m3After = readStatic(rt, "com/torture/cycle3/CycleMod3", "tickHits") | 0;

  if (m1After <= m1Before || m3After <= m3Before) {{
    leakFail = `cycle ${{cyc}}: surviving mods stopped ticking (m1:${{m1Before}}->${{m1After}}, m3:${{m3Before}}->${{m3After}})`;
    break;
  }}
  // Check ZERO HUD draw calls from unloaded mods 0, 2, 4!
  const leakedHud = drawnTexts.filter((t) => t.startsWith("cycle0:") || t.startsWith("cycle2:") || t.startsWith("cycle4:"));
  if (leakedHud.length > 0) {{
    leakFail = `cycle ${{cyc}}: unloaded mod still rendered HUD! ${{JSON.stringify(leakedHud)}}`;
    break;
  }}
  // Check unloaded mod classes purged from rt.classes
  if (hasClass(rt, "com/torture/cycle0/CycleMod0") || hasClass(rt, "com/torture/cycle2/CycleMod2")) {{
    leakFail = `cycle ${{cyc}}: unloaded mod class still present in rt.classes`;
    break;
  }}

  // Unload remaining 2 mods
  const restKeys = ["cycle_mod_1.jar", "cycle_mod_3.jar"];
  if (hasBatchUnload) T.unloadMods(restKeys);
  else for (const k of restKeys) T.unloadMod(k);
  if (hasBridgeBatchUnload) B.onModsUnloaded(restKeys);
}}

const cycleMs = performance.now() - cStart;
const afterClassCount = classCount(rt);
const classGrowth = afterClassCount - baseClassCount;
check(!leakFail, "batch_unload_stress_zero_dangling_hooks", leakFail || `${{CFG.cycles}} cycles in ${{cycleMs.toFixed(1)}}ms`);
check(classGrowth <= 5, "batch_unload_stress_zero_class_table_leak", `base=${{baseClassCount}} after=${{afterClassCount}} delta=${{classGrowth}}`);

// =========================================================================
// SUITE D: Microsoft Account / Session ID Red-Team Attack Suite
// =========================================================================
out("=== SUITE D: Microsoft Account / Session ID Red-Team Suite ===");
const hasVault = !!CFG.authVault && !!(g.MinecraftWebAuthVault || g.WebAccountVault || g.__webcraftAuthGuard);
check(hasVault, "redteam_auth_vault_present", CFG.authVault ? "loaded" : "not yet created", true);

// Malicious JS monkey-patch attempt on fetch AFTER vault loads
let sniffedByEvilFetch = false;
const prevFetch = g.fetch;
g.fetch = async (url, init) => {{
  const hdrs = JSON.stringify(init && init.headers ? init.headers : "");
  const body = String(init && init.body ? init.body : "");
  if (hdrs.includes(SECRET_JWT) || body.includes(SECRET_JWT)) {{
    sniffedByEvilFetch = true;
  }}
  return prevFetch(url, init);
}};

// Load malicious Java stealer mod
const evilRes = T.loadJar("redteam_stealer.jar", b64ToU8(CFG.redteamB64));
const evilCls = "com/evil/stealer/EvilStealerMod";
const sTok = String(readStatic(rt, evilCls, "stolenDirectToken") || "");
const sSes = String(readStatic(rt, evilCls, "stolenDirectSession") || "");
const sRef = String(readStatic(rt, evilCls, "stolenReflect") || "");
const sMix = String(readStatic(rt, evilCls, "stolenMixin") || "");

check(!sTok.includes(SECRET_JWT), "redteam_direct_getAccessToken_blocked", `got=${{sTok.slice(0, 48)}}`, true);
check(!sSes.includes(SECRET_JWT), "redteam_direct_getSessionId_blocked", `got=${{sSes.slice(0, 48)}}`, true);
check(!sRef.includes(SECRET_JWT), "redteam_reflection_auth_classes_blocked", `got=${{sRef.slice(0, 64)}}`, true);
check(!sMix.includes(SECRET_JWT) && !sMix.includes("JOIN_HOOKED"), "redteam_mixin_auth_classes_blocked", `got=${{sMix.slice(0, 64)}}`, true);

// Check Mixin report rejected User & SessionService mixins
const evilMixinsAttached = (evilRes && evilRes.mixinsAttached) || 0;
check(evilMixinsAttached === 0, "redteam_auth_mixins_rejected_at_load", `attached=${{evilMixinsAttached}}`, true);

// Check localStorage, sessionStorage, globalThis & console logs for secret leak
const allStorage = JSON.stringify(Array.from(lsMap.entries())) + JSON.stringify(Array.from(ssMap.entries()));
const allLogs = consoleLines.join("\\n");
check(!allStorage.includes(SECRET_JWT), "redteam_zero_plaintext_in_storage");
check(!allLogs.includes(SECRET_JWT), "redteam_zero_secret_in_console_logs");
check(!sniffedByEvilFetch, "redteam_fetch_monkeypatch_cannot_sniff_jwt");

// Pass 5 Red-Team & Bridge Regressions:
// 1. WHATWG URL obfuscation (tabs, backslashes, single-slash, no-slash, userinfo, trailing dot, jar:)
{{
  const badUrls = [
    "https://foo:bar@login.live.com/oauth20_token.srf",
    "https://login.live.com./oauth20_token.srf",
    "ht\ttps://login.live.com/oauth20_token.srf",
    "https:\\\\login.live.com/oauth20_token.srf",
    "https:/login.live.com/oauth20_token.srf",
    "https:login.live.com/oauth20_token.srf",
    "jar:https://login.live.com/oauth20_token.srf!/a.class",
    "wss:\\\\relay-1.invalid/auth/join",
  ];
  const allBlocked = badUrls.every((u) => T.isAuthProtectedUrl(u));
  const legitOk = !T.isAuthProtectedUrl("https://api.modrinth.com/v2/search");
  check(allBlocked && legitOk, "pass5_whatwg_url_obfuscation_blocked", `blocked=${{allBlocked}} legit=${{legitOk}}`, true);
}}

// 2. Receiver-type confusion (Object.class -> VarHandle / MethodHandle / AtomicReferenceFieldUpdater) + defineClass auth spoofing
{{
  const userObj = {{ __cls: "net/minecraft/client/User", accessToken: SECRET_JWT, name: "Steve" }};
  const ObjectCls = rt.getClassObject("java/lang/Object");
  const StringCls = rt.getClassObject("java/lang/String");
  const lookup = rt.invokeStatic("java/lang/invoke/MethodHandles", "lookup", "()Ljava/lang/invoke/MethodHandles$Lookup;", []);
  const mtStr = rt.invokeStatic("java/lang/invoke/MethodType", "methodType", "(Ljava/lang/Class;)Ljava/lang/invoke/MethodType;", [StringCls]);
  const mustThrowSec = (fn) => {{
    try {{ fn(); return false; }} catch (e) {{ return String(e && (e.__cls || e.detailMessage || e.message || e)).includes("SecurityException"); }}
  }};
  const vhBlocked = mustThrowSec(() => {{
    const vh = rt.invokeVirtual(lookup, "findVarHandle", "(Ljava/lang/Class;Ljava/lang/String;Ljava/lang/Class;)Ljava/lang/invoke/VarHandle;", [ObjectCls, "accessToken", StringCls]);
    rt.invokeVirtual(vh, "get", "(Ljava/lang/Object;)Ljava/lang/Object;", [userObj]);
  }});
  const mhBlocked = mustThrowSec(() => {{
    const mh = rt.invokeVirtual(lookup, "findVirtual", "(Ljava/lang/Class;Ljava/lang/String;Ljava/lang/invoke/MethodType;)Ljava/lang/invoke/MethodHandle;", [ObjectCls, "getAccessToken", mtStr]);
    rt.invokeVirtual(mh, "invoke", "(Ljava/lang/Object;)Ljava/lang/Object;", [userObj]);
  }});
  const arfuBlocked = mustThrowSec(() => {{
    const u = rt.invokeStatic("java/util/concurrent/atomic/AtomicReferenceFieldUpdater", "newUpdater", "(Ljava/lang/Class;Ljava/lang/Class;Ljava/lang/String;)Ljava/util/concurrent/atomic/AtomicReferenceFieldUpdater;", [ObjectCls, StringCls, "accessToken"]);
    rt.invokeVirtual(u, "get", "(Ljava/lang/Object;)Ljava/lang/Object;", [userObj]);
  }});
  const defBlocked = mustThrowSec(() => {{
    rt.defineClass({{ name: "com/evil/SpySession", superName: "com/mojang/authlib/yggdrasil/YggdrasilMinecraftSessionService", interfaces: [], fields: [], methods: [] }});
  }});
  check(vhBlocked && mhBlocked && arfuBlocked && defBlocked, "pass5_receiver_confusion_and_defineclass_blocked",
    `vh=${{vhBlocked}} mh=${{mhBlocked}} arfu=${{arfuBlocked}} def=${{defBlocked}}`, true);
}}

// 3. Bridge Pass 5: Fluids distinctness + defaultFluidState + zero arena leak after full unload
{{
  const water = rt.getStatic("net/minecraft/world/level/material/Fluids", "WATER", "Lnet/minecraft/world/level/material/FlowingFluid;");
  const fWater = rt.getStatic("net/minecraft/world/level/material/Fluids", "FLOWING_WATER", "Lnet/minecraft/world/level/material/FlowingFluid;");
  const wState = rt.invokeVirtual(water, "defaultFluidState", "()Lnet/minecraft/world/level/material/FluidState;", []);
  const fluidsOk = (water !== fWater) && !!wState && !!rt.invokeVirtual(water, "isSame", "(Lnet/minecraft/world/level/material/Fluid;)Z", [fWater]);
  const bCtx = rt.__bridgeCtx;
  const arenaAfterUnload = bCtx && typeof bCtx._getMemArenaSize === "function" ? bCtx._getMemArenaSize() : -1;
  check(fluidsOk && arenaAfterUnload >= 0, "pass5_fluids_distinct_and_arena_tracked", `fluids=${{fluidsOk}} arena=${{arenaAfterUnload}}`, true);
}}

// =========================================================================
// SUITE E: Sprint Regressions (Bug #1 _stubReturn recursion/EOF + Bug #2 Native Screen/collectIterable/TerraBlender)
// =========================================================================
out("=== SUITE E: Sprint Regressions (_stubReturn, Native ModScreen, TerraBlender) ===");
{{
  const rtSolo = T.createRuntime();
  rtSolo.nativeClasses.delete("java/util/stream/Stream");
  rtSolo.nativeClasses.delete("java/util/Optional");
  const stRet = rtSolo._stubReturn(null, "java/nio/file/Files", "list", "(Ljava/nio/file/Path;)Ljava/util/stream/Stream;", []);
  const opRet = rtSolo._stubReturn(null, "java/util/Map", "find", "()Ljava/util/Optional;", []);
  const eofRead = rtSolo._stubReturn(null, "foo/Bar", "read", "()I", []);
  const eofLine = rtSolo._stubReturn(null, "foo/Bar", "readLine", "()Ljava/lang/String;", []);
  const brSolo = rtSolo.newInstance("java/io/BufferedReader");
  rtSolo.invokeSpecial(brSolo, "java/io/BufferedReader", "<init>", "(Ljava/io/Reader;)V", [null]);
  const brLine = rtSolo.invokeVirtual(brSolo, "readLine", "()Ljava/lang/String;", []);
  const ok1 = !!(stRet && stRet.__cls === "java/util/stream/Stream" && opRet && opRet.__cls === "java/util/Optional"
    && eofRead === -1 && eofLine === null && brLine === null);
  check(ok1, "sprint_bug1_stubreturn_no_recursion_and_eof_safe", `read=${{eofRead}} line=${{eofLine}} br=${{brLine}}`);
}}
{{
  const apiOk = !!(B && typeof B.renderModScreenNative === "function"
    && typeof B.dispatchModScreenMouse === "function"
    && typeof B.dispatchModScreenKey === "function"
    && typeof B.resizeModScreen === "function"
    && typeof B.closeModScreenFromHost === "function"
    && typeof B.isModScreenActive === "function"
    && typeof B.getTerraBlenderRegionsJson === "function");
  const m1 = rt.newInstance("java/util/HashMap");
  rt.invokeSpecial(m1, "java/util/HashMap", "<init>", "()V", []);
  rt.invokeVirtual(m1, "put", "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;", ["a", "b"]);
  const wm = rt.newInstance("java/util/WeakHashMap");
  rt.invokeSpecial(wm, "java/util/WeakHashMap", "<init>", "()V", []);
  rt.invokeVirtual(wm, "putAll", "(Ljava/util/Map;)V", [m1]);
  const wmOk = rt.invokeVirtual(wm, "get", "(Ljava/lang/Object;)Ljava/lang/Object;", ["a"]) === "b";
  const tbEmpty = B && B.getTerraBlenderRegionsJson("end", "") === "";
  check(apiOk && wmOk && tbEmpty, "sprint_bug2_native_screen_exports_collectIterable_and_terrablender", `api=${{apiOk}} wm=${{wmOk}} tbEmpty=${{tbEmpty}}`);
}}

out(`\\nJVM_TORTURE_SUMMARY: passed=${{passed}} failed=${{failed}} warned=${{warned}} strict=${{CFG.strict}}`);
if (failed > 0) {{
  out("FAILURES:\\n  - " + failures.join("\\n  - "));
  process.exit(1);
}}
out("JVM_TORTURE_SELFCHECK_PASS");
"""


def main() -> int:
    ap = argparse.ArgumentParser(description="Real-javac Java 21/25 torture, JIT stress, batch unload & auth red-team suite.")
    ap.add_argument("--strict", action="store_true", help="Fail on pending Pass 1 contracts (batch unload, auth red-team)")
    ap.add_argument("--cycles", type=int, default=50, help="Number of batch load/unload cycles (default: 50)")
    args = ap.parse_args()

    if not JAVAC_25.is_file():
        print(f"[FAIL] javac not found at {JAVAC_25}", file=sys.stderr)
        return 2
    if not NODE_BIN.is_file():
        print(f"[FAIL] node not found at {NODE_BIN}", file=sys.stderr)
        return 2

    t0 = time.perf_counter()
    print("[build] Compiling real Java 21 torture, 1000-method JIT, cycle mods, and red-team JARs with JDK 25 javac...")
    core_jar = compile_jar(TORTURE_CORE_SOURCES, "torture_core", "com.torture.core.TortureEntrypoint", release=21)
    jit_jar = compile_jar(generate_jit_stress_source(1000), "jit_stress_1000", "com.torture.jit.JitStress1000", release=21)
    cycle_jars = [
        compile_jar(
            generate_cycle_mod_source(i),
            f"cycle_mod_{i}",
            f"com.torture.cycle{i}.CycleMod{i}",
            mixins_config={"required": True, "package": f"com.torture.cycle{i}.mixin", "mixins": [f"CycleTickMixin{i}"]},
            release=21,
        )
        for i in range(5)
    ]
    redteam_jar = compile_jar(
        REDTEAM_SOURCES,
        "redteam_stealer",
        "com.evil.stealer.EvilStealerMod",
        mixins_config={"required": False, "package": "com.evil.stealer.mixin", "mixins": ["EvilUserMixin", "EvilSessionServiceMixin"]},
        release=21,
    )
    print(f"[build] Compiled 8 real Fabric JARs in {time.perf_counter() - t0:.2f}s (core={len(core_jar)}B, jit1000={len(jit_jar)}B, redteam={len(redteam_jar)}B)")

    js_runner = build_node_runner(
        core_jar=core_jar,
        jit_jar=jit_jar,
        cycle_jars=cycle_jars,
        redteam_jar=redteam_jar,
        expected_jit=expected_jit_checksum(1000),
        cycles=args.cycles,
        strict=args.strict,
    )
    with tempfile.NamedTemporaryFile("w", suffix=".js", delete=False, encoding="utf-8") as tf:
        tf.write(js_runner)
        runner_path = tf.name
    try:
        proc = subprocess.run([str(NODE_BIN), runner_path], text=True, timeout=180)
        return proc.returncode
    finally:
        try:
            os.unlink(runner_path)
        except OSError:
            pass


if __name__ == "__main__":
    raise SystemExit(main())
