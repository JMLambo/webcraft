/*
 *  Copyright 2015 Alexey Andreev.
 *
 *  Licensed under the Apache License, Version 2.0 (the "License");
 *  you may not use this file except in compliance with the License.
 *  You may obtain a copy of the License at
 *
 *       http://www.apache.org/licenses/LICENSE-2.0
 *
 *  Unless required by applicable law or agreed to in writing, software
 *  distributed under the License is distributed on an "AS IS" BASIS,
 *  WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 *  See the License for the specific language governing permissions and
 *  limitations under the License.
 */
package org.teavm.classlib.java.util;

import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import org.teavm.classlib.PlatformDetector;
import org.teavm.classlib.java.lang.TComparable;
import org.teavm.jso.crypto.Crypto;

public class TUUID implements TComparable<TUUID> {
    private static final char[] HEX = {
        '0', '1', '2', '3', '4', '5', '6', '7',
        '8', '9', 'a', 'b', 'c', 'd', 'e', 'f'
    };

    private final long mostSigBits;
    private final long leastSigBits;
    private String cachedString;

    public TUUID(long mostSigBits, long leastSigBits) {
        this.mostSigBits = mostSigBits;
        this.leastSigBits = leastSigBits;
    }

    private TUUID(long mostSigBits, long leastSigBits, String canonical) {
        this.mostSigBits = mostSigBits;
        this.leastSigBits = leastSigBits;
        this.cachedString = canonical;
    }

    public long getMostSignificantBits() {
        return mostSigBits;
    }

    public long getLeastSignificantBits() {
        return leastSigBits;
    }

    public int version() {
        return (int) ((mostSigBits >>> 12) & 0x0f);
    }

    @Override
    public int compareTo(TUUID val) {
        int cmp = Long.compare(mostSigBits, val.mostSigBits);
        return cmp != 0 ? cmp : Long.compare(leastSigBits, val.leastSigBits);
    }

    @Override
    public boolean equals(Object o) {
        if (this == o) {
            return true;
        }
        if (o instanceof TUUID) {
            TUUID other = (TUUID) o;
            return mostSigBits == other.mostSigBits && leastSigBits == other.leastSigBits;
        }
        return false;
    }

    @Override
    public int hashCode() {
        long hilo = mostSigBits ^ leastSigBits;
        return ((int) (hilo >> 32)) ^ (int) hilo;
    }

    @Override
    public String toString() {
        String s = cachedString;
        if (s == null) {
            char[] buf = new char[36];
            formatHex(buf, 0, mostSigBits >>> 32, 8);
            buf[8] = '-';
            formatHex(buf, 9, mostSigBits >>> 16, 4);
            buf[13] = '-';
            formatHex(buf, 14, mostSigBits, 4);
            buf[18] = '-';
            formatHex(buf, 19, leastSigBits >>> 48, 4);
            buf[23] = '-';
            formatHex(buf, 24, leastSigBits, 12);
            s = new String(buf);
            cachedString = s;
        }
        return s;
    }

    private static void formatHex(char[] buf, int off, long val, int digits) {
        for (int i = digits - 1; i >= 0; i--) {
            buf[off + i] = HEX[(int) (val & 0xf)];
            val >>>= 4;
        }
    }

    public static TUUID randomUUID() {
        if (PlatformDetector.isJavaScript() && Crypto.isSupported()) {
            return fromString(Crypto.current().randomUUID());
        } else {
            long msb = (random32() << 32) | (random32() & 0xffffffffL);
            long lsb = (random32() << 32) | (random32() & 0xffffffffL);
            msb = (msb & 0xffffffffffff0fffL) | 0x0000000000004000L;
            lsb = (lsb & 0x3fffffffffffffffL) | 0x8000000000000000L;
            return new TUUID(msb, lsb);
        }
    }

    private static long random32() {
        return (long) (Math.random() * 4294967296.0);
    }

    /**
     * As {@code java.util.UUID.fromString}: five hex groups separated by dashes, anything else is an
     * {@link IllegalArgumentException}.
     *
     * <p>This used to wrap any string unchecked. Minecraft asks "is this a UUID or a player name?"
     * by calling it and catching the exception ({@code EntitySelectorParser.parseNameOrUUID}), so
     * every bare player name in a command was taken for a UUID: {@code /tp Alex}, {@code /kick Alex},
     * {@code /gamemode creative Alex} all answered "No entity was found". Nobody types another
     * player's name in singleplayer; a LAN host does.
     */
    public static TUUID fromString(String value) {
        int length = value.length();
        if (length > 36) {
            throw new IllegalArgumentException("UUID string too large");
        }
        if (length == 36 && value.charAt(8) == '-' && value.charAt(13) == '-'
                && value.charAt(18) == '-' && value.charAt(23) == '-') {
            long p0 = parseHexStrict(value, 0, 8);
            long p1 = parseHexStrict(value, 9, 13);
            long p2 = parseHexStrict(value, 14, 18);
            long p3 = parseHexStrict(value, 19, 23);
            long p4 = parseHexStrict(value, 24, 36);
            if ((p0 | p1 | p2 | p3 | p4) >= 0) {
                long msb = (p0 << 32) | (p1 << 16) | p2;
                long lsb = (p3 << 48) | p4;
                return isLowerAscii(value) ? new TUUID(msb, lsb, value) : new TUUID(msb, lsb);
            }
            throw new IllegalArgumentException("Invalid UUID string: " + value);
        }
        int dash1 = value.indexOf('-');
        int dash2 = value.indexOf('-', dash1 + 1);
        int dash3 = value.indexOf('-', dash2 + 1);
        int dash4 = value.indexOf('-', dash3 + 1);
        int dash5 = value.indexOf('-', dash4 + 1);
        if (dash1 <= 0 || dash2 <= dash1 + 1 || dash3 <= dash2 + 1 || dash4 <= dash3 + 1
                || dash4 + 1 >= length || dash5 >= 0) {
            throw new IllegalArgumentException("Invalid UUID string: " + value);
        }
        long p0 = parseHexLenient(value, 0, dash1);
        long p1 = parseHexLenient(value, dash1 + 1, dash2);
        long p2 = parseHexLenient(value, dash2 + 1, dash3);
        long p3 = parseHexLenient(value, dash3 + 1, dash4);
        long p4 = parseHexLenient(value, dash4 + 1, length);
        if ((p0 | p1 | p2 | p3 | p4) < 0) {
            throw new IllegalArgumentException("Invalid UUID string: " + value);
        }
        long msb = ((p0 & 0xffffffffL) << 32) | ((p1 & 0xffffL) << 16) | (p2 & 0xffffL);
        long lsb = ((p3 & 0xffffL) << 48) | (p4 & 0xffffffffffffL);
        return new TUUID(msb, lsb);
    }

    private static long parseHexStrict(String s, int start, int end) {
        long r = 0;
        for (int i = start; i < end; i++) {
            int d = hexDigit(s.charAt(i));
            if (d < 0) {
                return -1L;
            }
            r = (r << 4) | d;
        }
        return r;
    }

    private static long parseHexLenient(String s, int start, int end) {
        if (end - start > 16) {
            return -1L;
        }
        long r = 0;
        for (int i = start; i < end; i++) {
            int d = hexDigit(s.charAt(i));
            if (d < 0) {
                return -1L;
            }
            r = (r << 4) | d;
        }
        return r;
    }

    private static int hexDigit(char c) {
        if (c >= '0' && c <= '9') {
            return c - '0';
        }
        if (c >= 'a' && c <= 'f') {
            return c - ('a' - 10);
        }
        if (c >= 'A' && c <= 'F') {
            return c - ('A' - 10);
        }
        return -1;
    }

    private static boolean isLowerAscii(String value) {
        for (int i = 0; i < 36; i++) {
            char c = value.charAt(i);
            if (c >= 'A' && c <= 'F') {
                return false;
            }
        }
        return true;
    }

    public static TUUID nameUUIDFromBytes(byte[] name) {
        MessageDigest md;
        try {
            md = MessageDigest.getInstance("MD5");
        } catch (NoSuchAlgorithmException nsae) {
            throw new RuntimeException("MD5 not supported", nsae);
        }
        byte[] md5Bytes = md.digest(name);
        md5Bytes[6] &= 0x0f;
        md5Bytes[6] |= 0x30;
        md5Bytes[8] &= 0x3f;
        md5Bytes[8] |= 0x80;
        long msb = 0;
        long lsb = 0;
        for (int i = 0; i < 8; i++) {
            msb = (msb << 8) | (md5Bytes[i] & 0xff);
        }
        for (int i = 8; i < 16; i++) {
            lsb = (lsb << 8) | (md5Bytes[i] & 0xff);
        }
        return new TUUID(msb, lsb);
    }
}
