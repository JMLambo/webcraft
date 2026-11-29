package net.minecraft.client.web;

import org.teavm.jso.JSBody;

/**
 * Browser memory probes for {@link org.teavm.classlib.java.lang.TRuntime}.
 * Kept outside {@code org.teavm.classlib.*} so TeaVM's JSO transformer processes {@code @JSBody}.
 */
public final class WebMemoryInfo {
    private WebMemoryInfo() {
    }

    @JSBody(script = "try { return typeof navigator !== 'undefined' && navigator && typeof navigator.deviceMemory === 'number' && navigator.deviceMemory === navigator.deviceMemory ? navigator.deviceMemory : 0; } catch (e) { return 0; }")
    public static native double deviceMemoryGb();

    @JSBody(script = "try { if (typeof performance !== 'undefined' && performance && performance.memory) { var v = performance.memory.totalJSHeapSize; if (typeof v === 'number' && v > 0 && isFinite(v)) { return v; } } } catch (e) {} return -1;")
    public static native double totalHeapBytes();

    @JSBody(script = "try { if (typeof performance !== 'undefined' && performance && performance.memory) { var v = performance.memory.usedJSHeapSize; if (typeof v === 'number' && v >= 0 && isFinite(v)) { return v; } } } catch (e) {} return -1;")
    public static native double usedHeapBytes();

    @JSBody(script = "try { if (typeof globalThis !== 'undefined' && globalThis.__teavmMemory && globalThis.__teavmMemory.buffer) { var v = globalThis.__teavmMemory.buffer.byteLength; if (typeof v === 'number' && v > 0 && isFinite(v)) { return v; } } } catch (e) {} return -1;")
    public static native double linearMemoryBytes();
}
