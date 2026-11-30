#!/usr/bin/env python3
# minecraft-web by chiikabu (https://github.com/chiikabu)
"""Write the built-in relay table into target_teavm_263/wasm-gc/minecraft-web-net.js, obfuscated.

The engine only knows built-in relays as "Relay 1", "Relay 2", ... (placeholders); the page holds
their real hosts, optional baked auth tokens, and optional baked node-key pins inside per-entry
nonced, length-padded ARX stream-encrypted blobs keyed with a fresh random 128-bit key on every
run so no host, token, pin, or entry length appears in plaintext in the shipped page or offline
HTML. Order matters: the first line is Relay 1.

    python scripts/encode_relays.py wss://relay-a.example wss://relay-b.example:8443
    python scripts/encode_relays.py "wss://relay-a.example?token=SECRET#sha256:<64-hex>"
    python scripts/encode_relays.py --file relays.local.txt      # one per line, # comments allowed
    python scripts/encode_relays.py --list                       # decode and print the current table
    python scripts/encode_relays.py --clear                      # reset the table to empty

Keep the plain list out of git (relays.local.txt is ignored). Client-side obfuscation prevents
static scraping and casual extraction, but the browser still connects to the active relay host,
so public relay origins still benefit from CDN/proxy fronting or rate-limiting + token/pin auth.
"""
import argparse
import base64
import os
import re
import secrets
import struct
import sys
import urllib.parse

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
TARGET = os.path.join(ROOT, "target_teavm_263", "wasm-gc", "minecraft-web-net.js")
BLOCK = re.compile(r"(// @@RELAYS-BEGIN[^\n]*\n)(.*?)(\t// @@RELAYS-END)", re.S)
PIN_RE = re.compile(r"^sha256:[0-9a-f]{64}$")


def canonical(entry):
    s = entry.strip()
    if not s or s.startswith("#"):
        return None
    pin = ""
    if "#" in s:
        base_part, frag = s.split("#", 1)
        frag = frag.strip()
        if frag.lower().startswith("pin="):
            frag = frag[4:].strip()
        if PIN_RE.match(frag.lower()):
            pin = frag.lower()
            s = base_part.strip()
        else:
            raise SystemExit("invalid node pin in %r (expected #sha256:<64 hex chars>)" % entry)
    token = ""
    if "?" in s:
        base_part, query = s.split("?", 1)
        s = base_part.strip()
        for k, v in urllib.parse.parse_qsl(query, keep_blank_values=True):
            kl = k.lower()
            if kl == "token":
                token = v
            elif kl == "pin":
                pv = v.strip().lower()
                if pv.startswith("pin="):
                    pv = pv[4:].strip()
                if not PIN_RE.match(pv):
                    raise SystemExit("invalid node pin in %r (expected sha256:<64 hex chars>)" % entry)
                pin = pv
            elif kl:
                raise SystemExit("unsupported query parameter %r in %r (only token and pin are allowed)" % (k, entry))
    if "\x00" in token:
        raise SystemExit("relay token must not contain NUL bytes")
    if "://" not in s:
        s = "wss://" + s
    m = re.match(r"^(https?|wss?)://([^/?#@\s]+)/?(socket/?)?$", s, re.I)
    if not m:
        raise SystemExit("not a relay address: %r (expected host, https://host or wss://host/socket/)" % entry)
    scheme = {"http": "ws", "https": "wss"}.get(m.group(1).lower(), m.group(1).lower())
    host = m.group(2).lower()
    if scheme == "ws" and not re.match(r"^(localhost|127\.|\[::1\])", host):
        raise SystemExit("refusing cleartext ws:// for a remote relay: %s" % entry)
    return "%s://%s" % (scheme, host), pin, token


def parse_entries(lines):
    seen = set()
    entries = []
    for line in lines:
        c = canonical(line)
        if c and c[0] not in seen:
            seen.add(c[0])
            entries.append(c)
    return entries


def load_file(path):
    with open(path, encoding="utf-8") as handle:
        return parse_entries(handle.read().splitlines())


def _rotl32(x, n):
    x &= 0xFFFFFFFF
    return ((x << n) | (x >> (32 - n))) & 0xFFFFFFFF


def _keystream(key16, nonce_u32, index, length):
    k0, k1, k2, k3 = struct.unpack("<4I", key16)
    out = bytearray(length)
    pos = 0
    c = 0
    while pos < length:
        a = (k0 + nonce_u32) & 0xFFFFFFFF
        b = (k1 ^ ((c + 0x9E3779B9) & 0xFFFFFFFF)) & 0xFFFFFFFF
        d = (k2 + (((index + 1) ^ 0x85EBCA6B) & 0xFFFFFFFF)) & 0xFFFFFFFF
        e = (k3 ^ ((nonce_u32 + c + 0xC2B2AE35) & 0xFFFFFFFF)) & 0xFFFFFFFF
        for _ in range(8):
            a = (a + b) & 0xFFFFFFFF
            e = _rotl32(e ^ a, 16)
            d = (d + e) & 0xFFFFFFFF
            b = _rotl32(b ^ d, 12)
            a = (a + b) & 0xFFFFFFFF
            e = _rotl32(e ^ a, 8)
            d = (d + e) & 0xFFFFFFFF
            b = _rotl32(b ^ d, 7)
            a, b, d, e = b, d, e, a
        blk = struct.pack(
            "<4I",
            (a + k0) & 0xFFFFFFFF,
            (b + k1) & 0xFFFFFFFF,
            (d + k2) & 0xFFFFFFFF,
            (e + k3) & 0xFFFFFFFF,
        )
        take = min(16, length - pos)
        out[pos:pos + take] = blk[:take]
        pos += take
        c = (c + 1) & 0xFFFFFFFF
    return bytes(out)


def encode(entries):
    key = secrets.token_bytes(16)
    table = []
    for i, entry in enumerate(entries):
        if isinstance(entry, str):
            base_url, pin, token = entry, "", ""
        else:
            base_url = entry[0]
            pin = entry[1] if len(entry) > 1 else ""
            token = entry[2] if len(entry) > 2 else ""
        payload = ("%s\x00%s\x00%s" % (base_url, pin, token)).encode("utf-8")
        if len(payload) > 65535:
            raise ValueError("relay entry too long")
        min_len = max(128, 2 + len(payload) + 16)
        padded_len = min_len + secrets.randbelow(32)
        pad = secrets.token_bytes(padded_len - 2 - len(payload))
        plain = struct.pack("<H", len(payload)) + payload + pad
        nonce_bytes = secrets.token_bytes(4)
        nonce_u32 = struct.unpack("<I", nonce_bytes)[0]
        stream = _keystream(key, nonce_u32, i, len(plain))
        cipher = bytes(x ^ y for x, y in zip(plain, stream))
        table.append(base64.b64encode(nonce_bytes + cipher).decode("ascii"))
    return base64.b64encode(key).decode("ascii"), table


def decode(key_b64, table):
    key = base64.b64decode(key_b64) if key_b64 else b"\x00" * 16
    if len(key) < 16:
        key = key.ljust(16, b"\x00")
    out = []
    for i, item in enumerate(table):
        raw = base64.b64decode(item)
        if len(raw) < 6:
            raise ValueError("truncated relay blob at index %d" % i)
        nonce_u32 = struct.unpack("<I", raw[:4])[0]
        cipher = raw[4:]
        stream = _keystream(key, nonce_u32, i, len(cipher))
        plain = bytes(x ^ y for x, y in zip(cipher, stream))
        plen = struct.unpack("<H", plain[:2])[0]
        if 2 + plen > len(plain):
            raise ValueError("corrupt relay blob length at index %d" % i)
        text = plain[2:2 + plen].decode("utf-8")
        parts = text.split("\x00")
        base_url = parts[0] if len(parts) > 0 else ""
        pin = parts[1] if len(parts) > 1 else ""
        token = parts[2] if len(parts) > 2 else ""
        out.append((base_url, pin, token))
    return out


def current(source):
    m = BLOCK.search(source)
    if not m:
        return "", []
    block = m.group(2)
    km = re.search(r'var K = "([^"]*)";', block)
    tm = re.search(r"var T = \[(.*?)\];", block, re.S)
    key = km.group(1) if km else ""
    table = re.findall(r'"([A-Za-z0-9+/=]+)"', tm.group(1)) if tm else []
    return key, table


def count_relays(source):
    _, table = current(source)
    return len(table)


def has_baked_relays(source):
    if BLOCK.search(source):
        return count_relays(source) > 0
    idx = source.find("minecraft_web:relay.token")
    head = source[:idx] if idx > 0 else source[:4096]
    return re.search(r'=\s*\[\s*"[A-Za-z0-9+/=]{16,}"', head) is not None


def patch_source(source, entries):
    if not BLOCK.search(source):
        raise ValueError("RELAYS block markers not found in minecraft-web-net.js")
    if entries:
        key, table = encode(entries)
        assert decode(key, table) == [(e[0], e[1], e[2]) for e in entries]
        body = '\tvar K = "%s";\n\tvar T = [%s];\n' % (key, ", ".join('"%s"' % t for t in table))
    else:
        body = '\tvar K = "";\n\tvar T = [];\n'
    return BLOCK.sub(lambda m: m.group(1) + body + m.group(3), source, count=1)


def main():
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("relays", nargs="*", help="relay addresses in order (Relay 1 first; optional ?token=... and #sha256:<hex>)")
    parser.add_argument("--file", help="read addresses from this file, one per line")
    parser.add_argument("--list", action="store_true", help="print the decoded current table and exit")
    parser.add_argument("--show-tokens", action="store_true", help="with --list, print baked tokens in full instead of <set>")
    parser.add_argument("--clear", action="store_true", help="reset the built-in relay table to empty")
    parser.add_argument("--target", default=TARGET)
    args = parser.parse_args()
    source = open(args.target, encoding="utf-8").read()
    if args.list:
        key_b64, table = current(source)
        for n, (base_url, pin, token) in enumerate(decode(key_b64, table), 1):
            extra = []
            if pin:
                extra.append(pin)
            if token:
                extra.append("token=" + (token if args.show_tokens else "<set>"))
            print("Relay %d  %s%s" % (n, base_url, ("  " + "  ".join(extra)) if extra else ""))
        return 0
    if args.clear:
        patched = patch_source(source, [])
        with open(args.target, "w", encoding="utf-8", newline="\n") as handle:
            handle.write(patched)
        print("cleared built-in relays in %s" % os.path.relpath(args.target, ROOT))
        return 0
    raw_lines = list(args.relays)
    if args.file:
        raw_lines += open(args.file, encoding="utf-8").read().splitlines()
    entries = parse_entries(raw_lines)
    if not entries:
        raise SystemExit("no relays given")
    patched = patch_source(source, entries)
    with open(args.target, "w", encoding="utf-8", newline="\n") as handle:
        handle.write(patched)
    print("wrote %d built-in relay(s) to %s" % (len(entries), os.path.relpath(args.target, ROOT)))
    return 0


if __name__ == "__main__":
    sys.exit(main())
