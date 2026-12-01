#!/usr/bin/env python3
"""End-to-end verification suite for the client-side JVM -> JS mod translator & Fabric/MC bridge.

Checks performed:
  1. File presence, optional sync with target_teavm_263/javascript-wasm-gc/ when staged,
     inline HTML/XML safety (no </script, <!--, or ]]>), and full JS lexical/delimiter
     balance plus minecraft-web.css and WebMods.java @JSBody ES5 checks.
  2. Packaging & staging integration across index.html, scripts/make_offline.py,
     and scripts/stage_site.py — including a live in-memory dry-run of
     make_offline.render() across html, xhtml, xml, and svg plus expat XML check.
  3. Pure-Python Java 21 (classfile major 65) bytecode assembler generating a
     spec-compliant DEFLATE-compressed synthetic Fabric .jar in memory with:
       - fabric.mod.json (ClientModInitializer entrypoint + mixin config)
       - selfcheck.mixins.json
       - Real binary .class files exercising loops, BigInt 64-bit longs, try/catch,
         invokedynamic StringConcatFactory, invokedynamic LambdaMetafactory,
         Gson (JsonParser + POJO toJson/fromJson), Minecraft.getInstance(),
         LocalPlayer, KeyBindingHelper, ClientTickEvents, HudRenderCallback, and
         @Mixin / @ModifyReturnValue / @Inject RuntimeVisibleAnnotations.
     Plus an independent JVMS binary parser verifying every emitted .class file.
  4. Live JavaScript execution via any native Linux JS engine (qjs, node, bun, deno,
     d8, gjs, jsc — strictly avoiding Windows /mnt/*.exe interop), executing
     minecraft-web-jvm-translator.js + minecraft-web-jvm-bridge.js directly against the
     compiled binary Fabric .jar to prove live end-to-end JVM -> JS execution!
"""

import argparse
import base64
import hashlib
import io
import json
import os
import re
import shutil
import struct
import subprocess
import sys
import tempfile
import xml.parsers.expat
import zipfile
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
WASM_GC_DIR = REPO / "target_teavm_263" / "wasm-gc"
JS_WASM_GC_DIR = REPO / "target_teavm_263" / "javascript-wasm-gc"
MODS_JAVA_DIR = REPO / "target_teavm_263" / "src" / "main" / "java" / "net" / "minecraft" / "client" / "web" / "mods"
SCRIPTS_DIR = REPO / "scripts"

TRANSLATOR_FILE = "minecraft-web-jvm-translator.js"
BRIDGE_FILE = "minecraft-web-jvm-bridge.js"
SHELL_FILE = "minecraft-web-shell.js"
CSS_FILE = "minecraft-web.css"

# Keywords after which `/` introduces a regex literal rather than division.
REGEX_PRECEDING_KEYWORDS = frozenset({
    "return", "case", "throw", "in", "instanceof", "typeof", "void",
    "delete", "new", "do", "else", "yield", "await", "of",
})
CONTROL_PAREN_KEYWORDS = frozenset({"if", "while", "for", "with"})

def check_js_syntax_and_safety(source: str, filename: str) -> dict:
    """Scan JS source for HTML-inline hazards and balanced strings/comments/delimiters."""
    issues = []

    m_script = re.search(r"</script", source, re.I)
    if m_script:
        line = source.count("\n", 0, m_script.start()) + 1
        issues.append(f"{filename}:{line}: contains forbidden '</script' sequence (breaks offline HTML inlining)")
    m_html_comment = re.search(r"<!--", source)
    if m_html_comment:
        line = source.count("\n", 0, m_html_comment.start()) + 1
        issues.append(f"{filename}:{line}: contains forbidden '<!--' sequence (breaks offline HTML inlining)")
    m_cdata_end = re.search(r"\]\]>", source)
    if m_cdata_end:
        line = source.count("\n", 0, m_cdata_end.start()) + 1
        issues.append(f"{filename}:{line}: contains forbidden ']]>' sequence (breaks offline XML/XHTML/SVG CDATA)")

    n = len(source)
    i = 0
    line = 1
    col = 1

    stack = []
    prev_kind = "start"
    prev_word = ""
    in_template = False

    def advance(ch: str):
        nonlocal line, col
        if ch == "\n":
            line += 1
            col = 1
        else:
            col += 1

    def can_start_regex() -> bool:
        if prev_kind in ("start", "punct", "close_control", "close_brace"):
            return True
        if prev_kind == "keyword" and prev_word in REGEX_PRECEDING_KEYWORDS:
            return True
        return False

    pairs = {"(": ")", "[": "]", "{": "}"}
    closers = {")": "(", "]": "[", "}": "{"}

    while i < n:
        ch = source[i]

        if in_template:
            if ch == "\\":
                advance(ch)
                i += 1
                if i < n:
                    advance(source[i])
                    i += 1
                continue
            if ch == "`":
                in_template = False
                prev_kind = "close_expr"
                prev_word = ""
                advance(ch)
                i += 1
                continue
            if ch == "$" and i + 1 < n and source[i + 1] == "{":
                stack.append(("{", line, col, "template_expr"))
                in_template = False
                prev_kind = "punct"
                prev_word = ""
                advance(ch)
                advance("{")
                i += 2
                continue
            advance(ch)
            i += 1
            continue

        if ch in " \t\r\n\f\v":
            advance(ch)
            i += 1
            continue

        if ch == "/" and i + 1 < n and source[i + 1] == "/":
            i += 2
            col += 2
            while i < n and source[i] != "\n":
                i += 1
                col += 1
            continue

        if ch == "/" and i + 1 < n and source[i + 1] == "*":
            start_line, start_col = line, col
            i += 2
            col += 2
            closed = False
            while i + 1 < n:
                if source[i] == "*" and source[i + 1] == "/":
                    i += 2
                    col += 2
                    closed = True
                    break
                advance(source[i])
                i += 1
            if not closed:
                issues.append(f"{filename}:{start_line}:{start_col}: unclosed block comment")
                break
            continue

        if ch in ("'", '"'):
            quote = ch
            start_line, start_col = line, col
            advance(ch)
            i += 1
            closed = False
            while i < n:
                c = source[i]
                if c == "\\":
                    advance(c)
                    i += 1
                    if i < n:
                        advance(source[i])
                        i += 1
                    continue
                if c == "\n":
                    issues.append(f"{filename}:{start_line}:{start_col}: unescaped newline in {quote} string")
                    break
                if c == quote:
                    advance(c)
                    i += 1
                    closed = True
                    break
                advance(c)
                i += 1
            if not closed and not issues:
                issues.append(f"{filename}:{start_line}:{start_col}: unclosed {quote} string")
            prev_kind = "close_expr"
            prev_word = ""
            continue

        if ch == "`":
            in_template = True
            advance(ch)
            i += 1
            continue

        if ch == "/" and can_start_regex():
            start_line, start_col = line, col
            advance(ch)
            i += 1
            in_class = False
            closed = False
            while i < n:
                c = source[i]
                if c == "\\":
                    advance(c)
                    i += 1
                    if i < n:
                        advance(source[i])
                        i += 1
                    continue
                if c == "\n":
                    issues.append(f"{filename}:{start_line}:{start_col}: unclosed regex literal")
                    break
                if c == "[":
                    in_class = True
                elif c == "]" and in_class:
                    in_class = False
                elif c == "/" and not in_class:
                    advance(c)
                    i += 1
                    while i < n and source[i].isalpha():
                        advance(source[i])
                        i += 1
                    closed = True
                    break
                advance(c)
                i += 1
            if not closed and not issues:
                issues.append(f"{filename}:{start_line}:{start_col}: unclosed regex literal")
            prev_kind = "close_expr"
            prev_word = ""
            continue

        if ch in pairs:
            meta = ""
            if ch == "(" and prev_kind == "keyword" and prev_word in CONTROL_PAREN_KEYWORDS:
                meta = "control_paren"
            stack.append((ch, line, col, meta))
            prev_kind = "punct"
            prev_word = ""
            advance(ch)
            i += 1
            continue

        if ch in closers:
            if not stack:
                issues.append(f"{filename}:{line}:{col}: unexpected closing '{ch}'")
                break
            open_ch, open_line, open_col, meta = stack.pop()
            if open_ch != closers[ch]:
                issues.append(
                    f"{filename}:{line}:{col}: mismatched '{ch}' closing '{open_ch}' opened at {open_line}:{open_col}"
                )
                break
            advance(ch)
            i += 1
            if meta == "template_expr":
                in_template = True
                prev_kind = "punct"
                prev_word = ""
            elif meta == "control_paren":
                prev_kind = "close_control"
                prev_word = ""
            elif ch == "}":
                prev_kind = "close_brace"
                prev_word = ""
            else:
                prev_kind = "close_expr"
                prev_word = ""
            continue

        if ch.isalpha() or ch in ("_", "$"):
            start = i
            while i < n and (source[i].isalnum() or source[i] in ("_", "$")):
                advance(source[i])
                i += 1
            word = source[start:i]
            if word in REGEX_PRECEDING_KEYWORDS or word in CONTROL_PAREN_KEYWORDS:
                prev_kind = "keyword"
            else:
                prev_kind = "ident"
            prev_word = word
            continue

        if ch.isdigit():
            while i < n and (source[i].isalnum() or source[i] in (".", "_")):
                advance(source[i])
                i += 1
            prev_kind = "number"
            prev_word = ""
            continue

        if ch in ("+", "-") and i + 1 < n and source[i + 1] == ch:
            advance(ch)
            advance(ch)
            i += 2
            prev_kind = "close_expr" if prev_kind in ("ident", "close_expr") else "punct"
            prev_word = ""
            continue

        prev_kind = "punct"
        prev_word = ch
        advance(ch)
        i += 1

    if in_template:
        issues.append(f"{filename}: unclosed template literal at EOF")
    for open_ch, open_line, open_col, _ in stack:
        issues.append(f"{filename}:{open_line}:{open_col}: unclosed '{open_ch}' at EOF")

    return {
        "file": filename,
        "bytes": len(source.encode("utf-8")),
        "lines": source.count("\n") + 1,
        "issues": issues,
    }

class CodeBuilder:
    """Minimal JVMS bytecode assembler with label patching and exception table."""

    def __init__(self, cb: "JvmClassBuilder"):
        self.cb = cb
        self.buf = bytearray()
        self.labels = {}
        self.fixups = []
        self.exc_table = []

    def pc(self) -> int:
        return len(self.buf)

    def label(self, name: str):
        self.labels[name] = len(self.buf)

    def emit(self, *ops: int):
        self.buf.extend(ops)

    def u1(self, v: int):
        self.buf.append(v & 0xFF)

    def s1(self, v: int):
        self.buf.extend(struct.pack(">b", v))

    def u2(self, v: int):
        self.buf.extend(struct.pack(">H", v))

    def s2(self, v: int):
        self.buf.extend(struct.pack(">h", v))

    def branch(self, opcode: int, target_label: str):
        op_pc = len(self.buf)
        self.buf.append(opcode)
        patch_pos = len(self.buf)
        self.buf.extend(b"\x00\x00")
        self.fixups.append((patch_pos, op_pc, target_label))

    def ldc(self, cp_idx: int):
        if cp_idx <= 255:
            self.emit(0x12, cp_idx)
        else:
            self.emit(0x13)
            self.u2(cp_idx)

    def ldc2_w(self, cp_idx: int):
        self.emit(0x14)
        self.u2(cp_idx)

    def getstatic(self, owner: str, name: str, desc: str):
        self.emit(0xB2)
        self.u2(self.cb.cp_fieldref(owner, name, desc))

    def putstatic(self, owner: str, name: str, desc: str):
        self.emit(0xB3)
        self.u2(self.cb.cp_fieldref(owner, name, desc))

    def getfield(self, owner: str, name: str, desc: str):
        self.emit(0xB4)
        self.u2(self.cb.cp_fieldref(owner, name, desc))

    def putfield(self, owner: str, name: str, desc: str):
        self.emit(0xB5)
        self.u2(self.cb.cp_fieldref(owner, name, desc))

    def invokevirtual(self, owner: str, name: str, desc: str):
        self.emit(0xB6)
        self.u2(self.cb.cp_methodref(owner, name, desc))

    def invokespecial(self, owner: str, name: str, desc: str):
        self.emit(0xB7)
        self.u2(self.cb.cp_methodref(owner, name, desc))

    def invokestatic(self, owner: str, name: str, desc: str):
        self.emit(0xB8)
        self.u2(self.cb.cp_methodref(owner, name, desc))

    def invokeinterface(self, owner: str, name: str, desc: str, arg_slots: int):
        self.emit(0xB9)
        self.u2(self.cb.cp_iface_methodref(owner, name, desc))
        self.u1(arg_slots)
        self.u1(0)

    def invokedynamic(self, bsm_idx: int, name: str, desc: str):
        self.emit(0xBA)
        self.u2(self.cb.cp_invokedynamic(bsm_idx, name, desc))
        self.u1(0)
        self.u1(0)

    def new_obj(self, cls: str):
        self.emit(0xBB)
        self.u2(self.cb.cp_class(cls))

    def checkcast(self, cls: str):
        self.emit(0xC0)
        self.u2(self.cb.cp_class(cls))

    def anewarray(self, cls: str):
        self.emit(0xBD)
        self.u2(self.cb.cp_class(cls))

    def catch(self, start_lbl: str, end_lbl: str, handler_lbl: str, catch_cls: str = None):
        self.exc_table.append((start_lbl, end_lbl, handler_lbl, catch_cls))

    def build_attribute(self, max_stack: int, max_locals: int) -> bytes:
        code = bytearray(self.buf)
        for patch_pos, op_pc, lbl in self.fixups:
            if lbl not in self.labels:
                raise KeyError(f"Unresolved branch label: {lbl}")
            rel = self.labels[lbl] - op_pc
            struct.pack_into(">h", code, patch_pos, rel)
        out = bytearray()
        out.extend(struct.pack(">HHI", max_stack, max_locals, len(code)))
        out.extend(code)
        out.extend(struct.pack(">H", len(self.exc_table)))
        for s_lbl, e_lbl, h_lbl, catch_cls in self.exc_table:
            c_idx = self.cb.cp_class(catch_cls) if catch_cls else 0
            out.extend(struct.pack(">HHHH", self.labels[s_lbl], self.labels[e_lbl], self.labels[h_lbl], c_idx))
        out.extend(struct.pack(">H", 0))
        return bytes(out)

class JvmClassBuilder:
    """Emit a spec-compliant Java 21 (major 65) binary .class file."""

    ACC_PUBLIC = 0x0001
    ACC_PRIVATE = 0x0002
    ACC_STATIC = 0x0008
    ACC_FINAL = 0x0010
    ACC_SUPER = 0x0020
    ACC_INTERFACE = 0x0200
    ACC_ABSTRACT = 0x0400
    ACC_SYNTHETIC = 0x1000
    ACC_ENUM = 0x4000

    REF_getField = 1
    REF_invokeVirtual = 5
    REF_invokeStatic = 6
    REF_invokeSpecial = 7
    REF_newInvokeSpecial = 8
    REF_invokeInterface = 9

    def __init__(self, this_class: str, super_class: str = "java/lang/Object",
                 interfaces=None, access_flags: int = 0x0021, major: int = 65):
        self.major = major
        self.access_flags = access_flags
        self._cp = []
        self._cp_map = {}
        self.this_idx = self.cp_class(this_class)
        self.super_idx = self.cp_class(super_class) if super_class else 0
        self.iface_idxs = [self.cp_class(i) for i in (interfaces or [])]
        self.fields = []
        self.methods = []
        self.bootstrap_methods = []
        self.class_annotations = []
        self.extra_class_attrs = []

    def _add_cp(self, key, raw: bytes, wide: bool = False) -> int:
        if key in self._cp_map:
            return self._cp_map[key]
        idx = len(self._cp) + 1
        self._cp.append(raw)
        if wide:
            self._cp.append(None)  # JVMS 4.4.5: Long and Double consume 2 slots
        self._cp_map[key] = idx
        return idx

    def cp_utf8(self, s: str) -> int:
        b = s.encode("utf-8")
        return self._add_cp(("utf8", s), struct.pack(">BH", 1, len(b)) + b)

    def cp_int(self, v: int) -> int:
        return self._add_cp(("int", v), struct.pack(">Bi", 3, v))

    def cp_float(self, v: float) -> int:
        return self._add_cp(("float", v), struct.pack(">Bf", 4, v))

    def cp_long(self, v: int) -> int:
        return self._add_cp(("long", v), struct.pack(">Bq", 5, v), wide=True)

    def cp_double(self, v: float) -> int:
        return self._add_cp(("double", v), struct.pack(">Bd", 6, v), wide=True)

    def cp_class(self, internal_name: str) -> int:
        ni = self.cp_utf8(internal_name)
        return self._add_cp(("class", internal_name), struct.pack(">BH", 7, ni))

    def cp_string(self, s: str) -> int:
        ui = self.cp_utf8(s)
        return self._add_cp(("string", s), struct.pack(">BH", 8, ui))

    def cp_nat(self, name: str, desc: str) -> int:
        ni = self.cp_utf8(name)
        di = self.cp_utf8(desc)
        return self._add_cp(("nat", name, desc), struct.pack(">BHH", 12, ni, di))

    def cp_fieldref(self, owner: str, name: str, desc: str) -> int:
        ci = self.cp_class(owner)
        nti = self.cp_nat(name, desc)
        return self._add_cp(("field", owner, name, desc), struct.pack(">BHH", 9, ci, nti))

    def cp_methodref(self, owner: str, name: str, desc: str) -> int:
        ci = self.cp_class(owner)
        nti = self.cp_nat(name, desc)
        return self._add_cp(("method", owner, name, desc), struct.pack(">BHH", 10, ci, nti))

    def cp_iface_methodref(self, owner: str, name: str, desc: str) -> int:
        ci = self.cp_class(owner)
        nti = self.cp_nat(name, desc)
        return self._add_cp(("imethod", owner, name, desc), struct.pack(">BHH", 11, ci, nti))

    def cp_method_handle(self, ref_kind: int, ref_idx: int) -> int:
        return self._add_cp(("mh", ref_kind, ref_idx), struct.pack(">BBH", 15, ref_kind, ref_idx))

    def cp_method_type(self, desc: str) -> int:
        di = self.cp_utf8(desc)
        return self._add_cp(("mt", desc), struct.pack(">BH", 16, di))

    def cp_dynamic(self, bsm_idx: int, name: str, desc: str) -> int:
        nti = self.cp_nat(name, desc)
        return self._add_cp(("condy", bsm_idx, name, desc), struct.pack(">BHH", 17, bsm_idx, nti))

    def cp_invokedynamic(self, bsm_idx: int, name: str, desc: str) -> int:
        nti = self.cp_nat(name, desc)
        return self._add_cp(("indy", bsm_idx, name, desc), struct.pack(">BHH", 18, bsm_idx, nti))

    def add_bootstrap_method(self, bsm_handle_idx: int, arg_idxs: list) -> int:
        idx = len(self.bootstrap_methods)
        self.bootstrap_methods.append((bsm_handle_idx, list(arg_idxs)))
        return idx

    def _encode_elem_value(self, ev) -> bytes:
        tag, val = ev
        if tag == "s":
            return b"s" + struct.pack(">H", self.cp_utf8(val))
        if tag == "c":
            return b"c" + struct.pack(">H", self.cp_utf8(val))
        if tag == "I":
            return b"I" + struct.pack(">H", self.cp_int(val))
        if tag == "Z":
            return b"Z" + struct.pack(">H", self.cp_int(1 if val else 0))
        if tag == "F":
            return b"F" + struct.pack(">H", self.cp_float(val))
        if tag == "e":
            return b"e" + struct.pack(">HH", self.cp_utf8(val[0]), self.cp_utf8(val[1]))
        if tag == "[":
            out = bytearray(b"[" + struct.pack(">H", len(val)))
            for item in val:
                out.extend(self._encode_elem_value(item))
            return bytes(out)
        if tag == "@":
            return b"@" + self._encode_annotation(val[0], val[1])
        raise ValueError(f"Unsupported annotation element tag: {tag}")

    def _encode_annotation(self, desc: str, pairs: list) -> bytes:
        out = bytearray(struct.pack(">HH", self.cp_utf8(desc), len(pairs)))
        for k, ev in pairs:
            out.extend(struct.pack(">H", self.cp_utf8(k)))
            out.extend(self._encode_elem_value(ev))
        return bytes(out)

    def _encode_rva(self, anns: list) -> tuple:
        name_idx = self.cp_utf8("RuntimeVisibleAnnotations")
        body = bytearray(struct.pack(">H", len(anns)))
        for desc, pairs in anns:
            body.extend(self._encode_annotation(desc, pairs))
        return (name_idx, bytes(body))

    def add_class_annotation(self, desc: str, pairs: list):
        self.class_annotations.append((desc, pairs))

    def add_class_attr(self, attr_name: str, body: bytes):
        self.extra_class_attrs.append((self.cp_utf8(attr_name), body))

    def set_signature(self, sig: str):
        self.add_class_attr("Signature", struct.pack(">H", self.cp_utf8(sig)))

    def add_field(self, access: int, name: str, desc: str, signature: str = None):
        attrs = []
        if signature:
            attrs.append((self.cp_utf8("Signature"), struct.pack(">H", self.cp_utf8(signature))))
        self.fields.append((access, self.cp_utf8(name), self.cp_utf8(desc), attrs))

    def add_method(self, access: int, name: str, desc: str, code_builder: CodeBuilder,
                   max_stack: int = 12, max_locals: int = 12, annotations=None, signature: str = None):
        attrs = []
        if code_builder is not None:
            attrs.append((self.cp_utf8("Code"), code_builder.build_attribute(max_stack, max_locals)))
        if annotations:
            attrs.append(self._encode_rva(annotations))
        if signature:
            attrs.append((self.cp_utf8("Signature"), struct.pack(">H", self.cp_utf8(signature))))
        self.methods.append((access, self.cp_utf8(name), self.cp_utf8(desc), attrs))

    def add_default_init(self, super_class: str = "java/lang/Object"):
        c = CodeBuilder(self)
        c.emit(0x2A)  # aload_0
        c.invokespecial(super_class, "<init>", "()V")
        c.emit(0xB1)  # return
        self.add_method(self.ACC_PUBLIC, "<init>", "()V", c, max_stack=2, max_locals=1)

    def to_bytes(self) -> bytes:
        class_attrs = list(self.extra_class_attrs)
        if self.bootstrap_methods:
            bm_name = self.cp_utf8("BootstrapMethods")
            bm_body = bytearray(struct.pack(">H", len(self.bootstrap_methods)))
            for mh_idx, args in self.bootstrap_methods:
                bm_body.extend(struct.pack(">HH", mh_idx, len(args)))
                for a in args:
                    bm_body.extend(struct.pack(">H", a))
            class_attrs.append((bm_name, bytes(bm_body)))
        if self.class_annotations:
            class_attrs.append(self._encode_rva(self.class_annotations))

        out = bytearray()
        out.extend(struct.pack(">IHH", 0xCAFEBABE, 0, self.major))
        out.extend(struct.pack(">H", len(self._cp) + 1))
        for entry in self._cp:
            if entry is not None:
                out.extend(entry)
        out.extend(struct.pack(">HHH", self.access_flags, self.this_idx, self.super_idx))
        out.extend(struct.pack(">H", len(self.iface_idxs)))
        for ii in self.iface_idxs:
            out.extend(struct.pack(">H", ii))

        out.extend(struct.pack(">H", len(self.fields)))
        for acc, ni, di, attrs in self.fields:
            out.extend(struct.pack(">HHHH", acc, ni, di, len(attrs)))
            for an, ab in attrs:
                out.extend(struct.pack(">HI", an, len(ab)))
                out.extend(ab)

        out.extend(struct.pack(">H", len(self.methods)))
        for acc, ni, di, attrs in self.methods:
            out.extend(struct.pack(">HHHH", acc, ni, di, len(attrs)))
            for an, ab in attrs:
                out.extend(struct.pack(">HI", an, len(ab)))
                out.extend(ab)

        out.extend(struct.pack(">H", len(class_attrs)))
        for an, ab in class_attrs:
            out.extend(struct.pack(">HI", an, len(ab)))
            out.extend(ab)

        return bytes(out)

def verify_classfile_binary(data: bytes, expected_name: str) -> dict:
    """Independent JVMS binary classfile parser validating structural integrity."""
    pos = 0

    def u1():
        nonlocal pos
        v = data[pos]
        pos += 1
        return v

    def u2():
        nonlocal pos
        v = struct.unpack_from(">H", data, pos)[0]
        pos += 2
        return v

    def u4():
        nonlocal pos
        v = struct.unpack_from(">I", data, pos)[0]
        pos += 4
        return v

    magic = u4()
    assert magic == 0xCAFEBABE, f"Bad magic: {hex(magic)}"
    minor = u2()
    major = u2()
    assert major in (65, 69), f"Expected Java 21/25 (major 65 or 69), got {major}"
    cp_count = u2()
    cp = [None] * cp_count
    idx = 1
    while idx < cp_count:
        tag = u1()
        if tag == 1:
            ln = u2()
            cp[idx] = ("Utf8", data[pos:pos + ln].decode("utf-8"))
            pos += ln
        elif tag in (3, 4):
            pos += 4
            cp[idx] = ("Num4",)
        elif tag in (5, 6):
            pos += 8
            cp[idx] = ("Num8",)
            idx += 1
        elif tag in (7, 8, 16):
            cp[idx] = (tag, u2())
        elif tag in (9, 10, 11, 12, 17, 18):
            cp[idx] = (tag, u2(), u2())
        elif tag == 15:
            cp[idx] = (15, u1(), u2())
        else:
            raise AssertionError(f"Unexpected CP tag {tag} at slot {idx}")
        idx += 1

    u2()
    this_cls = u2()
    u2()
    this_name = cp[cp[this_cls][1]][1]
    assert this_name == expected_name, f"Class name mismatch: {this_name} != {expected_name}"
    ifaces_count = u2()
    for _ in range(ifaces_count):
        u2()

    def skip_attrs():
        nonlocal pos
        ac = u2()
        names = []
        for _ in range(ac):
            an = cp[u2()][1]
            al = u4()
            pos_end = pos + al
            assert pos_end <= len(data), f"Truncated attribute {an}"
            names.append(an)
            pos = pos_end
        return names

    fc = u2()
    for _ in range(fc):
        u2(); u2(); u2()
        skip_attrs()
    mc = u2()
    method_names = []
    for _ in range(mc):
        u2()
        mn = cp[u2()][1]
        u2()
        skip_attrs()
        method_names.append(mn)
    cls_attrs = skip_attrs()
    assert pos == len(data), f"Trailing bytes in {expected_name}: {len(data) - pos}"
    return {
        "class": this_name,
        "major": major,
        "minor": minor,
        "cp_count": cp_count,
        "fields": fc,
        "methods": method_names,
        "class_attrs": cls_attrs,
        "bytes": len(data),
    }

def build_synthetic_fabric_jar() -> tuple:
    """Build a real synthetic Java 21 Fabric mod JAR exercising every JVM + Fabric feature."""
    classes = {}

    # --- 1. Simple POJO for Gson test: com/example/selfcheck/ModConfig ---
    cfg = JvmClassBuilder("com/example/selfcheck/ModConfig")
    cfg.add_field(cfg.ACC_PUBLIC, "label", "Ljava/lang/String;")
    cfg.add_field(cfg.ACC_PUBLIC, "zoomFactor", "F")
    cfg.add_default_init()
    classes["com/example/selfcheck/ModConfig.class"] = cfg.to_bytes()

    # --- 2. Main ClientModInitializer: com/example/selfcheck/SelfCheckClientMod ---
    mod_cls = "com/example/selfcheck/SelfCheckClientMod"
    m = JvmClassBuilder(mod_cls, interfaces=["net/fabricmc/api/ClientModInitializer"])
    m.add_field(m.ACC_PUBLIC | m.ACC_STATIC, "initialized", "Z")
    m.add_field(m.ACC_PUBLIC | m.ACC_STATIC, "loopSum", "I")
    m.add_field(m.ACC_PUBLIC | m.ACC_STATIC, "longResult", "J")
    m.add_field(m.ACC_PUBLIC | m.ACC_STATIC, "catchResult", "I")
    m.add_field(m.ACC_PUBLIC | m.ACC_STATIC, "concatResult", "Ljava/lang/String;")
    m.add_field(m.ACC_PUBLIC | m.ACC_STATIC, "gsonJson", "Ljava/lang/String;")
    m.add_field(m.ACC_PUBLIC | m.ACC_STATIC, "gsonParserLabel", "Ljava/lang/String;")
    m.add_field(m.ACC_PUBLIC | m.ACC_STATIC, "gsonPojoLabel", "Ljava/lang/String;")
    m.add_field(m.ACC_PUBLIC | m.ACC_STATIC, "tickCount", "I")
    m.add_field(m.ACC_PUBLIC | m.ACC_STATIC, "hudCount", "I")
    m.add_field(m.ACC_PUBLIC | m.ACC_STATIC, "keyPressedCount", "I")
    m.add_field(m.ACC_PUBLIC | m.ACC_STATIC, "lastPlayerX", "D")
    m.add_field(m.ACC_PUBLIC | m.ACC_STATIC, "lastPlayerHealth", "F")
    m.add_field(m.ACC_PUBLIC | m.ACC_STATIC, "lastHudText", "Ljava/lang/String;")
    m.add_field(m.ACC_PUBLIC | m.ACC_STATIC, "zoomKey", "Lnet/minecraft/client/KeyMapping;")
    m.add_default_init()

    # Bootstrap Method 0: StringConcatFactory.makeConcatWithConstants("Mod=\x01 sum=\x01")
    scf_ref = m.cp_methodref(
        "java/lang/invoke/StringConcatFactory",
        "makeConcatWithConstants",
        "(Ljava/lang/invoke/MethodHandles$Lookup;Ljava/lang/String;Ljava/lang/invoke/MethodType;Ljava/lang/String;[Ljava/lang/Object;)Ljava/lang/invoke/CallSite;",
    )
    scf_mh = m.cp_method_handle(m.REF_invokeStatic, scf_ref)
    bsm_concat = m.add_bootstrap_method(scf_mh, [m.cp_string("Mod=\x01 sum=\x01")])

    # Bootstrap Method 1: LambdaMetafactory for ClientTickEvents$EndTick
    lmf_ref = m.cp_methodref(
        "java/lang/invoke/LambdaMetafactory",
        "metafactory",
        "(Ljava/lang/invoke/MethodHandles$Lookup;Ljava/lang/String;Ljava/lang/invoke/MethodType;"
        "Ljava/lang/invoke/MethodType;Ljava/lang/invoke/MethodHandle;Ljava/lang/invoke/MethodType;)"
        "Ljava/lang/invoke/CallSite;",
    )
    lmf_mh = m.cp_method_handle(m.REF_invokeStatic, lmf_ref)
    tick_target_ref = m.cp_methodref(mod_cls, "onClientTick", "(Lnet/minecraft/client/Minecraft;)V")
    tick_target_mh = m.cp_method_handle(m.REF_invokeStatic, tick_target_ref)
    tick_mt = m.cp_method_type("(Lnet/minecraft/client/Minecraft;)V")
    bsm_tick_lambda = m.add_bootstrap_method(lmf_mh, [tick_mt, tick_target_mh, tick_mt])

    # Bootstrap Method 2: LambdaMetafactory for HudRenderCallback
    hud_desc = "(Lnet/minecraft/client/gui/GuiGraphics;Lnet/minecraft/client/DeltaTracker;)V"
    hud_target_ref = m.cp_methodref(mod_cls, "onHudRender", hud_desc)
    hud_target_mh = m.cp_method_handle(m.REF_invokeStatic, hud_target_ref)
    hud_mt = m.cp_method_type(hud_desc)
    bsm_hud_lambda = m.add_bootstrap_method(lmf_mh, [hud_mt, hud_target_mh, hud_mt])

    # Helper method: public static int testTryCatch() -> 42
    tc_c = CodeBuilder(m)
    tc_c.label("try_start")
    tc_c.new_obj("java/lang/RuntimeException")
    tc_c.emit(0x59)
    tc_c.ldc(m.cp_string("selfcheck-trap"))
    tc_c.invokespecial("java/lang/RuntimeException", "<init>", "(Ljava/lang/String;)V")
    tc_c.emit(0xBF)  # athrow
    tc_c.label("try_end")
    tc_c.label("catch_handler")
    tc_c.emit(0x57)
    tc_c.emit(0x10, 42)
    tc_c.emit(0xAC)  # ireturn
    tc_c.catch("try_start", "try_end", "catch_handler", "java/lang/RuntimeException")
    m.add_method(m.ACC_PUBLIC | m.ACC_STATIC, "testTryCatch", "()I", tc_c, max_stack=4, max_locals=2)

    # Helper method: public static void testTryCatchExitSafety()
    # Catches first RuntimeException, then throws a second one AFTER the try block.
    # Verifies epc is updated/cleared after exiting the try range (must NOT infinite-loop!).
    tce_c = CodeBuilder(m)
    tce_c.label("t1_start")
    tce_c.new_obj("java/lang/RuntimeException")
    tce_c.emit(0x59)
    tce_c.ldc(m.cp_string("first"))
    tce_c.invokespecial("java/lang/RuntimeException", "<init>", "(Ljava/lang/String;)V")
    tce_c.emit(0xBF)
    tce_c.label("t1_end")
    tce_c.label("t1_catch")
    tce_c.emit(0x57)
    tce_c.new_obj("java/lang/IllegalStateException")
    tce_c.emit(0x59)
    tce_c.ldc(m.cp_string("escaped-after-catch"))
    tce_c.invokespecial("java/lang/IllegalStateException", "<init>", "(Ljava/lang/String;)V")
    tce_c.emit(0xBF)
    tce_c.catch("t1_start", "t1_end", "t1_catch", "java/lang/RuntimeException")
    m.add_method(m.ACC_PUBLIC | m.ACC_STATIC, "testTryCatchExitSafety", "()V", tce_c, max_stack=4, max_locals=2)

    # Helper method: public static String testGsonPojo(String json)
    gp_c = CodeBuilder(m)
    gp_c.new_obj("com/google/gson/Gson")
    gp_c.emit(0x59)
    gp_c.invokespecial("com/google/gson/Gson", "<init>", "()V")
    gp_c.emit(0x2A)  # aload_0 (json)
    gp_c.ldc(m.cp_class("com/example/selfcheck/ModConfig"))
    gp_c.invokevirtual("com/google/gson/Gson", "fromJson", "(Ljava/lang/String;Ljava/lang/Class;)Ljava/lang/Object;")
    gp_c.checkcast("com/example/selfcheck/ModConfig")
    gp_c.getfield("com/example/selfcheck/ModConfig", "label", "Ljava/lang/String;")
    gp_c.emit(0xB0)  # areturn
    m.add_method(m.ACC_PUBLIC | m.ACC_STATIC, "testGsonPojo", "(Ljava/lang/String;)Ljava/lang/String;",
                 gp_c, max_stack=6, max_locals=2)

    # Benchmark helper 1: public static int benchMix(int a, int b) -> ((a * 31) ^ (b + 17)) + (a >>> 3)
    bm_c = CodeBuilder(m)
    bm_c.emit(0x1A)          # iload_0 (a)
    bm_c.emit(0x10, 31)      # bipush 31
    bm_c.emit(0x68)          # imul
    bm_c.emit(0x1B)          # iload_1 (b)
    bm_c.emit(0x10, 17)      # bipush 17
    bm_c.emit(0x60)          # iadd
    bm_c.emit(0x82)          # ixor
    bm_c.emit(0x1A)          # iload_0 (a)
    bm_c.emit(0x06)          # iconst_3
    bm_c.emit(0x7C)          # iushr
    bm_c.emit(0x60)          # iadd
    bm_c.emit(0xAC)          # ireturn
    m.add_method(m.ACC_PUBLIC | m.ACC_STATIC, "benchMix", "(II)I", bm_c, max_stack=4, max_locals=2)

    # Benchmark helper 2: public static int benchHotLoop(int n)
    #   int acc = 1; for (int i = 0; i < n; i++) acc = benchMix(acc, i); return acc;
    bl_c = CodeBuilder(m)
    bl_c.emit(0x04, 0x3C)    # iconst_1; istore_1 (acc = 1)
    bl_c.emit(0x03, 0x3D)    # iconst_0; istore_2 (i = 0)
    bl_c.label("bench_head")
    bl_c.emit(0x1C, 0x1A)    # iload_2 (i); iload_0 (n)
    bl_c.branch(0xA2, "bench_end")  # if_icmpge bench_end
    bl_c.emit(0x1B, 0x1C)    # iload_1 (acc); iload_2 (i)
    bl_c.invokestatic(mod_cls, "benchMix", "(II)I")
    bl_c.emit(0x3C)          # istore_1 (acc)
    bl_c.emit(0x84, 2, 1)    # iinc 2, 1
    bl_c.branch(0xA7, "bench_head")
    bl_c.label("bench_end")
    bl_c.emit(0x1B, 0xAC)    # iload_1; ireturn
    m.add_method(m.ACC_PUBLIC | m.ACC_STATIC, "benchHotLoop", "(I)I", bl_c, max_stack=4, max_locals=3)

    # Method: onInitializeClient()V
    init_c = CodeBuilder(m)
    init_c.emit(0x04)
    init_c.putstatic(mod_cls, "initialized", "Z")

    # Loop: sum 1..10 = 55
    init_c.emit(0x03, 0x3C)
    init_c.emit(0x04, 0x3D)
    init_c.label("loop_head")
    init_c.emit(0x1C, 0x10, 10)
    init_c.branch(0xA3, "loop_end")
    init_c.emit(0x1B, 0x1C, 0x60, 0x3C)
    init_c.emit(0x84, 2, 1)
    init_c.branch(0xA7, "loop_head")
    init_c.label("loop_end")
    init_c.emit(0x1B)
    init_c.putstatic(mod_cls, "loopSum", "I")

    # 64-bit BigInt long math: (1_000_000_000_000L + 234_567_890_123L) * 2L - 100L = 2_469_135_780_146L
    init_c.ldc2_w(m.cp_long(1_000_000_000_000))
    init_c.ldc2_w(m.cp_long(234_567_890_123))
    init_c.emit(0x61)
    init_c.ldc2_w(m.cp_long(2))
    init_c.emit(0x69)
    init_c.ldc2_w(m.cp_long(100))
    init_c.emit(0x65)
    init_c.putstatic(mod_cls, "longResult", "J")

    # try/catch helper
    init_c.invokestatic(mod_cls, "testTryCatch", "()I")
    init_c.putstatic(mod_cls, "catchResult", "I")

    # invokedynamic StringConcatFactory
    init_c.ldc(m.cp_string("selfcheck_mod"))
    init_c.getstatic(mod_cls, "loopSum", "I")
    init_c.invokedynamic(bsm_concat, "makeConcatWithConstants", "(Ljava/lang/String;I)Ljava/lang/String;")
    init_c.putstatic(mod_cls, "concatResult", "Ljava/lang/String;")

    # Gson: toJson(ModConfig) + JsonParser.parseString(json).getAsJsonObject().get("label").getAsString()
    init_c.new_obj("com/google/gson/Gson")
    init_c.emit(0x59)
    init_c.invokespecial("com/google/gson/Gson", "<init>", "()V")
    init_c.emit(0x4E)  # astore_3

    init_c.new_obj("com/example/selfcheck/ModConfig")
    init_c.emit(0x59)
    init_c.invokespecial("com/example/selfcheck/ModConfig", "<init>", "()V")
    init_c.emit(0x59)
    init_c.ldc(m.cp_string("turbo-zoom"))
    init_c.putfield("com/example/selfcheck/ModConfig", "label", "Ljava/lang/String;")
    init_c.emit(0x59)
    init_c.ldc(m.cp_float(0.25))
    init_c.putfield("com/example/selfcheck/ModConfig", "zoomFactor", "F")
    init_c.emit(0x3A, 4)

    init_c.emit(0x2D)
    init_c.emit(0x19, 4)
    init_c.invokevirtual("com/google/gson/Gson", "toJson", "(Ljava/lang/Object;)Ljava/lang/String;")
    init_c.emit(0x59)
    init_c.putstatic(mod_cls, "gsonJson", "Ljava/lang/String;")
    init_c.invokestatic("com/google/gson/JsonParser", "parseString", "(Ljava/lang/String;)Lcom/google/gson/JsonElement;")
    init_c.invokevirtual("com/google/gson/JsonElement", "getAsJsonObject", "()Lcom/google/gson/JsonObject;")
    init_c.ldc(m.cp_string("label"))
    init_c.invokevirtual("com/google/gson/JsonObject", "get", "(Ljava/lang/String;)Lcom/google/gson/JsonElement;")
    init_c.invokevirtual("com/google/gson/JsonElement", "getAsString", "()Ljava/lang/String;")
    init_c.putstatic(mod_cls, "gsonParserLabel", "Ljava/lang/String;")

    # KeyBindingHelper.registerKeyBinding(new KeyMapping("key.selfcheck.zoom", 67, "category.selfcheck"))
    init_c.new_obj("net/minecraft/client/KeyMapping")
    init_c.emit(0x59)
    init_c.ldc(m.cp_string("key.selfcheck.zoom"))
    init_c.emit(0x10, 67)
    init_c.ldc(m.cp_string("category.selfcheck"))
    init_c.invokespecial("net/minecraft/client/KeyMapping", "<init>", "(Ljava/lang/String;ILjava/lang/String;)V")
    init_c.invokestatic(
        "net/fabricmc/fabric/api/client/keybinding/v1/KeyBindingHelper",
        "registerKeyBinding",
        "(Lnet/minecraft/client/KeyMapping;)Lnet/minecraft/client/KeyMapping;",
    )
    init_c.putstatic(mod_cls, "zoomKey", "Lnet/minecraft/client/KeyMapping;")

    # ClientTickEvents.END_CLIENT_TICK.register(SelfCheckClientMod::onClientTick)
    init_c.getstatic(
        "net/fabricmc/fabric/api/client/event/lifecycle/v1/ClientTickEvents",
        "END_CLIENT_TICK",
        "Lnet/fabricmc/fabric/api/event/Event;",
    )
    init_c.invokedynamic(
        bsm_tick_lambda,
        "onEndTick",
        "()Lnet/fabricmc/fabric/api/client/event/lifecycle/v1/ClientTickEvents$EndTick;",
    )
    init_c.invokevirtual("net/fabricmc/fabric/api/event/Event", "register", "(Ljava/lang/Object;)V")

    # HudRenderCallback.EVENT.register(SelfCheckClientMod::onHudRender)
    init_c.getstatic(
        "net/fabricmc/fabric/api/client/rendering/v1/HudRenderCallback",
        "EVENT",
        "Lnet/fabricmc/fabric/api/event/Event;",
    )
    init_c.invokedynamic(
        bsm_hud_lambda,
        "onHudRender",
        "()Lnet/fabricmc/fabric/api/client/rendering/v1/HudRenderCallback;",
    )
    init_c.invokevirtual("net/fabricmc/fabric/api/event/Event", "register", "(Ljava/lang/Object;)V")
    init_c.emit(0xB1)
    m.add_method(m.ACC_PUBLIC, "onInitializeClient", "()V", init_c, max_stack=10, max_locals=8)

    # Method: public static void onClientTick(Minecraft client)
    tick_c = CodeBuilder(m)
    tick_c.getstatic(mod_cls, "tickCount", "I")
    tick_c.emit(0x04, 0x60)
    tick_c.putstatic(mod_cls, "tickCount", "I")

    tick_c.invokestatic("net/minecraft/client/Minecraft", "getInstance", "()Lnet/minecraft/client/Minecraft;")
    tick_c.emit(0x4C)
    tick_c.emit(0x2B)
    tick_c.branch(0xC6, "no_player")
    tick_c.emit(0x2B)
    tick_c.getfield("net/minecraft/client/Minecraft", "player", "Lnet/minecraft/client/player/LocalPlayer;")
    tick_c.emit(0x4D)
    tick_c.emit(0x2C)
    tick_c.branch(0xC6, "no_player")
    tick_c.emit(0x2C)
    tick_c.invokevirtual("net/minecraft/client/player/LocalPlayer", "getX", "()D")
    tick_c.putstatic(mod_cls, "lastPlayerX", "D")
    tick_c.emit(0x2C)
    tick_c.invokevirtual("net/minecraft/client/player/LocalPlayer", "getHealth", "()F")
    tick_c.putstatic(mod_cls, "lastPlayerHealth", "F")
    tick_c.label("no_player")

    tick_c.getstatic(mod_cls, "zoomKey", "Lnet/minecraft/client/KeyMapping;")
    tick_c.branch(0xC6, "tick_done")
    tick_c.getstatic(mod_cls, "zoomKey", "Lnet/minecraft/client/KeyMapping;")
    tick_c.invokevirtual("net/minecraft/client/KeyMapping", "isDown", "()Z")
    tick_c.branch(0x99, "tick_done")
    tick_c.getstatic(mod_cls, "keyPressedCount", "I")
    tick_c.emit(0x04, 0x60)
    tick_c.putstatic(mod_cls, "keyPressedCount", "I")
    tick_c.label("tick_done")
    tick_c.emit(0xB1)
    m.add_method(m.ACC_PUBLIC | m.ACC_STATIC, "onClientTick", "(Lnet/minecraft/client/Minecraft;)V",
                 tick_c, max_stack=6, max_locals=4)

    # Method: public static void onHudRender(GuiGraphics g, DeltaTracker deltaTracker)
    hud_c = CodeBuilder(m)
    hud_c.getstatic(mod_cls, "hudCount", "I")
    hud_c.emit(0x04, 0x60)
    hud_c.putstatic(mod_cls, "hudCount", "I")

    hud_c.ldc(m.cp_string("HUD"))
    hud_c.getstatic(mod_cls, "tickCount", "I")
    hud_c.invokedynamic(bsm_concat, "makeConcatWithConstants", "(Ljava/lang/String;I)Ljava/lang/String;")
    hud_c.emit(0x59)
    hud_c.putstatic(mod_cls, "lastHudText", "Ljava/lang/String;")
    hud_c.emit(0x4D)

    hud_c.emit(0x2A)
    hud_c.branch(0xC6, "hud_done")
    hud_c.emit(0x2A)
    hud_c.emit(0x01)
    hud_c.emit(0x2C)
    hud_c.emit(0x10, 8)
    hud_c.emit(0x10, 8)
    hud_c.ldc(m.cp_int(0xFFFFFF))
    hud_c.invokevirtual(
        "net/minecraft/client/gui/GuiGraphics",
        "drawString",
        "(Lnet/minecraft/client/gui/Font;Ljava/lang/String;III)I",
    )
    hud_c.emit(0x57)
    hud_c.label("hud_done")
    hud_c.emit(0xB1)
    m.add_method(m.ACC_PUBLIC | m.ACC_STATIC, "onHudRender", hud_desc, hud_c, max_stack=8, max_locals=4)

    classes[f"{mod_cls}.class"] = m.to_bytes()

    # --- 3. @Mixin with @ModifyReturnValue (GameRenderer.getFov -> fovModifier) ---
    fov_cls = "com/example/selfcheck/mixin/FovModifierMixin"
    fm = JvmClassBuilder(fov_cls)
    fm.add_class_annotation(
        "Lorg/spongepowered/asm/mixin/Mixin;",
        [("value", ("[", [("c", "Lnet/minecraft/client/renderer/GameRenderer;")]))],
    )
    fm.add_default_init()
    fov_c = CodeBuilder(fm)
    fov_c.emit(0x23)  # fload_1 (original)
    fov_c.ldc(fm.cp_float(0.5))
    fov_c.emit(0x6A)  # fmul
    fov_c.emit(0xAE)  # freturn
    fm.add_method(
        fm.ACC_PUBLIC,
        "modifyFov",
        "(F)F",
        fov_c,
        max_stack=4,
        max_locals=3,
        annotations=[(
            "Lcom/llamalad7/mixinextras/injector/ModifyReturnValue;",
            [
                ("method", ("[", [("s", "getFov")])),
                ("at", ("[", [("@", ("Lorg/spongepowered/asm/mixin/injection/At;", [("value", ("s", "RETURN"))]))])),
            ],
        )],
    )
    classes[f"{fov_cls}.class"] = fm.to_bytes()

    # --- 4. @Mixin with @Inject (Minecraft.tick @ TAIL -> tickEnd) ---
    inj_cls = "com/example/selfcheck/mixin/MinecraftTickInjectMixin"
    im = JvmClassBuilder(inj_cls)
    im.add_class_annotation(
        "Lorg/spongepowered/asm/mixin/Mixin;",
        [("targets", ("[", [("s", "net.minecraft.client.Minecraft")]))],
    )
    im.add_field(im.ACC_PUBLIC | im.ACC_STATIC, "injectHits", "I")
    im.add_default_init()
    inj_c = CodeBuilder(im)
    inj_c.getstatic(inj_cls, "injectHits", "I")
    inj_c.emit(0x04, 0x60)
    inj_c.putstatic(inj_cls, "injectHits", "I")
    inj_c.emit(0xB1)
    im.add_method(
        im.ACC_PUBLIC,
        "onMinecraftTick",
        "(Lorg/spongepowered/asm/mixin/injection/callback/CallbackInfo;)V",
        inj_c,
        max_stack=4,
        max_locals=3,
        annotations=[(
            "Lorg/spongepowered/asm/mixin/injection/Inject;",
            [
                ("method", ("[", [("s", "tick")])),
                ("at", ("[", [("@", ("Lorg/spongepowered/asm/mixin/injection/At;", [("value", ("s", "TAIL"))]))])),
            ],
        )],
    )
    classes[f"{inj_cls}.class"] = im.to_bytes()

    # 5. Duck interface + @Mixin(FoodData) with concrete duck method
    duck_iface = "com/example/selfcheck/FoodDuck"
    di = JvmClassBuilder(duck_iface, access_flags=JvmClassBuilder.ACC_PUBLIC | JvmClassBuilder.ACC_INTERFACE | JvmClassBuilder.ACC_ABSTRACT)
    di.add_method(di.ACC_PUBLIC | di.ACC_ABSTRACT, "getDuckTag", "()I", None)
    classes[f"{duck_iface}.class"] = di.to_bytes()

    duck_mixin = "com/example/selfcheck/mixin/FoodDuckMixin"
    dm = JvmClassBuilder(duck_mixin, interfaces=[duck_iface])
    dm.add_class_annotation(
        "Lorg/spongepowered/asm/mixin/Mixin;",
        [("value", ("[", [("c", "Lnet/minecraft/world/food/FoodData;")]))],
    )
    dm.add_default_init()
    dm_c = CodeBuilder(dm)
    dm_c.emit(0x10, 77)  # bipush 77
    dm_c.emit(0xAC)      # ireturn
    dm.add_method(dm.ACC_PUBLIC, "getDuckTag", "()I", dm_c, max_stack=2, max_locals=1)
    classes[f"{duck_mixin}.class"] = dm.to_bytes()

    # 6. Boolean @Accessor on KeyMapping (wrapJvmBoolFn regression) + static @Invoker on DebugScreenEntries
    acc_mixin = "com/example/selfcheck/mixin/KeyBoolAccessorMixin"
    am = JvmClassBuilder(acc_mixin, access_flags=JvmClassBuilder.ACC_PUBLIC | JvmClassBuilder.ACC_INTERFACE | JvmClassBuilder.ACC_ABSTRACT)
    am.add_class_annotation(
        "Lorg/spongepowered/asm/mixin/Mixin;",
        [("value", ("[", [("c", "Lnet/minecraft/client/KeyMapping;")]))],
    )
    am.add_method(
        am.ACC_PUBLIC | am.ACC_ABSTRACT,
        "getSelfCheckDown",
        "()Z",
        None,
        annotations=[("Lorg/spongepowered/asm/mixin/gen/Accessor;", [("value", ("s", "_down"))])],
    )
    classes[f"{acc_mixin}.class"] = am.to_bytes()

    inv_mixin = "com/example/selfcheck/mixin/DebugEntriesInvokerMixin"
    ivm = JvmClassBuilder(inv_mixin, access_flags=JvmClassBuilder.ACC_PUBLIC | JvmClassBuilder.ACC_INTERFACE | JvmClassBuilder.ACC_ABSTRACT)
    ivm.add_class_annotation(
        "Lorg/spongepowered/asm/mixin/Mixin;",
        [("value", ("[", [("c", "Lnet/minecraft/client/gui/components/debug/DebugScreenEntries;")]))],
    )
    ivm_c = CodeBuilder(ivm)
    ivm_c.new_obj("java/lang/AssertionError")
    ivm_c.emit(0x59)
    ivm_c.invokespecial("java/lang/AssertionError", "<init>", "()V")
    ivm_c.emit(0xBF)
    ivm.add_method(
        ivm.ACC_PUBLIC | ivm.ACC_STATIC,
        "invokeRegister",
        "(Lnet/minecraft/resources/Identifier;Lnet/minecraft/client/gui/components/debug/DebugScreenEntry;)Lnet/minecraft/resources/Identifier;",
        ivm_c,
        max_stack=4,
        max_locals=2,
        annotations=[("Lorg/spongepowered/asm/mixin/gen/Invoker;", [("value", ("s", "register"))])],
    )
    classes[f"{inv_mixin}.class"] = ivm.to_bytes()

    # 7. @Mixin(LightmapRenderStateExtractor) @ModifyReturnValue(method="extract") -> gammaModifier (+1.0f)
    lm_mixin = "com/example/selfcheck/mixin/Lightmap263Mixin"
    lmm = JvmClassBuilder(lm_mixin)
    lmm.add_class_annotation(
        "Lorg/spongepowered/asm/mixin/Mixin;",
        [("value", ("[", [("c", "Lnet/minecraft/client/renderer/state/LightmapRenderStateExtractor;")]))],
    )
    lmm.add_default_init()
    lm_c = CodeBuilder(lmm)
    lm_c.emit(0x23)  # fload_1 (original)
    lm_c.ldc(lmm.cp_float(1.0))
    lm_c.emit(0x62)  # fadd
    lm_c.emit(0xAE)  # freturn
    lmm.add_method(
        lmm.ACC_PUBLIC, "boostGamma", "(F)F", lm_c, max_stack=4, max_locals=3,
        annotations=[(
            "Lcom/llamalad7/mixinextras/injector/ModifyReturnValue;",
            [
                ("method", ("[", [("s", "extract")])),
                ("at", ("[", [("@", ("Lorg/spongepowered/asm/mixin/injection/At;", [("value", ("s", "RETURN"))]))])),
            ],
        )],
    )
    classes[f"{lm_mixin}.class"] = lmm.to_bytes()

    # 8. @Mixin(DebugScreenOverlay) @Inject(method="extractRenderState") -> debugHudRender + GuiGraphicsExtractor.text
    dbg_mixin = "com/example/selfcheck/mixin/DebugHud263Mixin"
    dbm = JvmClassBuilder(dbg_mixin)
    dbm.add_class_annotation(
        "Lorg/spongepowered/asm/mixin/Mixin;",
        [("value", ("[", [("c", "Lnet/minecraft/client/gui/components/DebugScreenOverlay;")]))],
    )
    dbm.add_field(dbm.ACC_PUBLIC | dbm.ACC_STATIC, "debugHits", "I")
    dbm.add_default_init()
    dbg_c = CodeBuilder(dbm)
    dbg_c.getstatic(dbg_mixin, "debugHits", "I")
    dbg_c.emit(0x04, 0x60)
    dbg_c.putstatic(dbg_mixin, "debugHits", "I")
    dbg_c.emit(0x2B)
    dbg_c.branch(0xC6, "dbg_done")
    dbg_c.emit(0x2B)
    dbg_c.emit(0x01)
    dbg_c.ldc(dbm.cp_string("F3-26.3"))
    dbg_c.emit(0x10, 4)
    dbg_c.emit(0x10, 18)
    dbg_c.ldc(dbm.cp_int(0xFFFFFF))
    dbg_c.invokevirtual(
        "net/minecraft/client/gui/GuiGraphicsExtractor",
        "text",
        "(Lnet/minecraft/client/gui/Font;Ljava/lang/String;III)V",
    )
    dbg_c.label("dbg_done")
    dbg_c.emit(0xB1)
    dbm.add_method(
        dbm.ACC_PUBLIC,
        "onExtractDebug",
        "(Lnet/minecraft/client/gui/GuiGraphicsExtractor;Lorg/spongepowered/asm/mixin/injection/callback/CallbackInfo;)V",
        dbg_c, max_stack=8, max_locals=4,
        annotations=[(
            "Lorg/spongepowered/asm/mixin/injection/Inject;",
            [
                ("method", ("[", [("s", "extractRenderState")])),
                ("at", ("[", [("@", ("Lorg/spongepowered/asm/mixin/injection/At;", [("value", ("s", "TAIL"))]))])),
            ],
        )],
    )
    classes[f"{dbg_mixin}.class"] = dbm.to_bytes()

    # 9. @Mixin(Minecraft) @Inject(method="disconnect*") -> worldLeave (wildcard target)
    disc_mixin = "com/example/selfcheck/mixin/DisconnectWildcardMixin"
    dcm = JvmClassBuilder(disc_mixin)
    dcm.add_class_annotation(
        "Lorg/spongepowered/asm/mixin/Mixin;",
        [("value", ("[", [("c", "Lnet/minecraft/client/Minecraft;")]))],
    )
    dcm.add_field(dcm.ACC_PUBLIC | dcm.ACC_STATIC, "disconnectHits", "I")
    dcm.add_default_init()
    dc_c = CodeBuilder(dcm)
    dc_c.getstatic(disc_mixin, "disconnectHits", "I")
    dc_c.emit(0x04, 0x60)
    dc_c.putstatic(disc_mixin, "disconnectHits", "I")
    dc_c.emit(0xB1)
    dcm.add_method(
        dcm.ACC_PUBLIC, "onDisconnect", "(Lorg/spongepowered/asm/mixin/injection/callback/CallbackInfo;)V",
        dc_c, max_stack=4, max_locals=3,
        annotations=[(
            "Lorg/spongepowered/asm/mixin/injection/Inject;",
            [
                ("method", ("[", [("s", "disconnect*")])),
                ("at", ("[", [("@", ("Lorg/spongepowered/asm/mixin/injection/At;", [("value", ("s", "HEAD"))]))])),
            ],
        )],
    )
    classes[f"{disc_mixin}.class"] = dcm.to_bytes()

    # 10. @Mixin(Options) @Inject(method="save") -> optionsSave
    opt_mixin = "com/example/selfcheck/mixin/OptionsSaveMixin"
    om = JvmClassBuilder(opt_mixin)
    om.add_class_annotation(
        "Lorg/spongepowered/asm/mixin/Mixin;",
        [("value", ("[", [("c", "Lnet/minecraft/client/Options;")]))],
    )
    om.add_field(om.ACC_PUBLIC | om.ACC_STATIC, "saveHits", "I")
    om.add_default_init()
    om_c = CodeBuilder(om)
    om_c.getstatic(opt_mixin, "saveHits", "I")
    om_c.emit(0x04, 0x60)
    om_c.putstatic(opt_mixin, "saveHits", "I")
    om_c.emit(0xB1)
    om.add_method(
        om.ACC_PUBLIC, "onSaveOptions", "(Lorg/spongepowered/asm/mixin/injection/callback/CallbackInfo;)V",
        om_c, max_stack=4, max_locals=3,
        annotations=[(
            "Lorg/spongepowered/asm/mixin/injection/Inject;",
            [
                ("method", ("[", [("s", "save")])),
                ("at", ("[", [("@", ("Lorg/spongepowered/asm/mixin/injection/At;", [("value", ("s", "TAIL"))]))])),
            ],
        )],
    )
    classes[f"{opt_mixin}.class"] = om.to_bytes()

    parsed = []
    for path, raw in classes.items():
        parsed.append(verify_classfile_binary(raw, path[:-6]))

    fabric_mod_json = {
        "schemaVersion": 1,
        "id": "selfcheck_mod",
        "version": "1.0.0",
        "name": "SelfCheck Mod",
        "description": "Synthetic Java 21 Fabric mod built by jvm_translator_selfcheck.py",
        "environment": "client",
        "entrypoints": {
            "client": ["com.example.selfcheck.SelfCheckClientMod"],
        },
        "mixins": ["selfcheck.mixins.json"],
    }
    mixins_json = {
        "required": True,
        "package": "com.example.selfcheck.mixin",
        "compatibilityLevel": "JAVA_21",
        "client": [
            "FovModifierMixin",
            "MinecraftTickInjectMixin",
            "FoodDuckMixin",
            "KeyBoolAccessorMixin",
            "DebugEntriesInvokerMixin",
            "Lightmap263Mixin",
            "DebugHud263Mixin",
            "DisconnectWildcardMixin",
            "OptionsSaveMixin",
        ],
        "injectors": {"defaultRequire": 1},
    }

    jar_buf = io.BytesIO()
    with zipfile.ZipFile(jar_buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("fabric.mod.json", json.dumps(fabric_mod_json, indent=2))
        zf.writestr("selfcheck.mixins.json", json.dumps(mixins_json, indent=2))
        zf.writestr("assets/selfcheck_mod/lang/en_us.json", '{"selfcheck.title":"SelfCheck"}')
        for path, raw in classes.items():
            zf.writestr(path, raw)
    return jar_buf.getvalue(), parsed


def build_java25_regression_jar() -> tuple:
    """Build a Java 25 (classfile major 69) Multi-Release Fabric JAR exercising modern bytecode & reflection."""
    classes = {}

    # 1. ColorEnum (Java 25 enum)
    ce_cls = "com/example/j25/ColorEnum"
    ce = JvmClassBuilder(ce_cls, super_class="java/lang/Enum",
                         access_flags=JvmClassBuilder.ACC_PUBLIC | JvmClassBuilder.ACC_FINAL | JvmClassBuilder.ACC_SUPER | JvmClassBuilder.ACC_ENUM,
                         major=69)
    ce.add_field(ce.ACC_PUBLIC | ce.ACC_STATIC | ce.ACC_FINAL | ce.ACC_ENUM, "RED", f"L{ce_cls};")
    ce.add_field(ce.ACC_PUBLIC | ce.ACC_STATIC | ce.ACC_FINAL | ce.ACC_ENUM, "BLUE", f"L{ce_cls};")
    ce.add_field(ce.ACC_PRIVATE | ce.ACC_STATIC | ce.ACC_FINAL | ce.ACC_SYNTHETIC, "$VALUES", f"[L{ce_cls};")
    ce_init = CodeBuilder(ce)
    ce_init.emit(0x2A, 0x2B, 0x1C)  # aload_0, aload_1, iload_2
    ce_init.invokespecial("java/lang/Enum", "<init>", "(Ljava/lang/String;I)V")
    ce_init.emit(0xB1)
    ce.add_method(ce.ACC_PRIVATE, "<init>", "(Ljava/lang/String;I)V", ce_init, max_stack=4, max_locals=3)
    ce_clinit = CodeBuilder(ce)
    ce_clinit.new_obj(ce_cls); ce_clinit.emit(0x59); ce_clinit.ldc(ce.cp_string("RED")); ce_clinit.emit(0x03)
    ce_clinit.invokespecial(ce_cls, "<init>", "(Ljava/lang/String;I)V")
    ce_clinit.putstatic(ce_cls, "RED", f"L{ce_cls};")
    ce_clinit.new_obj(ce_cls); ce_clinit.emit(0x59); ce_clinit.ldc(ce.cp_string("BLUE")); ce_clinit.emit(0x04)
    ce_clinit.invokespecial(ce_cls, "<init>", "(Ljava/lang/String;I)V")
    ce_clinit.putstatic(ce_cls, "BLUE", f"L{ce_cls};")
    ce_clinit.emit(0x05, 0xBD); ce_clinit.u2(ce.cp_class(ce_cls))  # iconst_2; anewarray ColorEnum
    ce_clinit.emit(0x59, 0x03); ce_clinit.getstatic(ce_cls, "RED", f"L{ce_cls};"); ce_clinit.emit(0x53)
    ce_clinit.emit(0x59, 0x04); ce_clinit.getstatic(ce_cls, "BLUE", f"L{ce_cls};"); ce_clinit.emit(0x53)
    ce_clinit.putstatic(ce_cls, "$VALUES", f"[L{ce_cls};")
    ce_clinit.emit(0xB1)
    ce.add_method(ce.ACC_STATIC, "<clinit>", "()V", ce_clinit, max_stack=5, max_locals=1)
    ce_vals = CodeBuilder(ce)
    ce_vals.getstatic(ce_cls, "$VALUES", f"[L{ce_cls};")
    ce_vals.invokevirtual(f"[L{ce_cls};", "clone", "()Ljava/lang/Object;")
    ce_vals.checkcast(f"[L{ce_cls};")
    ce_vals.emit(0xB0)
    ce.add_method(ce.ACC_PUBLIC | ce.ACC_STATIC, "values", f"()[L{ce_cls};", ce_vals, max_stack=2, max_locals=0)
    classes[ce_cls + ".class"] = ce.to_bytes()

    # 2. Java25Record (Record + NestHost + ObjectMethods.bootstrap equals/hashCode/toString)
    rec_cls = "com/example/j25/Java25Record"
    rc = JvmClassBuilder(rec_cls, super_class="java/lang/Record",
                         access_flags=JvmClassBuilder.ACC_PUBLIC | JvmClassBuilder.ACC_FINAL | JvmClassBuilder.ACC_SUPER,
                         major=69)
    rc.add_field(rc.ACC_PRIVATE | rc.ACC_FINAL, "flag", "Z")
    rc.add_field(rc.ACC_PRIVATE | rc.ACC_FINAL, "score", "D")
    rc.add_field(rc.ACC_PRIVATE | rc.ACC_FINAL, "tag", "Ljava/lang/String;")
    rec_body = bytearray(struct.pack(">H", 3))
    for cname, cdesc in (("flag", "Z"), ("score", "D"), ("tag", "Ljava/lang/String;")):
        rec_body.extend(struct.pack(">HHH", rc.cp_utf8(cname), rc.cp_utf8(cdesc), 0))
    rc.add_class_attr("Record", bytes(rec_body))
    rc.add_class_attr("NestHost", struct.pack(">H", rc.cp_class("com/example/j25/Switch25Helper")))
    rc_init = CodeBuilder(rc)
    rc_init.emit(0x2A); rc_init.invokespecial("java/lang/Record", "<init>", "()V")
    rc_init.emit(0x2A, 0x1B); rc_init.putfield(rec_cls, "flag", "Z")
    rc_init.emit(0x2A, 0x28); rc_init.putfield(rec_cls, "score", "D")
    rc_init.emit(0x2A, 0x19, 0x04); rc_init.putfield(rec_cls, "tag", "Ljava/lang/String;")
    rc_init.emit(0xB1)
    rc.add_method(rc.ACC_PUBLIC, "<init>", "(ZDLjava/lang/String;)V", rc_init, max_stack=4, max_locals=5)
    om_bsm_ref = rc.cp_methodref(
        "java/lang/runtime/ObjectMethods", "bootstrap",
        "(Ljava/lang/invoke/MethodHandles$Lookup;Ljava/lang/String;Ljava/lang/invoke/TypeDescriptor;"
        "Ljava/lang/Class;Ljava/lang/String;[Ljava/lang/invoke/MethodHandle;)Ljava/lang/Object;"
    )
    om_bsm = rc.add_bootstrap_method(
        rc.cp_method_handle(rc.REF_invokeStatic, om_bsm_ref),
        [
            rc.cp_class(rec_cls),
            rc.cp_string("flag;score;tag"),
            rc.cp_method_handle(rc.REF_getField, rc.cp_fieldref(rec_cls, "flag", "Z")),
            rc.cp_method_handle(rc.REF_getField, rc.cp_fieldref(rec_cls, "score", "D")),
            rc.cp_method_handle(rc.REF_getField, rc.cp_fieldref(rec_cls, "tag", "Ljava/lang/String;")),
        ]
    )
    rc_eq = CodeBuilder(rc)
    rc_eq.emit(0x2A, 0x2B)
    rc_eq.invokedynamic(om_bsm, "equals", f"(L{rec_cls};Ljava/lang/Object;)Z")
    rc_eq.emit(0xAC)
    rc.add_method(rc.ACC_PUBLIC, "equals", "(Ljava/lang/Object;)Z", rc_eq, max_stack=2, max_locals=2)
    rc_hc = CodeBuilder(rc)
    rc_hc.emit(0x2A)
    rc_hc.invokedynamic(om_bsm, "hashCode", f"(L{rec_cls};)I")
    rc_hc.emit(0xAC)
    rc.add_method(rc.ACC_PUBLIC, "hashCode", "()I", rc_hc, max_stack=2, max_locals=1)
    rc_ts = CodeBuilder(rc)
    rc_ts.emit(0x2A)
    rc_ts.invokedynamic(om_bsm, "toString", f"(L{rec_cls};)Ljava/lang/String;")
    rc_ts.emit(0xB0)
    rc.add_method(rc.ACC_PUBLIC, "toString", "()Ljava/lang/String;", rc_ts, max_stack=2, max_locals=1)
    classes[rec_cls + ".class"] = rc.to_bytes()

    # 3. SealedShape (PermittedSubclasses + default interface method) + AbstractShape + SealedCircle + SealedSquare
    sh_cls = "com/example/j25/SealedShape"
    ab_cls = "com/example/j25/AbstractShape"
    ci_cls = "com/example/j25/SealedCircle"
    sq_cls = "com/example/j25/SealedSquare"
    sh = JvmClassBuilder(sh_cls, access_flags=JvmClassBuilder.ACC_PUBLIC | JvmClassBuilder.ACC_INTERFACE | JvmClassBuilder.ACC_ABSTRACT, major=69)
    sh.add_class_attr("PermittedSubclasses", struct.pack(">HHH", 2, sh.cp_class(ci_cls), sh.cp_class(sq_cls)))
    sh_def = CodeBuilder(sh)
    sh_def.emit(0x10, 42, 0xAC)  # bipush 42; ireturn
    sh.add_method(sh.ACC_PUBLIC, "defaultArea", "()I", sh_def, max_stack=1, max_locals=1)
    classes[sh_cls + ".class"] = sh.to_bytes()

    ab = JvmClassBuilder(ab_cls, interfaces=[sh_cls], access_flags=JvmClassBuilder.ACC_PUBLIC | JvmClassBuilder.ACC_ABSTRACT | JvmClassBuilder.ACC_SUPER, major=69)
    ab.add_default_init()
    classes[ab_cls + ".class"] = ab.to_bytes()

    ci = JvmClassBuilder(ci_cls, super_class=ab_cls, access_flags=JvmClassBuilder.ACC_PUBLIC | JvmClassBuilder.ACC_FINAL | JvmClassBuilder.ACC_SUPER, major=69)
    ci.add_default_init(ab_cls)
    ci_sup = CodeBuilder(ci)
    ci_sup.emit(0x2A)
    ci_sup.invokespecial(ab_cls, "defaultArea", "()I")  # JVMS 6.5 default interface method via superclass invokespecial
    ci_sup.emit(0xAC)
    ci.add_method(ci.ACC_PUBLIC, "superDefaultArea", "()I", ci_sup, max_stack=2, max_locals=1)
    classes[ci_cls + ".class"] = ci.to_bytes()

    sq = JvmClassBuilder(sq_cls, super_class=ab_cls, access_flags=JvmClassBuilder.ACC_PUBLIC | JvmClassBuilder.ACC_FINAL | JvmClassBuilder.ACC_SUPER, major=69)
    sq.add_default_init(ab_cls)
    classes[sq_cls + ".class"] = sq.to_bytes()

    # 4. GenericPacket<T extends GenericPacket<T>> & SyncPacket implements GenericPacket<SyncPacket> + lambda reflection + checkcast stub
    gp_cls = "com/example/j25/GenericPacket"
    sp_cls = "com/example/j25/SyncPacket"
    gp = JvmClassBuilder(gp_cls, access_flags=JvmClassBuilder.ACC_PUBLIC | JvmClassBuilder.ACC_INTERFACE | JvmClassBuilder.ACC_ABSTRACT, major=69)
    gp.set_signature(f"<T:L{gp_cls}<TT;>;>Ljava/lang/Object;")
    classes[gp_cls + ".class"] = gp.to_bytes()

    sp = JvmClassBuilder(sp_cls, interfaces=[gp_cls], major=69)
    sp.set_signature(f"Ljava/lang/Object;L{gp_cls}<L{sp_cls};>;")
    sp.add_field(sp.ACC_PUBLIC, "names", "Ljava/util/List;", signature="Ljava/util/List<Ljava/lang/String;>;")
    sp.add_default_init()
    sp_h = CodeBuilder(sp); sp_h.emit(0xB1)
    sp.add_method(sp.ACC_PUBLIC | sp.ACC_STATIC, "handlePacket", f"(L{sp_cls};)V", sp_h, max_stack=1, max_locals=1)
    lmf_ref = sp.cp_methodref(
        "java/lang/invoke/LambdaMetafactory", "metafactory",
        "(Ljava/lang/invoke/MethodHandles$Lookup;Ljava/lang/String;Ljava/lang/invoke/MethodType;"
        "Ljava/lang/invoke/MethodType;Ljava/lang/invoke/MethodHandle;Ljava/lang/invoke/MethodType;)Ljava/lang/invoke/CallSite;"
    )
    sp_lbm = sp.add_bootstrap_method(
        sp.cp_method_handle(sp.REF_invokeStatic, lmf_ref),
        [
            sp.cp_method_type("(Ljava/lang/Object;)V"),
            sp.cp_method_handle(sp.REF_invokeStatic, sp.cp_methodref(sp_cls, "handlePacket", f"(L{sp_cls};)V")),
            sp.cp_method_type(f"(L{sp_cls};)V"),
        ]
    )
    sp_ml = CodeBuilder(sp)
    sp_ml.invokedynamic(sp_lbm, "accept", "()Ljava/util/function/Consumer;")
    sp_ml.emit(0xB0)
    sp.add_method(sp.ACC_PUBLIC | sp.ACC_STATIC, "makeListener", "()Ljava/util/function/Consumer;", sp_ml, max_stack=2, max_locals=0)
    sp_csq = CodeBuilder(sp); sp_csq.emit(0x2A); sp_csq.checkcast(sq_cls); sp_csq.emit(0xB0)
    sp.add_method(sp.ACC_PUBLIC | sp.ACC_STATIC, "castToSquare", f"(Ljava/lang/Object;)L{sq_cls};", sp_csq, max_stack=1, max_locals=1)
    sp_cst = CodeBuilder(sp); sp_cst.emit(0x2A); sp_cst.checkcast("com/example/j25/MissingStubIface"); sp_cst.emit(0xB0)
    sp.add_method(sp.ACC_PUBLIC | sp.ACC_STATIC, "castToStubIface", "(Ljava/lang/Object;)Lcom/example/j25/MissingStubIface;", sp_cst, max_stack=1, max_locals=1)
    classes[sp_cls + ".class"] = sp.to_bytes()

    sub_stub_cls = "com/example/j25/SubOfUnknownStub"
    ss = JvmClassBuilder(sub_stub_cls, super_class="com/example/j25/MissingStubBase", major=69)
    ss.add_default_init("com/example/j25/MissingStubBase")
    classes[sub_stub_cls + ".class"] = ss.to_bytes()

    # 5. Switch25Helper (SwitchBootstraps.typeSwitch w/ String, Integer, Class, CONSTANT_Dynamic EnumDesc + enumSwitch + NestMembers + IC test)
    sw_cls = "com/example/j25/Switch25Helper"
    sw = JvmClassBuilder(sw_cls, major=69)
    sw.add_class_attr("NestMembers", struct.pack(">HH", 1, sw.cp_class(rec_cls)))
    sw.add_default_init()
    cb_invoke_ref = sw.cp_methodref(
        "java/lang/invoke/ConstantBootstraps", "invoke",
        "(Ljava/lang/invoke/MethodHandles$Lookup;Ljava/lang/String;Ljava/lang/Class;Ljava/lang/invoke/MethodHandle;[Ljava/lang/Object;)Ljava/lang/Object;"
    )
    cb_invoke_mh = sw.cp_method_handle(sw.REF_invokeStatic, cb_invoke_ref)
    cd_of_ref = sw.cp_iface_methodref("java/lang/constant/ClassDesc", "ofDescriptor", "(Ljava/lang/String;)Ljava/lang/constant/ClassDesc;")
    cd_bsm = sw.add_bootstrap_method(cb_invoke_mh, [sw.cp_method_handle(sw.REF_invokeStatic, cd_of_ref), sw.cp_string(f"L{ce_cls};")])
    cd_condy = sw.cp_dynamic(cd_bsm, "_", "Ljava/lang/constant/ClassDesc;")
    ed_of_ref = sw.cp_methodref("java/lang/Enum$EnumDesc", "of", "(Ljava/lang/constant/ClassDesc;Ljava/lang/String;)Ljava/lang/Enum$EnumDesc;")
    ed_bsm = sw.add_bootstrap_method(cb_invoke_mh, [sw.cp_method_handle(sw.REF_invokeStatic, ed_of_ref), cd_condy, sw.cp_string("RED")])
    ed_condy = sw.cp_dynamic(ed_bsm, "_", "Ljava/lang/Enum$EnumDesc;")
    ts_ref = sw.cp_methodref(
        "java/lang/runtime/SwitchBootstraps", "typeSwitch",
        "(Ljava/lang/invoke/MethodHandles$Lookup;Ljava/lang/String;Ljava/lang/invoke/MethodType;[Ljava/lang/Object;)Ljava/lang/invoke/CallSite;"
    )
    ts_bsm = sw.add_bootstrap_method(
        sw.cp_method_handle(sw.REF_invokeStatic, ts_ref),
        [sw.cp_string("alpha"), sw.cp_int(42), sw.cp_class(ci_cls), sw.cp_class(sq_cls), ed_condy]
    )
    sw_cl = CodeBuilder(sw)
    sw_cl.emit(0x2A, 0x03)  # aload_0, iconst_0
    sw_cl.invokedynamic(ts_bsm, "typeSwitch", "(Ljava/lang/Object;I)I")
    sw_cl.emit(0xAC)
    sw.add_method(sw.ACC_PUBLIC | sw.ACC_STATIC, "classify", "(Ljava/lang/Object;)I", sw_cl, max_stack=2, max_locals=1)

    es_ref = sw.cp_methodref(
        "java/lang/runtime/SwitchBootstraps", "enumSwitch",
        "(Ljava/lang/invoke/MethodHandles$Lookup;Ljava/lang/String;Ljava/lang/invoke/MethodType;[Ljava/lang/Object;)Ljava/lang/invoke/CallSite;"
    )
    es_bsm = sw.add_bootstrap_method(
        sw.cp_method_handle(sw.REF_invokeStatic, es_ref),
        [sw.cp_string("RED"), sw.cp_string("BLUE")]
    )
    sw_en = CodeBuilder(sw)
    sw_en.emit(0x2A, 0x03)
    sw_en.invokedynamic(es_bsm, "enumSwitch", f"(L{ce_cls};I)I")
    sw_en.emit(0xAC)
    sw.add_method(sw.ACC_PUBLIC | sw.ACC_STATIC, "switchEnum", f"(L{ce_cls};)I", sw_en, max_stack=2, max_locals=1)

    sw_add = CodeBuilder(sw); sw_add.emit(0x1A, 0x1B, 0x60, 0xAC)  # iload_0; iload_1; iadd; ireturn
    sw.add_method(sw.ACC_PUBLIC | sw.ACC_STATIC, "addTwo", "(II)I", sw_add, max_stack=2, max_locals=2)
    sw_call = CodeBuilder(sw); sw_call.emit(0x1A, 0x1B); sw_call.invokestatic(sw_cls, "addTwo", "(II)I"); sw_call.emit(0xAC)
    sw.add_method(sw.ACC_PUBLIC | sw.ACC_STATIC, "callAddTwo", "(II)I", sw_call, max_stack=2, max_locals=2)
    classes[sw_cls + ".class"] = sw.to_bytes()

    # 6. Multi-Release JAR class (base returns 8, META-INF/versions/21 returns 21)
    mr_cls = "com/example/j25/MrVersion"
    mr8 = JvmClassBuilder(mr_cls, major=65)
    mr8_m = CodeBuilder(mr8); mr8_m.emit(0x10, 8, 0xAC)
    mr8.add_method(mr8.ACC_PUBLIC | mr8.ACC_STATIC, "getVersion", "()I", mr8_m, max_stack=1, max_locals=0)
    mr21 = JvmClassBuilder(mr_cls, major=69)
    mr21_m = CodeBuilder(mr21); mr21_m.emit(0x10, 21, 0xAC)
    mr21.add_method(mr21.ACC_PUBLIC | mr21.ACC_STATIC, "getVersion", "()I", mr21_m, max_stack=1, max_locals=0)
    mr8_bytes = mr8.to_bytes()
    mr21_bytes = mr21.to_bytes()

    parsed = []
    for path, raw in classes.items():
        parsed.append(verify_classfile_binary(raw, path[:-6]))
    parsed.append(verify_classfile_binary(mr8_bytes, mr_cls))
    parsed.append(verify_classfile_binary(mr21_bytes, mr_cls))

    fmj = {
        "schemaVersion": 1,
        "id": "java25_reg",
        "version": "1.0.0",
        "name": "Java 25 Translator Regression Fixture",
    }
    jar_buf = io.BytesIO()
    with zipfile.ZipFile(jar_buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("fabric.mod.json", json.dumps(fmj))
        zf.writestr("assets/java25_reg/lang/en_us.json", '{"java25_reg.ok":"yes"}')
        zf.writestr("assets/java25_reg/textures/icon.png", b"\x89PNG\r\n\x1a\n" + b"\x00" * 32)
        for path, raw in classes.items():
            zf.writestr(path, raw)
        zf.writestr(mr_cls + ".class", mr8_bytes)
        zf.writestr("META-INF/versions/21/" + mr_cls + ".class", mr21_bytes)
    return jar_buf.getvalue(), parsed

def build_mixin_087_extras_jar() -> tuple:
    """Build a synthetic Java 21 Fabric JAR exercising Mixin 0.8.7 + MixinExtras 0.5.0 end-to-end."""
    classes = {}

    # 1. Target class: com/example/mx/CalcTarget
    tgt_cls = "com/example/mx/CalcTarget"
    tgt = JvmClassBuilder(tgt_cls)
    tgt.add_field(tgt.ACC_PUBLIC | tgt.ACC_STATIC, "sideEffectHits", "I")
    tgt.add_default_init()
    # int helper(int v) { return v * 2; }
    c_h = CodeBuilder(tgt)
    c_h.emit(0x1B, 0x05, 0x68, 0xAC)  # iload_1; iconst_2; imul; ireturn
    tgt.add_method(tgt.ACC_PUBLIC, "helper", "(I)I", c_h, max_stack=2, max_locals=2)
    # void sideEffect(int v) { sideEffectHits += v; }
    c_se = CodeBuilder(tgt)
    c_se.getstatic(tgt_cls, "sideEffectHits", "I")
    c_se.emit(0x1B, 0x60)  # iload_1; iadd
    c_se.putstatic(tgt_cls, "sideEffectHits", "I")
    c_se.emit(0xB1)
    tgt.add_method(tgt.ACC_PUBLIC, "sideEffect", "(I)V", c_se, max_stack=2, max_locals=2)
    # int compute(int x) { return this.helper(x) + 10; }
    c_cmp = CodeBuilder(tgt)
    c_cmp.emit(0x2A, 0x1B)  # aload_0; iload_1
    c_cmp.invokevirtual(tgt_cls, "helper", "(I)I")
    c_cmp.emit(0x10, 10, 0x60, 0xAC)  # bipush 10; iadd; ireturn
    tgt.add_method(tgt.ACC_PUBLIC, "compute", "(I)I", c_cmp, max_stack=3, max_locals=2)
    # int gated(int x) { this.sideEffect(x); return x; }
    c_gt = CodeBuilder(tgt)
    c_gt.emit(0x2A, 0x1B)
    c_gt.invokevirtual(tgt_cls, "sideEffect", "(I)V")
    c_gt.emit(0x1B, 0xAC)
    tgt.add_method(tgt.ACC_PUBLIC, "gated", "(I)I", c_gt, max_stack=2, max_locals=2)
    # int constantMath(int x) { return x + 7; }
    c_cm = CodeBuilder(tgt)
    c_cm.emit(0x1B, 0x10, 7, 0x60, 0xAC)  # iload_1; bipush 7; iadd; ireturn
    tgt.add_method(tgt.ACC_PUBLIC, "constantMath", "(I)I", c_cm, max_stack=2, max_locals=2)
    classes[tgt_cls + ".class"] = tgt.to_bytes()

    # 2. Interface to attach via @Implements: com/example/mx/TaggedApi
    api_cls = "com/example/mx/TaggedApi"
    api = JvmClassBuilder(api_cls, access_flags=JvmClassBuilder.ACC_PUBLIC | JvmClassBuilder.ACC_INTERFACE | JvmClassBuilder.ACC_ABSTRACT)
    api.add_method(api.ACC_PUBLIC | api.ACC_ABSTRACT, "getTag", "()I", None)
    classes[api_cls + ".class"] = api.to_bytes()

    # 3. IMixinConfigPlugin: com/example/mx/TestPlugin
    plg_cls = "com/example/mx/TestPlugin"
    plg = JvmClassBuilder(plg_cls, interfaces=["org/spongepowered/asm/mixin/extensibility/IMixinConfigPlugin"])
    plg.add_field(plg.ACC_PUBLIC | plg.ACC_STATIC, "onLoadPkg", "Ljava/lang/String;")
    plg.add_default_init()
    c_ol = CodeBuilder(plg)
    c_ol.emit(0x2B)  # aload_1
    c_ol.putstatic(plg_cls, "onLoadPkg", "Ljava/lang/String;")
    c_ol.emit(0xB1)
    plg.add_method(plg.ACC_PUBLIC, "onLoad", "(Ljava/lang/String;)V", c_ol, max_stack=2, max_locals=2)
    # boolean shouldApplyMixin(String target, String mixin) { return !mixin.endsWith("BlockedMixin"); }
    c_sa = CodeBuilder(plg)
    c_sa.emit(0x2C)  # aload_2
    c_sa.ldc(plg.cp_string("BlockedMixin"))
    c_sa.invokevirtual("java/lang/String", "endsWith", "(Ljava/lang/String;)Z")
    c_sa.branch(0x99, "allow_mx")  # ifeq allow_mx
    c_sa.emit(0x03, 0xAC)  # iconst_0; ireturn
    c_sa.label("allow_mx")
    c_sa.emit(0x04, 0xAC)  # iconst_1; ireturn
    plg.add_method(plg.ACC_PUBLIC, "shouldApplyMixin", "(Ljava/lang/String;Ljava/lang/String;)Z", c_sa, max_stack=3, max_locals=3)
    classes[plg_cls + ".class"] = plg.to_bytes()

    # 4. Main Mixin class: com/example/mx/mixin/CalcMixin
    mx_cls = "com/example/mx/mixin/CalcMixin"
    mx = JvmClassBuilder(mx_cls)
    mx.add_field(mx.ACC_PUBLIC | mx.ACC_STATIC, "headHits", "I")
    mx.add_default_init()
    mx.add_class_annotation("Lorg/spongepowered/asm/mixin/Mixin;", [
        ("value", ("[", [("c", f"L{tgt_cls};")]))
    ])
    mx.add_class_annotation("Lorg/spongepowered/asm/mixin/Implements;", [
        ("value", ("[", [("@", ("Lorg/spongepowered/asm/mixin/Interface;", [
            ("iface", ("c", f"L{api_cls};")),
            ("prefix", ("s", "mx$"))
        ]))]))
    ])
    # @Inject(method = "compute", at = @At("HEAD"))
    c_inj = CodeBuilder(mx)
    c_inj.getstatic(mx_cls, "headHits", "I")
    c_inj.emit(0x04, 0x60)
    c_inj.putstatic(mx_cls, "headHits", "I")
    c_inj.emit(0xB1)
    mx.add_method(mx.ACC_PRIVATE, "onComputeHead", "(ILorg/spongepowered/asm/mixin/injection/callback/CallbackInfoReturnable;)V", c_inj,
                  max_stack=2, max_locals=3, annotations=[
        ("Lorg/spongepowered/asm/mixin/injection/Inject;", [
            ("method", ("[", [("s", "compute")])),
            ("at", ("[", [("@", ("Lorg/spongepowered/asm/mixin/injection/At;", [("value", ("s", "HEAD"))]))]))
        ])
    ])
    # @WrapOperation(method = "compute", at = @At(value = "INVOKE", target = "Lcom/example/mx/CalcTarget;helper(I)I"))
    # int wrapHelper(CalcTarget instance, int v, Operation<Integer> orig) { return orig.call(new Object[]{instance, Integer.valueOf(v)}).intValue() + 1; }
    c_wo = CodeBuilder(mx)
    c_wo.emit(0x2D)  # aload_3 (Operation)
    c_wo.emit(0x05)  # iconst_2
    c_wo.anewarray("java/lang/Object")
    c_wo.emit(0x59, 0x03, 0x2B, 0x53)  # dup; iconst_0; aload_1; aastore
    c_wo.emit(0x59, 0x04, 0x1C)        # dup; iconst_1; iload_2
    c_wo.invokestatic("java/lang/Integer", "valueOf", "(I)Ljava/lang/Integer;")
    c_wo.emit(0x53)                    # aastore
    c_wo.invokeinterface("com/llamalad7/mixinextras/injector/wrapoperation/Operation", "call", "([Ljava/lang/Object;)Ljava/lang/Object;", 2)
    c_wo.checkcast("java/lang/Integer")
    c_wo.invokevirtual("java/lang/Integer", "intValue", "()I")
    c_wo.emit(0x04, 0x60, 0xAC)  # iconst_1; iadd; ireturn
    mx.add_method(mx.ACC_PRIVATE, "wrapHelper", f"(L{tgt_cls};ILcom/llamalad7/mixinextras/injector/wrapoperation/Operation;)I", c_wo,
                  max_stack=6, max_locals=4, annotations=[
        ("Lcom/llamalad7/mixinextras/injector/wrapoperation/WrapOperation;", [
            ("method", ("[", [("s", "compute")])),
            ("at", ("[", [("@", ("Lorg/spongepowered/asm/mixin/injection/At;", [
                ("value", ("s", "INVOKE")),
                ("target", ("s", f"L{tgt_cls};helper(I)I"))
            ]))]))
        ])
    ])
    # @ModifyReturnValue(method = "compute", at = @At("RETURN")) -> original * 3
    c_mrv = CodeBuilder(mx)
    c_mrv.emit(0x1B, 0x06, 0x68, 0xAC)  # iload_1; iconst_3; imul; ireturn
    mx.add_method(mx.ACC_PRIVATE, "tripleCompute", "(I)I", c_mrv, max_stack=2, max_locals=2, annotations=[
        ("Lcom/llamalad7/mixinextras/injector/ModifyReturnValue;", [
            ("method", ("[", [("s", "compute")])),
            ("at", ("[", [("@", ("Lorg/spongepowered/asm/mixin/injection/At;", [("value", ("s", "RETURN"))]))]))
        ])
    ])
    # @ModifyConstant(method = "constantMath", constant = @Constant(intValue = 7)) -> 100
    c_mc = CodeBuilder(mx)
    c_mc.emit(0x10, 100, 0xAC)  # bipush 100; ireturn
    mx.add_method(mx.ACC_PRIVATE, "replaceConst", "(I)I", c_mc, max_stack=2, max_locals=2, annotations=[
        ("Lorg/spongepowered/asm/mixin/injection/ModifyConstant;", [
            ("method", ("[", [("s", "constantMath")])),
            ("constant", ("[", [("@", ("Lorg/spongepowered/asm/mixin/injection/Constant;", [("intValue", ("I", 7))]))]))
        ])
    ])
    # @WrapWithCondition(method = "gated", at = @At(value = "INVOKE", target = "Lcom/example/mx/CalcTarget;sideEffect(I)V")) -> false
    c_wwc = CodeBuilder(mx)
    c_wwc.emit(0x03, 0xAC)  # iconst_0; ireturn
    mx.add_method(mx.ACC_PRIVATE, "blockSideEffect", f"(L{tgt_cls};I)Z", c_wwc, max_stack=2, max_locals=3, annotations=[
        ("Lcom/llamalad7/mixinextras/injector/v2/WrapWithCondition;", [
            ("method", ("[", [("s", "gated")])),
            ("at", ("[", [("@", ("Lorg/spongepowered/asm/mixin/injection/At;", [
                ("value", ("s", "INVOKE")),
                ("target", ("s", f"L{tgt_cls};sideEffect(I)V"))
            ]))]))
        ])
    ])
    # @Implements prefixed method: public int mx$getTag() { return 777; }
    c_tag = CodeBuilder(mx)
    c_tag.ldc(mx.cp_int(777))
    c_tag.emit(0xAC)
    mx.add_method(mx.ACC_PUBLIC, "mx$getTag", "()I", c_tag, max_stack=2, max_locals=1)
    classes[mx_cls + ".class"] = mx.to_bytes()

    # 5. BlockedMixin (rejected by TestPlugin.shouldApplyMixin)
    blk_cls = "com/example/mx/mixin/BlockedMixin"
    blk = JvmClassBuilder(blk_cls)
    blk.add_field(blk.ACC_PUBLIC | blk.ACC_STATIC, "blockedHits", "I")
    blk.add_default_init()
    blk.add_class_annotation("Lorg/spongepowered/asm/mixin/Mixin;", [
        ("value", ("[", [("c", f"L{tgt_cls};")]))
    ])
    c_bh = CodeBuilder(blk)
    c_bh.getstatic(blk_cls, "blockedHits", "I")
    c_bh.emit(0x04, 0x60)
    c_bh.putstatic(blk_cls, "blockedHits", "I")
    c_bh.emit(0xB1)
    blk.add_method(blk.ACC_PRIVATE, "neverRun", "(ILorg/spongepowered/asm/mixin/injection/callback/CallbackInfoReturnable;)V", c_bh,
                   max_stack=2, max_locals=3, annotations=[
        ("Lorg/spongepowered/asm/mixin/injection/Inject;", [
            ("method", ("[", [("s", "compute")])),
            ("at", ("[", [("@", ("Lorg/spongepowered/asm/mixin/injection/At;", [("value", ("s", "HEAD"))]))]))
        ])
    ])
    classes[blk_cls + ".class"] = blk.to_bytes()

    # 6. PseudoMixin (@Pseudo targeting non-existent mod class — must skip with 0 unsupported)
    ps_cls = "com/example/mx/mixin/PseudoMissingMixin"
    ps = JvmClassBuilder(ps_cls)
    ps.add_default_init()
    ps.add_class_annotation("Lorg/spongepowered/asm/mixin/Pseudo;", [])
    ps.add_class_annotation("Lorg/spongepowered/asm/mixin/Mixin;", [
        ("targets", ("[", [("s", "com.nonexistent.AbsentOptionalMod")]))
    ])
    c_ps = CodeBuilder(ps); c_ps.emit(0xB1)
    ps.add_method(ps.ACC_PRIVATE, "onAbsent", "(Lorg/spongepowered/asm/mixin/injection/callback/CallbackInfo;)V", c_ps,
                  max_stack=1, max_locals=2, annotations=[
        ("Lorg/spongepowered/asm/mixin/injection/Inject;", [
            ("method", ("[", [("s", "run")])),
            ("at", ("[", [("@", ("Lorg/spongepowered/asm/mixin/injection/At;", [("value", ("s", "HEAD"))]))]))
        ])
    ])
    classes[ps_cls + ".class"] = ps.to_bytes()

    # 7. RestrictedMixin (@Restriction requiring absent mod — must skip with 0 unsupported)
    rs_cls = "com/example/mx/mixin/RestrictedMixin"
    rs = JvmClassBuilder(rs_cls)
    rs.add_default_init()
    rs.add_class_annotation("Lme/fallenbreath/conditionalmixin/api/annotation/Restriction;", [
        ("require", ("[", [("@", ("Lme/fallenbreath/conditionalmixin/api/annotation/Condition;", [
            ("value", ("s", "definitely_absent_mod_xyz"))
        ]))]))
    ])
    rs.add_class_annotation("Lorg/spongepowered/asm/mixin/Mixin;", [
        ("value", ("[", [("c", f"L{tgt_cls};")]))
    ])
    c_rs = CodeBuilder(rs); c_rs.emit(0xB1)
    rs.add_method(rs.ACC_PRIVATE, "onRestricted", "(Lorg/spongepowered/asm/mixin/injection/callback/CallbackInfo;)V", c_rs,
                  max_stack=1, max_locals=2, annotations=[
        ("Lorg/spongepowered/asm/mixin/injection/Inject;", [
            ("method", ("[", [("s", "compute")])),
            ("at", ("[", [("@", ("Lorg/spongepowered/asm/mixin/injection/At;", [("value", ("s", "HEAD"))]))]))
        ])
    ])
    classes[rs_cls + ".class"] = rs.to_bytes()

    parsed = [verify_classfile_binary(raw, path[:-6]) for path, raw in classes.items()]
    fmj = {
        "schemaVersion": 1,
        "id": "mixin_full_test",
        "version": "1.0.0",
        "name": "Mixin 0.8.7 & MixinExtras 0.5.0 Test Fixture",
        "mixins": ["mixin_full.mixins.json"],
    }
    mcfg = {
        "required": True,
        "package": "com.example.mx.mixin",
        "plugin": "com.example.mx.TestPlugin",
        "mixins": ["CalcMixin", "BlockedMixin", "PseudoMissingMixin", "RestrictedMixin"],
    }
    jar_buf = io.BytesIO()
    with zipfile.ZipFile(jar_buf, "w", compression=zipfile.ZIP_DEFLATED) as zf:
        zf.writestr("fabric.mod.json", json.dumps(fmj))
        zf.writestr("mixin_full.mixins.json", json.dumps(mcfg))
        for path, raw in classes.items():
            zf.writestr(path, raw)
    return jar_buf.getvalue(), parsed

def check_wiring_and_packaging() -> list:
    report = []

    idx_a = (WASM_GC_DIR / "index.html").read_bytes()
    idx_b_path = JS_WASM_GC_DIR / "index.html"
    if idx_b_path.is_file():
        idx_b = idx_b_path.read_bytes()
        assert idx_a == idx_b, "target_teavm_263/wasm-gc/index.html and javascript-wasm-gc/index.html differ!"
        sync_note = "synced"
    else:
        sync_note = "template"
    idx_text = idx_a.decode("utf-8")

    t_tag = f'<script src="{TRANSLATOR_FILE}"></script>'
    b_tag = f'<script src="{BRIDGE_FILE}"></script>'
    t_pos = idx_text.find(t_tag)
    b_pos = idx_text.find(b_tag)
    if t_pos < 0:
        t_pos = idx_text.find(f'"{TRANSLATOR_FILE}"')
    if b_pos < 0:
        b_pos = idx_text.find(f'"{BRIDGE_FILE}"')
    assert t_pos >= 0, f"index.html missing {TRANSLATOR_FILE}"
    assert b_pos >= 0, f"index.html missing {BRIDGE_FILE}"
    assert t_pos < b_pos, (
        f"index.html must load {TRANSLATOR_FILE} before {BRIDGE_FILE}"
    )
    assert idx_text.index(f'<script src="{SHELL_FILE}"></script>') < t_pos, (
        f"index.html should load {SHELL_FILE} before {TRANSLATOR_FILE}"
    )
    report.append(f"index.html {sync_note} ({len(idx_a)} bytes) with ordered translator+bridge loading")

    sys.path.insert(0, str(SCRIPTS_DIR))
    import stage_site  # noqa: E402
    assert TRANSLATOR_FILE in stage_site.PAGE_FILES, "stage_site.PAGE_FILES missing translator"
    assert BRIDGE_FILE in stage_site.PAGE_FILES, "stage_site.PAGE_FILES missing bridge"
    staged_names = set(stage_site.PAGE_FILES) | {
        "minecraft_blobstore.js", "boot-logo.png", "favicon.png",
        "wasm-gc/classes263.wasm-runtime.js",
    }
    for ref in re.findall(r'(?:src|href)="([^":?#]+)"', idx_text):
        assert ref in staged_names, f"index.html references '{ref}' which stage_site.py does not stage"
    for needle in ('id="boot"', "__minecraftInstallWebStore"):
        assert needle in idx_text, f"stage_site.py needle missing from index.html: {needle}"
    report.append("stage_site.py PAGE_FILES + all index.html src/href references verified")

    import make_offline  # noqa: E402
    offline_scripts = list(make_offline.PAGE_SCRIPTS) + [fname for _, fname in getattr(make_offline, "PACKED_SCRIPTS", ())]
    assert TRANSLATOR_FILE in offline_scripts, "make_offline scripts missing translator"
    assert BRIDGE_FILE in offline_scripts, "make_offline scripts missing bridge"
    assert offline_scripts.index(TRANSLATOR_FILE) < offline_scripts.index(BRIDGE_FILE), (
        "make_offline scripts must order translator before bridge"
    )
    for needle in ("floatfloat(", "_frag_output_00", "classes263.wasm-runtime.js", "minecraft-web-mesh.js",
                   TRANSLATOR_FILE, BRIDGE_FILE):
        assert needle in idx_text, f"make_offline.py needle missing from index.html: {needle}"
    report.append(
        f"make_offline.py PAGE_SCRIPTS ({len(make_offline.PAGE_SCRIPTS)} inline) + "
        f"PACKED_SCRIPTS ({len(getattr(make_offline, 'PACKED_SCRIPTS', ()))} compressed) + index needles verified"
    )

    return report

def check_css_and_java_mod_sources() -> list:
    report = []

    css_path = WASM_GC_DIR / CSS_FILE
    assert css_path.is_file(), f"Missing {css_path}"
    css_src = css_path.read_text(encoding="utf-8")
    assert "</style" not in css_src.lower(), f"{CSS_FILE} contains forbidden '</style'"
    assert "]]>" not in css_src, f"{CSS_FILE} contains forbidden ']]>'"
    for selector in ("#eagler-drop-overlay", "#eagler-mod-build-toast", "#eagler-mod-hud-canvas"):
        assert selector in css_src, f"{CSS_FILE} missing Minecraft mod UI selector: {selector}"
    report.append(f"{CSS_FILE}: offline-safe with drop overlay, build toast, and HUD canvas rules")

    for jname in ("ModJarInspector.java", "WebMods.java", "ModsScreen.java"):
        jp = MODS_JAVA_DIR / jname
        assert jp.is_file(), f"Missing {jp}"

    wm_src = (MODS_JAVA_DIR / "WebMods.java").read_text(encoding="utf-8")
    if "Camera.webFovModifier" in wm_src:
        cam_patch = (REPO / "patches" / "port263" / "net" / "minecraft" / "client" / "Camera.json").read_text(encoding="utf-8")
        assert "webFovModifier" in cam_patch, "WebMods.java references Camera.webFovModifier without Camera.json patch"
    for patch_rel, hooks in (
        ("net/minecraft/client/Minecraft.json", ("webClientTickHook",)),
        ("net/minecraft/client/KeyboardHandler.json", ("webKeyHook",)),
        ("net/minecraft/client/MouseHandler.json", ("webMouseButtonHook", "webMouseScrollHook", "webTurnSensitivityHook", "webMouseGrabHook", "webMouseReleaseHook")),
        ("net/minecraft/client/Options.json", ("webOptionsSaveHook", "webOptionsLoadHook")),
        ("net/minecraft/client/Camera.json", ("webFovModifier", "webCameraUpdateHook")),
        ("net/minecraft/client/gui/Gui.json", ("webScreenChangeHook",)),
        ("net/minecraft/client/renderer/GameRenderer.json", ("webFrameStartHook", "webFrameEndHook", "webWorldRenderStartHook", "webWorldRenderEndHook")),
        ("net/minecraft/client/renderer/extract/LevelExtractor.json", ("webLevelExtractHook",)),
        ("net/minecraft/client/multiplayer/ClientPacketListener.json", ("webChatSendHook", "webChatReceiveHook", "webGameEventHook", "webChunkLoadHook")),
        ("net/minecraft/client/multiplayer/MultiPlayerGameMode.json", ("webBlockUseHook", "webBlockBreakHook", "webEntityInteractHook", "webItemUseHook")),
        ("net/minecraft/client/gui/GuiGraphicsExtractor.json", ("webTooltipHook",)),
    ):
        p_txt = (REPO / "patches" / "port263" / patch_rel).read_text(encoding="utf-8")
        for hk in hooks:
            assert hk in wm_src and hk in p_txt, f"Missing {hk} in WebMods.java or patches/port263/{patch_rel}"
    for sub_patch in (
        "patches/port263/net/minecraft/client/gui/components/SubtitleOverlay.json",
        "patches/port263/net/minecraft/client/sounds/SoundEngine.json",
        "patches/port263/net/minecraft/client/sounds/SoundManager.json",
    ):
        assert (REPO / sub_patch).is_file(), f"Missing subtitle/sound patch {sub_patch}"
    assert "WebLifecycleMsg.safePackName" not in wm_src, "WebMods.java must not call package-private WebLifecycleMsg.safePackName"
    assert not re.search(r"</script", wm_src, re.I), "WebMods.java contains forbidden '</script'"
    assert "<!--" not in wm_src, "WebMods.java contains forbidden '<!--'"
    assert "]]>" not in wm_src, "WebMods.java contains forbidden ']]>'"

    # Extract every @JSBody script string from WebMods.java and check ES5 + zero statement-position IIFEs + XHTML safety
    jsbody_blocks = []
    for m in re.finditer(r"@JSBody\s*\((.*?)\)\s*private\s+static\s+native", wm_src, re.S):
        ann = m.group(1)
        sm = re.search(r"script\s*=\s*(.*)", ann, re.S)
        assert sm, "Malformed @JSBody annotation in WebMods.java"
        literals = re.findall(r'"((?:[^"\\]|\\.)*)"', sm.group(1))
        decoded = ""
        for lit in literals:
            decoded += json.loads('"' + lit + '"')
        jsbody_blocks.append(decoded)
        assert not re.search(r"(?:^|[;{}])\s*\(\s*function\s*\(", decoded), (
            f"Statement-position IIFE in WebMods.java @JSBody: {decoded[:120]}"
        )
        assert not re.search(r"\b(?:const|let)\s+[A-Za-z_$]", decoded), (
            f"Non-ES5 const/let in WebMods.java @JSBody: {decoded[:120]}"
        )
        assert "Object.assign(" not in decoded, f"Non-ES5 Object.assign in WebMods.java @JSBody: {decoded[:120]}"
        assert ".innerHTML" not in decoded, f"XHTML-unsafe .innerHTML in WebMods.java @JSBody: {decoded[:120]}"
        assert "=>" not in decoded, f"Non-ES5 arrow function in WebMods.java @JSBody: {decoded[:120]}"
        assert "`" not in decoded, f"Non-ES5 template literal in WebMods.java @JSBody: {decoded[:120]}"
    assert len(jsbody_blocks) >= 25, f"Expected >=25 @JSBody methods in WebMods.java, got {len(jsbody_blocks)}"

    engine = find_native_js_engine()
    if engine is not None:
        kind, bin_path = engine
        check_js = (
            "var bodies = " + json.dumps(jsbody_blocks) + ";\n"
            "for (var i = 0; i < bodies.length; i++) { new Function(bodies[i]); }\n"
            "console.log('JSBODY_ES5_OK:' + bodies.length);\n"
        )
        with tempfile.NamedTemporaryFile("w", suffix=".js", encoding="utf-8", delete=False) as tf:
            tf.write(check_js)
            tf_path = tf.name
        try:
            cmd = [bin_path, "--std", tf_path] if kind == "qjs" else (
                [bin_path, "run", tf_path] if kind == "deno" else [bin_path, tf_path]
            )
            proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=15)
            assert proc.returncode == 0 and f"JSBODY_ES5_OK:{len(jsbody_blocks)}" in proc.stdout, (
                f"WebMods.java @JSBody syntax check failed:\n{proc.stdout}"
            )
        finally:
            try:
                os.unlink(tf_path)
            except OSError:
                pass
    report.append(
        f"Java mod sources verified (ModJarInspector, WebMods with {len(jsbody_blocks)} ES5 @JSBody blocks, ModsScreen)"
    )
    return report

def check_js_files_and_offline_dry_run(skip_sync_check: bool = False) -> list:
    report = []
    for fname in (TRANSLATOR_FILE, BRIDGE_FILE):
        p_a = WASM_GC_DIR / fname
        p_b = JS_WASM_GC_DIR / fname
        assert p_a.is_file(), f"Missing {p_a}"
        ba = p_a.read_bytes()
        if not skip_sync_check and p_b.is_file():
            bb = p_b.read_bytes()
            assert ba == bb, f"{fname} differs between wasm-gc/ and javascript-wasm-gc/"
            sync_label = "synced"
        else:
            sync_label = "template"
        src = ba.decode("utf-8")
        res = check_js_syntax_and_safety(src, fname)
        assert not res["issues"], "JS issues:\n  " + "\n  ".join(res["issues"])
        report.append(
            f"{fname}: {sync_label} ({res['bytes']} bytes, {res['lines']} lines), HTML/XML-safe, delimiters balanced"
        )

    t_src = (WASM_GC_DIR / TRANSLATOR_FILE).read_text(encoding="utf-8")
    b_src = (WASM_GC_DIR / BRIDGE_FILE).read_text(encoding="utf-8")
    for sym in ("EaglerJvmTranslator", "MinecraftWebJvmTranslator", "unzipJar", "parseClass",
                "createRuntime", "getSharedRuntime", "loadJar", "unloadMod", "getModReport",
                "listTranslatedMods", "dispatchHook", "hasHook"):
        assert sym in t_src, f"{TRANSLATOR_FILE} missing locked API symbol: {sym}"
    for sym in ("EaglerJvmBridge", "MinecraftWebJvmBridge", "install", "attachMixins", "renderHudOverlay"):
        assert sym in b_src, f"{BRIDGE_FILE} missing locked API symbol: {sym}"

    sys.path.insert(0, str(SCRIPTS_DIR))
    import make_offline  # noqa: E402
    import minecraft_xz  # noqa: E402
    packed_map = dict(getattr(make_offline, "PACKED_SCRIPTS", ()))
    assert packed_map.get("js_translator") == TRANSLATOR_FILE, "make_offline.PACKED_SCRIPTS missing translator"
    assert packed_map.get("js_bridge") == BRIDGE_FILE, "make_offline.PACKED_SCRIPTS missing bridge"
    if (JS_WASM_GC_DIR / "boot-logo.png").is_file():
        parts = make_offline.page_parts()
    else:
        mesh_src = (WASM_GC_DIR / "minecraft-web-mesh.js").read_text(encoding="utf-8")
        mesh_src = mesh_src.replace(
            make_offline.MESH_WORKER_SPAWN,
            'new Worker(window.__minecraftWebMeshWorkerUrl || new URL("minecraft-web-mesh-worker.js", location.href))',
        )
        scripts = [
            ("minecraft_xz_loader.js", (SCRIPTS_DIR / "minecraft_xz_loader.js").read_text(encoding="utf-8")),
            ("minecraft_blobstore.js", (SCRIPTS_DIR / "minecraft_blobstore.js").read_text(encoding="utf-8")),
            ("minecraft-web-net.js", (WASM_GC_DIR / "minecraft-web-net.js").read_text(encoding="utf-8")),
            ("minecraft-web-shell.js", (WASM_GC_DIR / "minecraft-web-shell.js").read_text(encoding="utf-8")),
            ("minecraft-web-touch.js", (WASM_GC_DIR / "minecraft-web-touch.js").read_text(encoding="utf-8")),
            ("minecraft-web-mesh.js", mesh_src),
        ]
        parts = {
            "css": (WASM_GC_DIR / CSS_FILE).read_text(encoding="utf-8"),
            "scripts": scripts,
            "logo": "data:image/png;base64,iVBORw0KGgo=",
            "icon": "data:image/png;base64,iVBORw0KGgo=",
        }

    dummy_wasm_packed, _, _ = minecraft_xz.container({"wasm": b"\x00asm\x01\x00\x00\x00"}, preset=0, extreme=False)
    dummy_rest_packed, _, _ = minecraft_xz.container({
        "js_translator": t_src.encode("utf-8"),
        "js_bridge": b_src.encode("utf-8"),
        "js_mesh_worker": (WASM_GC_DIR / "minecraft-web-mesh-worker.js").read_text(encoding="utf-8").encode("utf-8"),
        "js_simd_kernels": (WASM_GC_DIR / "minecraft-web-simd-kernels.js").read_text(encoding="utf-8").encode("utf-8"),
    }, preset=0, extreme=False)
    dummy_archive = {
        "version": "26.3-selfcheck",
        "meta": {"wasmSha256": "0" * 64},
        "wasm_packed": dummy_wasm_packed,
        "rest_packed": dummy_rest_packed,
        "loader": "QUFB",
    }
    for fmt in make_offline.FORMATS:
        doc = make_offline.render(fmt, parts, dummy_archive, "silent")
        expected_enc = "b122" if fmt == "html" else "xutf"
        assert f'id="p-wasm" data-enc="{expected_enc}"' in doc, f"Offline {fmt} missing p-wasm ({expected_enc})"
        assert f'id="p-rest" data-enc="{expected_enc}"' in doc, f"Offline {fmt} missing p-rest ({expected_enc})"
        assert "js_translator" in doc and "js_bridge" in doc, f"Offline {fmt} BOOT missing packed script eval"
        rest_body, rest_enc = make_offline._extract_script_payload_with_enc(doc, "p-rest")
        assert rest_enc == expected_enc
        unpacked_rest = minecraft_xz.unpack_container(make_offline._decode_payload_text(rest_body, rest_enc))
        assert b"EaglerJvmTranslator" in unpacked_rest["js_translator"] and b"EaglerJvmBridge" in unpacked_rest["js_bridge"], (
            f"Offline {fmt} packed rest archive missing translator/bridge code"
        )
        assert "#eagler-drop-overlay" in doc and "#eagler-mod-build-toast" in doc and "#eagler-mod-hud-canvas" in doc, (
            f"Offline {fmt} output missing Minecraft mod UI CSS rules"
        )
        if fmt != "html":
            parser = xml.parsers.expat.ParserCreate()
            parser.Parse(doc.encode("utf-8"), True)
    report.append("make_offline.py dry-run passed across all 4 formats (html/b122, xhtml/xml/svg/xutf + packed scripts + expat XML check)")
    return report

def is_native_linux_binary(path: str) -> bool:
    """Strictly reject Windows /mnt/* paths and .exe binaries on Linux/WSL."""
    if not path:
        return False
    low = path.lower()
    if low.endswith(".exe") or low.endswith(".cmd") or low.endswith(".bat"):
        return False
    real = os.path.realpath(path)
    if real.startswith("/mnt/") or path.startswith("/mnt/"):
        return False
    if not os.path.isfile(real) or not os.access(real, os.X_OK):
        return False
    try:
        with open(real, "rb") as f:
            hdr = f.read(4)
        return hdr == b"\x7fELF" or hdr[:2] == b"#!"
    except OSError:
        return False

def find_native_js_engine():
    """Return (kind, path) for an available native JS runtime on the current OS, or None."""
    candidates = [
        ("node", "node"),
        ("node", "nodejs"),
        ("bun", "bun"),
        ("deno", "deno"),
        ("qjs", "qjs"),
        ("d8", "d8"),
        ("gjs", "gjs"),
        ("jsc", "jsc"),
    ]
    if sys.platform == "win32":
        for kind, name in candidates:
            found = shutil.which(name)
            if found and os.path.isfile(found):
                return (kind, found)
        return None
    linux_path = os.pathsep.join(
        p for p in os.environ.get("PATH", "").split(os.pathsep)
        if p and not p.startswith("/mnt/")
    )
    for kind, name in candidates:
        found = shutil.which(name, path=linux_path)
        if found and is_native_linux_binary(found):
            return (kind, found)
    for extra in ("/usr/bin/qjs", "/usr/local/bin/qjs", "/root/brel/qjs"):
        if is_native_linux_binary(extra):
            return ("qjs", extra)
    return None

def build_live_js_harness(translator_path: Path, bridge_path: Path, jar_bytes: bytes, engine_kind: str,
                          j25_jar_bytes: bytes = None) -> str:
    """Build a self-contained JS test harness runnable under qjs, node, bun, deno, d8, etc."""
    jar_b64 = base64.b64encode(jar_bytes).decode("ascii")
    if j25_jar_bytes is None:
        j25_jar_bytes, _ = build_java25_regression_jar()
    j25_b64 = base64.b64encode(j25_jar_bytes).decode("ascii")
    mx_jar_bytes, _ = build_mixin_087_extras_jar()
    mx_b64 = base64.b64encode(mx_jar_bytes).decode("ascii")
    t_path_js = json.dumps(str(translator_path))
    b_path_js = json.dumps(str(bridge_path))
    return f"""
// Auto-generated live verification harness for minecraft-web-jvm-translator.js + minecraft-web-jvm-bridge.js
(function () {{
  "use strict";
  var g = typeof globalThis !== "undefined" ? globalThis : this;
  if (typeof g.window === "undefined") g.window = g;
  if (typeof g.self === "undefined") g.self = g;
  if (typeof g.console === "undefined") {{
    g.console = {{
      log: function () {{ if (typeof print === "function") print(Array.prototype.join.call(arguments, " ")); }},
      info: function () {{ if (typeof print === "function") print(Array.prototype.join.call(arguments, " ")); }},
      warn: function () {{ if (typeof print === "function") print("WARN: " + Array.prototype.join.call(arguments, " ")); }},
      error: function () {{ if (typeof print === "function") print("ERROR: " + Array.prototype.join.call(arguments, " ")); }},
      debug: function () {{}}
    }};
  }}
  if (typeof g.performance === "undefined") {{
    var t0 = Date.now();
    g.performance = {{ now: function () {{ return Date.now() - t0; }} }};
  }}
  if (typeof g.TextDecoder === "undefined") {{
    g.TextDecoder = function () {{}};
    g.TextDecoder.prototype.decode = function (bytes) {{
      if (!bytes) return "";
      var u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes.buffer || bytes, bytes.byteOffset || 0, bytes.byteLength || bytes.length || 0);
      var out = "", i = 0, n = u8.length;
      while (i < n) {{
        var b0 = u8[i++];
        if (b0 < 0x80) {{ out += String.fromCharCode(b0); }}
        else if ((b0 & 0xE0) === 0xC0 && i < n) {{
          out += String.fromCharCode(((b0 & 0x1F) << 6) | (u8[i++] & 0x3F));
        }} else if ((b0 & 0xF0) === 0xE0 && i + 1 < n) {{
          out += String.fromCharCode(((b0 & 0x0F) << 12) | ((u8[i++] & 0x3F) << 6) | (u8[i++] & 0x3F));
        }} else if ((b0 & 0xF8) === 0xF0 && i + 2 < n) {{
          var cp = (((b0 & 0x07) << 18) | ((u8[i++] & 0x3F) << 12) | ((u8[i++] & 0x3F) << 6) | (u8[i++] & 0x3F)) - 0x10000;
          out += String.fromCharCode(0xD800 + (cp >> 10), 0xDC00 + (cp & 0x3FF));
        }}
      }}
      return out;
    }};
  }}
  if (typeof g.TextEncoder === "undefined") {{
    g.TextEncoder = function () {{}};
    g.TextEncoder.prototype.encode = function (str) {{
      var arr = [];
      for (var i = 0; i < str.length; i++) {{
        var c = str.charCodeAt(i);
        if (c < 0x80) arr.push(c);
        else if (c < 0x800) arr.push(0xC0 | (c >> 6), 0x80 | (c & 0x3F));
        else arr.push(0xE0 | (c >> 12), 0x80 | ((c >> 6) & 0x3F), 0x80 | (c & 0x3F));
      }}
      return new Uint8Array(arr);
    }};
  }}
  if (typeof g.atob === "undefined") {{
    var B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    g.atob = function (s) {{
      s = String(s).replace(/=+$/, "");
      var out = "";
      for (var i = 0; i < s.length; i += 4) {{
        var a = B64.indexOf(s[i]), b = B64.indexOf(s[i+1]);
        var c = i + 2 < s.length ? B64.indexOf(s[i+2]) : -1;
        var d = i + 3 < s.length ? B64.indexOf(s[i+3]) : -1;
        out += String.fromCharCode((a << 2) | (b >> 4));
        if (c >= 0) out += String.fromCharCode(((b & 15) << 4) | (c >> 2));
        if (d >= 0) out += String.fromCharCode(((c & 3) << 6) | d);
      }}
      return out;
    }};
  }}

  var winListeners = {{}};
  g.addEventListener = function (type, fn) {{
    if (!winListeners[type]) winListeners[type] = [];
    winListeners[type].push(fn);
  }};
  g.removeEventListener = function () {{}};
  function fireWinEvent(type, ev) {{
    var list = winListeners[type] || [];
    for (var i = 0; i < list.length; i++) list[i](ev);
  }}

  var drawnTexts = [];
  function makeMockCanvas(id) {{
    var ctx2d = {{
      fillStyle: "#ffffff",
      font: "10px monospace",
      textBaseline: "top",
      imageSmoothingEnabled: false,
      save: function () {{}},
      restore: function () {{}},
      scale: function () {{}},
      translate: function () {{}},
      clearRect: function () {{}},
      fillRect: function () {{}},
      fillText: function (txt, x, y) {{ drawnTexts.push({{ text: String(txt), x: x, y: y }}); }},
      measureText: function (txt) {{ return {{ width: String(txt).length * 6 }}; }},
      createLinearGradient: function () {{ return {{ addColorStop: function () {{}} }}; }}
    }};
    return {{
      id: id || "",
      width: 854, height: 480, clientWidth: 854, clientHeight: 480, style: {{}},
      getContext: function () {{ return ctx2d; }},
      getBoundingClientRect: function () {{ return {{ left: 0, top: 0, width: 854, height: 480 }}; }}
    }};
  }}

  var domById = {{ game_frame: makeMockCanvas("game_frame") }};
  g.devicePixelRatio = 1;
  g.innerWidth = 854;
  g.innerHeight = 480;
  g.document = {{
    body: {{
      appendChild: function (el) {{ if (el && el.id) domById[el.id] = el; return el; }},
      removeChild: function (el) {{ if (el && el.id && domById[el.id] === el) delete domById[el.id]; }},
      contains: function (el) {{ return !!(el && el.id && domById[el.id] === el); }}
    }},
    getElementById: function (id) {{ return domById[id] || null; }},
    createElement: function () {{ return makeMockCanvas(""); }},
    addEventListener: function () {{}}
  }};

  var tickHandlers = [];
  var frameHandlers = [];
  var currentFov = 70;
  var currentGamma = 0.5;
  var mockState = {{
    frameSeq: 1, inWorld: true, tick: 1, fov: 70, gamma: 0.5, renderDistance: 8, fps: 60,
    player: {{
      name: "SelfCheckPlayer", x: 123.5, y: 64.0, z: -42.25,
      vx: 0, vy: 0, vz: 0, yaw: 90.0, pitch: 0.0,
      health: 18.5, maxHealth: 20.0, food: 20, armor: 0,
      onGround: true, sprinting: false, crouching: false
    }},
    world: {{
      dimension: "minecraft:overworld", gameTime: 1200, clockTime: 6000,
      raining: false, thundering: false
    }}
  }};
  g.EaglerMods = {{
    _liveState: mockState,
    getState: function () {{ return mockState; }},
    getFov: function () {{ return currentFov; }},
    setFov: function (v) {{ currentFov = v; mockState.fov = v; }},
    getGamma: function () {{ return currentGamma; }},
    setGamma: function (v) {{ currentGamma = v; mockState.gamma = v; }},
    onTick: function (fn) {{ tickHandlers.push(fn); }},
    onFrame: function (fn) {{ frameHandlers.push(fn); }},
    onScreenChange: function () {{}},
    onWorldJoin: function () {{}},
    onWorldLeave: function () {{}},
    chat: function () {{}},
    actionBar: function () {{}},
    sendChat: function () {{}}
  }};

  function readFileUtf8(p) {{
    if (typeof std !== "undefined" && typeof std.loadFile === "function") return std.loadFile(p);
    if (typeof require === "function") return require("fs").readFileSync(p, "utf8");
    if (typeof Deno !== "undefined") return Deno.readTextFileSync(p);
    if (typeof read === "function") return read(p);
    throw new Error("No file reader available in JS host");
  }}

  (0, eval)(readFileUtf8({t_path_js}));
  (0, eval)(readFileUtf8({b_path_js}));

  var passed = [];
  var failed = [];
  function check(name, cond, detail) {{
    if (cond) {{
      passed.push(name);
      console.log("  [PASS] " + name + (detail ? " (" + detail + ")" : ""));
    }} else {{
      failed.push(name + ": " + detail);
      console.log("  [FAIL] " + name + ": " + detail);
    }}
  }}

  var T = g.EaglerJvmTranslator;
  var B = g.EaglerJvmBridge;
  check("globals_present",
    !!(T && typeof T.loadJar === "function" && B && typeof B.install === "function" &&
       typeof B.attachMixins === "function" && typeof B.renderHudOverlay === "function" &&
       g.MinecraftWebJvmTranslator === T && g.MinecraftWebJvmBridge === B),
    "EaglerJvmTranslator/MinecraftWebJvmTranslator + EaglerJvmBridge/MinecraftWebJvmBridge");

  var binStr = g.atob({json.dumps(jar_b64)});
  var jarBytes = new Uint8Array(binStr.length);
  for (var i = 0; i < binStr.length; i++) jarBytes[i] = binStr.charCodeAt(i);

  var report = T.loadJar("selfcheck_mod.jar", jarBytes);
  check("deflate_jar_load",
    !!(report && report.ok && report.classesLoaded === 12 && report.entrypointsRun.length === 1 && report.errors.length === 0),
    "classes=" + (report && report.classesLoaded) + " eps=" + JSON.stringify(report && report.entrypointsRun) + " errs=" + JSON.stringify(report && report.errors));

  var rt = T.getSharedRuntime();
  var modCls = "com/example/selfcheck/SelfCheckClientMod";

  check("onInitializeClient_loop",
    Boolean(rt.getStatic(modCls, "initialized")) === true && rt.getStatic(modCls, "loopSum") === 55,
    "loopSum=" + rt.getStatic(modCls, "loopSum"));

  var longVal = rt.getStatic(modCls, "longResult");
  check("bigint_64bit_longs",
    longVal === 2469135780146n || String(longVal) === "2469135780146",
    "longResult=" + typeof longVal + ":" + String(longVal));

  check("try_catch_basic",
    rt.getStatic(modCls, "catchResult") === 42,
    "catchResult=" + rt.getStatic(modCls, "catchResult"));

  check("invokedynamic_string_concat",
    String(rt.getStatic(modCls, "concatResult")) === "Mod=selfcheck_mod sum=55",
    "concatResult=" + JSON.stringify(rt.getStatic(modCls, "concatResult")));

  var gsonJson = rt.getStatic(modCls, "gsonJson");
  check("gson_toJson_and_JsonParser",
    typeof gsonJson === "string" && gsonJson.indexOf("turbo-zoom") >= 0 &&
    String(rt.getStatic(modCls, "gsonParserLabel")) === "turbo-zoom",
    "gsonJson=" + gsonJson + " parsed=" + rt.getStatic(modCls, "gsonParserLabel"));

  // Test Gson.fromJson(json, ModConfig.class) POJO deserialization
  var pojoOk = false, pojoDetail = "";
  try {{
    var lbl = rt.invokeStatic(modCls, "testGsonPojo", "(Ljava/lang/String;)Ljava/lang/String;", [gsonJson]);
    pojoOk = String(lbl) === "turbo-zoom";
    pojoDetail = "label=" + JSON.stringify(lbl);
  }} catch (e) {{
    pojoDetail = (e && (e.__cls || e.message)) ? ((e.__cls || "") + " " + (e.detailMessage || e.message || "")) : String(e);
  }}
  check("gson_pojo_fromJson", pojoOk, pojoDetail);

  // Test try/catch exit safety (exception thrown AFTER a try/catch must NOT re-enter catch handler)
  var exitSafeOk = false, exitSafeDetail = "";
  var origWrap = rt.wrapException;
  var wrapHits = 0;
  rt.wrapException = function (ex) {{
    if (++wrapHits > 10) {{
      var loopErr = new Error("Stale epc catch-handler infinite loop detected (>10 catches)");
      loopErr.__jvmStepLimit = true;
      throw loopErr;
    }}
    return origWrap.call(this, ex);
  }};
  try {{
    rt.invokeStatic(modCls, "testTryCatchExitSafety", "()V", []);
    exitSafeDetail = "did not throw IllegalStateException";
  }} catch (e) {{
    var isStepLimit = !!(e && e.__jvmStepLimit);
    var clsName = (e && (e.__cls || e.__class)) || "";
    exitSafeOk = !isStepLimit && clsName === "java/lang/IllegalStateException";
    exitSafeDetail = isStepLimit ? "stale epc after try/catch caused infinite catch re-entry (" + wrapHits + " catches)" : (clsName || String(e));
  }} finally {{
    rt.wrapException = origWrap;
  }}
  check("try_catch_exit_safety", exitSafeOk, exitSafeDetail);

  var zk = rt.getStatic(modCls, "zoomKey");
  check("keybinding_helper_register", !!(zk && zk._keyCode === 67), "keyCode=" + (zk && zk._keyCode));

  // Fire KeyC keydown + live EaglerMods tick + HUD frame
  fireWinEvent("keydown", {{ code: "KeyC", key: "c", keyCode: 67, repeat: false }});
  for (var ti = 0; ti < tickHandlers.length; ti++) tickHandlers[ti](mockState, 1);

  check("client_tick_lambda",
    rt.getStatic(modCls, "tickCount") === 1,
    "tickCount=" + rt.getStatic(modCls, "tickCount"));
  check("minecraft_and_localplayer",
    rt.getStatic(modCls, "lastPlayerX") === 123.5 && Math.abs(rt.getStatic(modCls, "lastPlayerHealth") - 18.5) < 0.01,
    "x=" + rt.getStatic(modCls, "lastPlayerX") + " health=" + rt.getStatic(modCls, "lastPlayerHealth"));
  check("keymapping_isDown",
    rt.getStatic(modCls, "keyPressedCount") === 1 && B.isKeyDown(67) === true,
    "keyPressedCount=" + rt.getStatic(modCls, "keyPressedCount"));

  if (frameHandlers.length > 0) {{
    for (var fi = 0; fi < frameHandlers.length; fi++) frameHandlers[fi]({{ frame: 1 }});
  }} else {{
    B.renderHudOverlay({{ rt: rt, tickDelta: 0.5 }});
  }}
  var hudDrawn = drawnTexts.some(function (d) {{ return d.text.indexOf("Mod=HUD sum=1") >= 0; }});
  check("hud_render_lambda_and_drawString",
    rt.getStatic(modCls, "hudCount") >= 1 && hudDrawn,
    "hudCount=" + rt.getStatic(modCls, "hudCount") + " texts=" + JSON.stringify(drawnTexts.map(function (d) {{ return d.text; }})));

  // Check @Mixin @ModifyReturnValue FOV modifier (70 * 0.5 = 35)
  check("mixin_report_count",
    report.mixinsAttached >= 2,
    "report.mixinsAttached=" + report.mixinsAttached);
  check("mixin_fov_modifier",
    currentFov === 35,
    "currentFov=" + currentFov + " (expected 35)");
  var injHits = rt.getStatic("com/example/selfcheck/mixin/MinecraftTickInjectMixin", "injectHits");
  check("mixin_minecraft_tick_inject",
    injHits >= 1,
    "injectHits=" + injHits);

  // Regression: Object.clone() preserves JS arrays (Enum.values() / switch(enum))
  var srcArr = ["A", "B", "C"];
  srcArr.__cls = "[Ljava/lang/String;";
  srcArr.__elemType = "java/lang/String";
  var clonedArr = rt.invokeVirtual(srcArr, "clone", "()Ljava/lang/Object;", []);
  check("array_clone_preserves_length_and_cls",
    Array.isArray(clonedArr) && clonedArr.length === 3 && clonedArr[1] === "B" && clonedArr.__cls === "[Ljava/lang/String;" && clonedArr !== srcArr,
    "len=" + (clonedArr && clonedArr.length) + " cls=" + (clonedArr && clonedArr.__cls));

  // Regression: List.toArray(T[]) preserves runtime component type
  var lst = rt.newInstance("java/util/ArrayList");
  rt.invokeVirtual(lst, "add", "(Ljava/lang/Object;)Z", ["x"]);
  rt.invokeVirtual(lst, "add", "(Ljava/lang/Object;)Z", ["y"]);
  var tmplArr = rt._newObjectArray("java/lang/String", 0);
  var outArr = rt.invokeInterface(lst, "java/util/List", "toArray", "([Ljava/lang/Object;)[Ljava/lang/Object;", [tmplArr]);
  check("list_toArray_preserves_component_type",
    Array.isArray(outArr) && outArr.length === 2 && outArr.__cls === "[Ljava/lang/String;" && outArr[0] === "x",
    "cls=" + (outArr && outArr.__cls) + " len=" + (outArr && outArr.length));

  // Regression: java.util.regex.Pattern / Matcher / asPredicate + ConcurrentHashMap.newKeySet + PriorityQueue + Stream.iterator
  var pat = rt.invokeStatic("java/util/regex/Pattern", "compile", "(Ljava/lang/String;)Ljava/util/regex/Pattern;", ["^[a-z]+_[0-9]+$"]);
  var pred = rt.invokeVirtual(pat, "asPredicate", "()Ljava/util/function/Predicate;", []);
  var pMatch = rt.invokeInterface(pred, "java/util/function/Predicate", "test", "(Ljava/lang/Object;)Z", ["abc_42"]);
  var pMiss = rt.invokeInterface(pred, "java/util/function/Predicate", "test", "(Ljava/lang/Object;)Z", ["NOPE"]);
  check("regex_pattern_asPredicate", !!pMatch && !pMiss, "match=" + pMatch + " miss=" + pMiss);

  var keySet = rt.invokeStatic("java/util/concurrent/ConcurrentHashMap", "newKeySet", "()Ljava/util/concurrent/ConcurrentHashMap$KeySetView;", []);
  rt.invokeInterface(keySet, "java/util/Set", "add", "(Ljava/lang/Object;)Z", ["k1"]);
  var pq = rt.newInstance("java/util/PriorityQueue");
  rt.invokeVirtual(pq, "add", "(Ljava/lang/Object;)Z", [3]);
  rt.invokeVirtual(pq, "add", "(Ljava/lang/Object;)Z", [1]);
  var pqPoll = rt.invokeVirtual(pq, "poll", "()Ljava/lang/Object;", []);
  var stObj = rt.invokeInterface(lst, "java/util/List", "stream", "()Ljava/util/stream/Stream;", []);
  var stIter = rt.invokeInterface(stObj, "java/util/stream/Stream", "iterator", "()Ljava/util/Iterator;", []);
  var stFirst = rt.invokeInterface(stIter, "java/util/Iterator", "next", "()Ljava/lang/Object;", []);
  check("stdlib_keyset_pq_stream_iterator",
    rt.invokeInterface(keySet, "java/util/Set", "contains", "(Ljava/lang/Object;)Z", ["k1"]) && pqPoll === 1 && stFirst === "x",
    "pqPoll=" + pqPoll + " stFirst=" + stFirst);

  // Regression: Guava Sets + DFU Pair + Codec/RecordBuilder + PackType + Minecraft.gameDirectory + BooleanUtils
  var gSet = rt.invokeStatic("com/google/common/collect/Sets", "newHashSet", "(Ljava/lang/Iterable;)Ljava/util/HashSet;", [lst]);
  var pair = rt.invokeStatic("com/mojang/datafixers/util/Pair", "of", "(Ljava/lang/Object;Ljava/lang/Object;)Lcom/mojang/datafixers/util/Pair;", ["left", "right"]);
  var idCodec = rt.getStatic("net/minecraft/resources/Identifier", "CODEC", "Lcom/mojang/serialization/Codec;");
  var jsonOps = rt.getStatic("com/mojang/serialization/JsonOps", "INSTANCE", "Lcom/mojang/serialization/JsonOps;");
  var rb = rt.invokeInterface(jsonOps, "com/mojang/serialization/DynamicOps", "mapBuilder", "()Lcom/mojang/serialization/RecordBuilder;", []);
  var built = rt.invokeInterface(rb, "com/mojang/serialization/RecordBuilder", "build", "(Ljava/lang/Object;)Lcom/mojang/serialization/DataResult;", [null]);
  var builtOpt = rt.invokeInterface(built, "com/mojang/serialization/DataResult", "result", "()Ljava/util/Optional;", []);
  var mcInst = rt.invokeStatic("net/minecraft/client/Minecraft", "getInstance", "()Lnet/minecraft/client/Minecraft;", []);
  var mcDir = rt.getField(mcInst, "net/minecraft/client/Minecraft", "gameDirectory", "Ljava/io/File;");
  var packRes = rt.getStatic("net/minecraft/server/packs/PackType", "CLIENT_RESOURCES", "Lnet/minecraft/server/packs/PackType;");
  var boolNullFalse = rt.invokeStatic("org/apache/commons/lang3/BooleanUtils", "isTrue", "(Ljava/lang/Boolean;)Z", [null]);
  check("guava_dfu_mc263_stdlib",
    rt.invokeInterface(gSet, "java/util/Set", "size", "()I", []) === 2 &&
    rt.invokeVirtual(pair, "getFirst", "()Ljava/lang/Object;", []) === "left" &&
    !!idCodec && !!rt.invokeVirtual(builtOpt, "isPresent", "()Z", []) &&
    !!mcDir && !!packRes && !boolNullFalse,
    "ok");

  // Regression: 26.3 Fabric API (KeyMappingHelper, ClientCommands, PayloadTypeRegistry, auto-synthesized Event fields)
  var ptrS2C = rt.invokeStatic("net/fabricmc/fabric/api/networking/v1/PayloadTypeRegistry", "clientboundPlay", "()Lnet/fabricmc/fabric/api/networking/v1/PayloadTypeRegistry;", []);
  var commonTagsEv = rt.getStatic("net/fabricmc/fabric/api/event/lifecycle/v1/CommonLifecycleEvents", "TAGS_LOADED", "Lnet/fabricmc/fabric/api/event/Event;");
  var synthEv = rt.getStatic("net/fabricmc/fabric/api/event/player/BlockEvents", "USE_ITEM_ON", "Lnet/fabricmc/fabric/api/event/Event;");
  check("fabric_263_api_and_synth_events",
    !!ptrS2C && !!commonTagsEv && !!synthEv,
    "ptr=" + !!ptrS2C + " tags=" + !!commonTagsEv + " synth=" + !!synthEv);

  // Regression: Boolean @Accessor (wrapJvmBoolFn), static @Invoker, and @Mixin duck-interface concrete method forwarding
  var downVal = rt.invokeInterface(zk, "com/example/selfcheck/mixin/KeyBoolAccessorMixin", "getSelfCheckDown", "()Z", []);
  var testId = rt.invokeStatic("net/minecraft/resources/Identifier", "fromNamespaceAndPath", "(Ljava/lang/String;Ljava/lang/String;)Lnet/minecraft/resources/Identifier;", ["selfcheck", "debug_line"]);
  var invRes = rt.invokeStatic("com/example/selfcheck/mixin/DebugEntriesInvokerMixin", "invokeRegister",
    "(Lnet/minecraft/resources/Identifier;Lnet/minecraft/client/gui/components/debug/DebugScreenEntry;)Lnet/minecraft/resources/Identifier;", [testId, null]);
  var playerObj = rt.getField(mcInst, "net/minecraft/client/Minecraft", "player", "Lnet/minecraft/client/player/LocalPlayer;");
  var foodObj = rt.invokeVirtual(playerObj, "getFoodData", "()Lnet/minecraft/world/food/FoodData;", []);
  var duckCastOk = rt.isInstanceOf(foodObj, "com/example/selfcheck/FoodDuck");
  var duckTag = rt.invokeInterface(foodObj, "com/example/selfcheck/FoodDuck", "getDuckTag", "()I", []);
  check("mixin_bool_accessor_static_invoker_duck_iface",
    downVal === 1 && invRes === testId && !!duckCastOk && duckTag === 77,
    "down=" + downVal + " invOk=" + (invRes === testId) + " duck=" + duckCastOk + " tag=" + duckTag);

  // Regression: MC 26.3 LightmapRenderStateExtractor.extract -> gammaModifier (+1.0f) & Camera.calculateFov target
  var gammaCtx = {{ value: 0.5, returnValue: undefined, cancelled: false }};
  T.dispatchHook("gammaModifier", gammaCtx);
  var gammaOut = typeof gammaCtx.returnValue === "number" ? gammaCtx.returnValue : gammaCtx.value;
  var camRes = B.attachMixins(rt, {{ id: "__cam263_test__", hooks: [], mixinsAttached: 0, mixinsUnsupported: 0 }}, [
    {{ package: "com.example.cam263", client: ["CamFovMixin"] }}
  ], new Map([["com/example/cam263/CamFovMixin", {{
    thisClass: "com/example/cam263/CamFovMixin",
    annotations: [{{ type: "Lorg/spongepowered/asm/mixin/Mixin;", values: {{ value: ["Lnet/minecraft/client/Camera;"] }} }}],
    methods: [{{
      name: "onCalcFov", desc: "(F)F", accessFlags: 1,
      annotations: [{{ type: "Lcom/llamalad7/mixinextras/injector/ModifyReturnValue;", values: {{ method: ["calculateFov"] }} }}]
    }}]
  }}]]));
  rt.unregisterMod("__cam263_test__");
  check("mc263_gamma_and_camera_calculateFov",
    Math.abs(gammaOut - 1.5) < 0.01 && camRes && camRes.mixinsAttached === 1 && camRes.mixinsUnsupported === 0,
    "gamma=" + gammaOut + " cam263=" + JSON.stringify(camRes));

  // Regression: DebugScreenOverlay.extractRenderState -> debugHudRender (gated by state.debugOverlay) + GuiGraphicsExtractor.text/centeredText/outline
  var dbgCls = "com/example/selfcheck/mixin/DebugHud263Mixin";
  var dbgHitsOff = rt.getStatic(dbgCls, "debugHits") | 0;
  mockState.debugOverlay = true;
  mockState.frameSeq++;
  B.renderHudOverlay({{ rt: rt, state: mockState, tickDelta: 0.5, guiWidth: 427, guiHeight: 240, guiScale: 2, inWorld: true }});
  var dbgHitsOn = rt.getStatic(dbgCls, "debugHits") | 0;
  var dbgTextDrawn = drawnTexts.some(function (d) {{ return d.text === "F3-26.3"; }});
  mockState.debugOverlay = false;
  var ggLive = rt.__bridgeCtx ? rt.__bridgeCtx.guiGraphicsSingleton : null;
  if (ggLive) {{
    rt.invokeVirtual(ggLive, "centeredText", "(Lnet/minecraft/client/gui/Font;Ljava/lang/String;III)V", [null, "CENTER-26.3", 100, 20, 0xFFFFFF]);
    rt.invokeVirtual(ggLive, "outline", "(IIIII)V", [0, 0, 20, 10, 0xFFFFFFFF]);
  }}
  check("mc263_debug_hud_gating_and_guigraphicsextractor",
    dbgHitsOff === 0 && dbgHitsOn >= 1 && dbgTextDrawn && !!ggLive,
    "off=" + dbgHitsOff + " on=" + dbgHitsOn + " text=" + dbgTextDrawn);

  // Regression: Minecraft.disconnect* wildcard -> worldLeave & Options.save -> optionsSave
  T.dispatchHook("worldLeave", {{}});
  T.dispatchHook("optionsSave", {{}});
  var discHits = rt.getStatic("com/example/selfcheck/mixin/DisconnectWildcardMixin", "disconnectHits") | 0;
  var saveHits = rt.getStatic("com/example/selfcheck/mixin/OptionsSaveMixin", "saveHits") | 0;
  check("mc263_wildcard_disconnect_and_options_save",
    discHits === 1 && saveHits === 1,
    "disconnectHits=" + discHits + " saveHits=" + saveHits);

  // Regression: ClientLifecycleEvents.CLIENT_STARTED drain + Bridge.dispatchChatSend/Receive/MouseButton/MouseScroll/MouseTurn/Tooltip
  var startedCount = 0;
  var clEv = rt.getStatic("net/fabricmc/fabric/api/client/event/lifecycle/v1/ClientLifecycleEvents", "CLIENT_STARTED", "Lnet/fabricmc/fabric/api/event/Event;");
  rt.invokeInterface(clEv, "net/fabricmc/fabric/api/event/Event", "register", "(Ljava/lang/Object;)V", [function () {{ startedCount++; }}]);
  B.drainClientStarted();
  B.drainClientStarted();
  var allowChatEv = rt.getStatic("net/fabricmc/fabric/api/client/message/v1/ClientSendMessageEvents", "ALLOW_CHAT", "Lnet/fabricmc/fabric/api/event/Event;");
  rt.invokeInterface(allowChatEv, "net/fabricmc/fabric/api/event/Event", "register", "(Ljava/lang/Object;)V", [function (msg) {{ return String(msg) !== "blocked"; }}]);
  var allowRcvEv = rt.getStatic("net/fabricmc/fabric/api/client/message/v1/ClientReceiveMessageEvents", "ALLOW_GAME", "Lnet/fabricmc/fabric/api/event/Event;");
  rt.invokeInterface(allowRcvEv, "net/fabricmc/fabric/api/event/Event", "register", "(Ljava/lang/Object;)V", [function (comp) {{ return String(comp && comp._text != null ? comp._text : comp) !== "spam"; }}]);
  var preAtkEv = rt.getStatic("net/fabricmc/fabric/api/event/client/player/ClientPreAttackCallback", "EVENT", "Lnet/fabricmc/fabric/api/event/Event;");
  rt.invokeInterface(preAtkEv, "net/fabricmc/fabric/api/event/Event", "register", "(Ljava/lang/Object;)V", [function () {{ return true; }}]);
  var tipEv = rt.getStatic("net/fabricmc/fabric/api/client/item/v1/ItemTooltipCallback", "EVENT", "Lnet/fabricmc/fabric/api/event/Event;");
  rt.invokeInterface(tipEv, "net/fabricmc/fabric/api/event/Event", "register", "(Ljava/lang/Object;)V", [function (stack, ctx, type, list) {{
    var lit = rt.invokeStatic("net/minecraft/network/chat/Component", "literal", "(Ljava/lang/String;)Lnet/minecraft/network/chat/MutableComponent;", ["Extra 26.3 line"]);
    rt.invokeInterface(list, "java/util/List", "add", "(Ljava/lang/Object;)Z", [lit]);
  }}]);
  rt.registerHook("__disp_test__", "scroll", function (ev) {{ if (ev) ev.cancelled = true; }});
  rt.registerHook("__disp_test__", "mouseTurn", function (ev) {{ if (ev) ev.returnValue = ev.value * 0.25; }});
  var chatBlocked = B.dispatchChatSend("blocked") === true && B.dispatchChatSend("ok") === false;
  var rcvBlocked = B.dispatchChatReceive("spam") === true && B.dispatchChatReceive("hi") === false;
  var leftCancel = B.dispatchMouseButton(0, 1, 0) === true;
  var scrollCancel = B.dispatchMouseScroll(0, 1) === true;
  var turnScaled = Math.abs(B.dispatchMouseTurn(1.0) - 0.25) < 0.001;
  var tipOut = B.dispatchTooltip("minecraft:diamond_sword", 1, ["Diamond Sword"], 10, 20);
  var tipOk = Array.isArray(tipOut) && tipOut.length === 2 && tipOut[0] === "Diamond Sword" && tipOut[1] === "Extra 26.3 line";
  rt.unregisterMod("__disp_test__");
  check("mc263_client_started_and_bridge_dispatchers",
    startedCount === 1 && chatBlocked && rcvBlocked && leftCancel && scrollCancel && turnScaled && tipOk,
    "started=" + startedCount + " chat=" + chatBlocked + " rcv=" + rcvBlocked + " left=" + leftCancel + " scroll=" + scrollCancel + " turn=" + turnScaled + " tip=" + JSON.stringify(tipOut));

  // Check unloadMod & full memory/state cleanup (classes, resources, hooks, keybindings)
  var hadResBefore = !!rt._openResourceStream("assets/selfcheck_mod/lang/en_us.json");
  var hadClsBefore = rt.definedClasses.has(modCls);
  var unloaded = T.unloadMod("selfcheck_mod") === true && T.listTranslatedMods().length === 0;
  var resGone = !rt._openResourceStream("assets/selfcheck_mod/lang/en_us.json");
  var cleanupOk = hadResBefore && hadClsBefore &&
    resGone &&
    !rt.definedClasses.has(modCls) &&
    !rt.mods.has("selfcheck_mod") &&
    !T.hasHook("fovModifier");
  check("mod_unload_and_cleanup", unloaded && cleanupOk,
    "remaining=" + T.listTranslatedMods().length + " resGone=" + resGone + " clsGone=" + !rt.definedClasses.has(modCls));

  // Regression: lenient fabric.mod.json parsing (comments, trailing commas, raw newline in string)
  var lenientJson = '{{\\n  // comment\\n  "schemaVersion": 1,\\n  "id": "lenient_test",\\n  "version": "1.0",\\n  "description": "line1\\nline2",\\n}}';
  var lenientEnc = new TextEncoder().encode(lenientJson);
  // Build minimal STORED ZIP containing fabric.mod.json
  function makeStoredZip(nameStr, dataU8) {{
    var nameU8 = new TextEncoder().encode(nameStr);
    var lfh = new Uint8Array(30 + nameU8.length + dataU8.length);
    var dv = new DataView(lfh.buffer);
    dv.setUint32(0, 0x04034b50, true); dv.setUint16(4, 20, true);
    dv.setUint32(18, dataU8.length, true); dv.setUint32(22, dataU8.length, true);
    dv.setUint16(26, nameU8.length, true);
    lfh.set(nameU8, 30); lfh.set(dataU8, 30 + nameU8.length);
    var cdh = new Uint8Array(46 + nameU8.length);
    var cdv = new DataView(cdh.buffer);
    cdv.setUint32(0, 0x02014b50, true); cdv.setUint16(4, 20, true); cdv.setUint16(6, 20, true);
    cdv.setUint32(20, dataU8.length, true); cdv.setUint32(24, dataU8.length, true);
    cdv.setUint16(28, nameU8.length, true);
    cdh.set(nameU8, 46);
    var eocd = new Uint8Array(22);
    var edv = new DataView(eocd.buffer);
    edv.setUint32(0, 0x06054b50, true); edv.setUint16(8, 1, true); edv.setUint16(10, 1, true);
    edv.setUint32(12, cdh.length, true); edv.setUint32(16, lfh.length, true);
    var full = new Uint8Array(lfh.length + cdh.length + eocd.length);
    full.set(lfh, 0); full.set(cdh, lfh.length); full.set(eocd, lfh.length + cdh.length);
    return full;
  }}
  var lenientRep = T.loadJar("lenient.jar", makeStoredZip("fabric.mod.json", lenientEnc));
  var lenientOk = !!(lenientRep && lenientRep.ok && lenientRep.id === "lenient_test" && (!lenientRep.errors || lenientRep.errors.length === 0));
  T.unloadMod("lenient_test");
  check("lenient_fabric_mod_json", lenientOk, "id=" + (lenientRep && lenientRep.id) + " errs=" + JSON.stringify(lenientRep && lenientRep.errors));

  // === Java 21-25 & MC 26.3 Translator Regression Suite (classfile major 69) ===
  var j25Str = g.atob({json.dumps(j25_b64)});
  var j25Bytes = new Uint8Array(j25Str.length);
  for (var ji = 0; ji < j25Str.length; ji++) j25Bytes[ji] = j25Str.charCodeAt(ji);
  var j25Rep = T.loadJar("java25_reg.jar", j25Bytes);
  check("java25_mr_jar_load_and_media_skip",
    !!(j25Rep && j25Rep.ok && j25Rep.classesLoaded === 11 && j25Rep.errors.length === 0 &&
       !!rt._openResourceStream("assets/java25_reg/lang/en_us.json") &&
       !rt._openResourceStream("assets/java25_reg/textures/icon.png")),
    "cls=" + (j25Rep && j25Rep.classesLoaded) + " errs=" + JSON.stringify(j25Rep && j25Rep.errors));

  // Multi-Release JAR META-INF/versions/21/ override
  var mrVer = rt.invokeStatic("com/example/j25/MrVersion", "getVersion", "()I", []);
  check("java25_multi_release_jar_override", mrVer === 21, "MrVersion.getVersion()=" + mrVer);

  // Java 16-25 Record + NestHost/NestMembers + ObjectMethods.bootstrap (Boolean/Double NaN & -0.0)
  var recClsName = "com/example/j25/Java25Record";
  var recClsObj = rt.getClassObject(recClsName);
  var recComps = rt.invokeVirtual(recClsObj, "getRecordComponents", "()[Ljava/lang/reflect/RecordComponent;", []);
  var recIsRec = rt.invokeVirtual(recClsObj, "isRecord", "()Z", []);
  var nestHost = rt.invokeVirtual(recClsObj, "getNestHost", "()Ljava/lang/Class;", []);
  var nestMembers = rt.invokeVirtual(rt.getClassObject("com/example/j25/Switch25Helper"), "getNestMembers", "()[Ljava/lang/Class;", []);
  function makeRec(fl, sc, tg) {{
    var r = rt.newInstance(recClsName);
    rt.invokeSpecial(r, recClsName, "<init>", "(ZDLjava/lang/String;)V", [fl ? 1 : 0, sc, tg]);
    return r;
  }}
  var r1 = makeRec(true, 2.5, "ok");
  var r2 = makeRec(true, 2.5, "ok");
  var rDiff = makeRec(false, 2.5, "ok");
  var rNaN1 = makeRec(true, NaN, "n");
  var rNaN2 = makeRec(true, NaN, "n");
  var rPos0 = makeRec(false, 0.0, "z");
  var rNeg0 = makeRec(false, -0.0, "z");
  var recEqSame = rt.invokeVirtual(r1, "equals", "(Ljava/lang/Object;)Z", [r2]);
  var recEqDiff = rt.invokeVirtual(r1, "equals", "(Ljava/lang/Object;)Z", [rDiff]);
  var recEqNaN = rt.invokeVirtual(rNaN1, "equals", "(Ljava/lang/Object;)Z", [rNaN2]);
  var recEqZero = rt.invokeVirtual(rPos0, "equals", "(Ljava/lang/Object;)Z", [rNeg0]);
  var recHc1 = rt.invokeVirtual(r1, "hashCode", "()I", []);
  var recHc2 = rt.invokeVirtual(r2, "hashCode", "()I", []);
  var recStr = rt.invokeVirtual(r1, "toString", "()Ljava/lang/String;", []);
  check("java25_record_objectmethods_and_nest",
    recIsRec === 1 && recComps && recComps.length === 3 &&
    rt.invokeVirtual(recComps[0], "getName", "()Ljava/lang/String;", []) === "flag" &&
    nestHost && nestHost._internalName === "com/example/j25/Switch25Helper" &&
    nestMembers && nestMembers.length === 2 &&
    recEqSame === 1 && recEqDiff === 0 && recEqNaN === 1 && recEqZero === 0 &&
    recHc1 === recHc2 && recStr === "Java25Record[flag=true, score=2.5, tag=ok]",
    "eq=" + [recEqSame, recEqDiff, recEqNaN, recEqZero].join(",") + " hc=" + recHc1 + "/" + recHc2 + " str=" + recStr);

  // Java 17+ PermittedSubclasses (isSealed / getPermittedSubclasses) + JVMS 6.5 invokespecial default interface method
  var shapeClsObj = rt.getClassObject("com/example/j25/SealedShape");
  var isSealed = rt.invokeVirtual(shapeClsObj, "isSealed", "()Z", []);
  var permSubs = rt.invokeVirtual(shapeClsObj, "getPermittedSubclasses", "()[Ljava/lang/Class;", []);
  var circObj = rt.newInstance("com/example/j25/SealedCircle");
  rt.invokeSpecial(circObj, "com/example/j25/SealedCircle", "<init>", "()V", []);
  var supDefArea = rt.invokeVirtual(circObj, "superDefaultArea", "()I", []);
  check("java25_sealed_and_invokespecial_default_iface",
    isSealed === 1 && permSubs && permSubs.length === 2 && supDefArea === 42,
    "sealed=" + isSealed + " subs=" + (permSubs && permSubs.length) + " superDefaultArea=" + supDefArea);

  // JVMS 4.7.9.1 Signature generic reflection + synthetic LambdaMetafactory ParameterizedType (typetools/GlitchCore)
  var gpClsObj = rt.getClassObject("com/example/j25/GenericPacket");
  var spClsObj = rt.getClassObject("com/example/j25/SyncPacket");
  var gpTps = rt.invokeVirtual(gpClsObj, "getTypeParameters", "()[Ljava/lang/reflect/TypeVariable;", []);
  var spGIfaces = rt.invokeVirtual(spClsObj, "getGenericInterfaces", "()[Ljava/lang/reflect/Type;", []);
  var spIface0 = spGIfaces && spGIfaces[0];
  var spRaw = spIface0 && rt.isInstanceOf(spIface0, "java/lang/reflect/ParameterizedType")
    ? rt.invokeInterface(spIface0, "java/lang/reflect/ParameterizedType", "getRawType", "()Ljava/lang/reflect/Type;", []) : null;
  var spArgs = spIface0 && rt.isInstanceOf(spIface0, "java/lang/reflect/ParameterizedType")
    ? rt.invokeInterface(spIface0, "java/lang/reflect/ParameterizedType", "getActualTypeArguments", "()[Ljava/lang/reflect/Type;", []) : null;
  var namesField = rt.invokeVirtual(spClsObj, "getDeclaredField", "(Ljava/lang/String;)Ljava/lang/reflect/Field;", ["names"]);
  var namesGType = rt.invokeVirtual(namesField, "getGenericType", "()Ljava/lang/reflect/Type;", []);
  var namesGArgs = namesGType && rt.isInstanceOf(namesGType, "java/lang/reflect/ParameterizedType")
    ? rt.invokeInterface(namesGType, "java/lang/reflect/ParameterizedType", "getActualTypeArguments", "()[Ljava/lang/reflect/Type;", []) : null;
  var lamObj = rt.invokeStatic("com/example/j25/SyncPacket", "makeListener", "()Ljava/util/function/Consumer;", []);
  var lamCls = rt.invokeVirtual(lamObj, "getClass", "()Ljava/lang/Class;", []);
  var lamSynth = rt.invokeVirtual(lamCls, "isSynthetic", "()Z", []);
  var lamGIfaces = rt.invokeVirtual(lamCls, "getGenericInterfaces", "()[Ljava/lang/reflect/Type;", []);
  var lamPt = lamGIfaces && lamGIfaces[0];
  var lamArgs = lamPt && rt.isInstanceOf(lamPt, "java/lang/reflect/ParameterizedType")
    ? rt.invokeInterface(lamPt, "java/lang/reflect/ParameterizedType", "getActualTypeArguments", "()[Ljava/lang/reflect/Type;", []) : null;
  check("java25_generic_signature_and_lambda_reflection",
    gpTps && gpTps.length === 1 && rt.invokeInterface(gpTps[0], "java/lang/reflect/TypeVariable", "getName", "()Ljava/lang/String;", []) === "T" &&
    spRaw === gpClsObj && spArgs && spArgs.length === 1 && spArgs[0] === spClsObj &&
    namesGArgs && namesGArgs.length === 1 && namesGArgs[0]._internalName === "java/lang/String" &&
    lamSynth === 1 && lamArgs && lamArgs.length === 1 && lamArgs[0] === spClsObj,
    "spArg=" + (spArgs && spArgs[0] && spArgs[0]._internalName) + " fieldArg=" + (namesGArgs && namesGArgs[0] && namesGArgs[0]._internalName) + " lamArg=" + (lamArgs && lamArgs[0] && lamArgs[0]._internalName));

  // Java 21-25 SwitchBootstraps.typeSwitch (String, Integer/Short, Class, CONSTANT_Dynamic EnumDesc) + enumSwitch
  var swCls = "com/example/j25/Switch25Helper";
  var sqObj = rt.newInstance("com/example/j25/SealedSquare");
  rt.invokeSpecial(sqObj, "com/example/j25/SealedSquare", "<init>", "()V", []);
  var colorRed = rt.getStatic("com/example/j25/ColorEnum", "RED", "Lcom/example/j25/ColorEnum;");
  var colorBlue = rt.getStatic("com/example/j25/ColorEnum", "BLUE", "Lcom/example/j25/ColorEnum;");
  var tsNull = rt.invokeStatic(swCls, "classify", "(Ljava/lang/Object;)I", [null]);
  var tsStr = rt.invokeStatic(swCls, "classify", "(Ljava/lang/Object;)I", ["alpha"]);
  var tsInt = rt.invokeStatic(swCls, "classify", "(Ljava/lang/Object;)I", [{{ __cls: "java/lang/Integer", value: 42 }}]);
  var tsShort = rt.invokeStatic(swCls, "classify", "(Ljava/lang/Object;)I", [{{ __cls: "java/lang/Short", value: 42 }}]);
  var tsCirc = rt.invokeStatic(swCls, "classify", "(Ljava/lang/Object;)I", [circObj]);
  var tsSq = rt.invokeStatic(swCls, "classify", "(Ljava/lang/Object;)I", [sqObj]);
  var tsEnum = rt.invokeStatic(swCls, "classify", "(Ljava/lang/Object;)I", [colorRed]);
  var tsMiss = rt.invokeStatic(swCls, "classify", "(Ljava/lang/Object;)I", ["other"]);
  var esRed = rt.invokeStatic(swCls, "switchEnum", "(Lcom/example/j25/ColorEnum;)I", [colorRed]);
  var esBlue = rt.invokeStatic(swCls, "switchEnum", "(Lcom/example/j25/ColorEnum;)I", [colorBlue]);
  var esNull = rt.invokeStatic(swCls, "switchEnum", "(Lcom/example/j25/ColorEnum;)I", [null]);
  check("java25_switchbootstraps_and_condy_enumdesc",
    tsNull === -1 && tsStr === 0 && tsInt === 1 && tsShort === 1 &&
    tsCirc === 2 && tsSq === 3 && tsEnum === 4 && tsMiss === 5 &&
    esRed === 0 && esBlue === 1 && esNull === -1,
    "typeSwitch=" + [tsNull, tsStr, tsInt, tsShort, tsCirc, tsSq, tsEnum, tsMiss].join(",") + " enumSwitch=" + [esRed, esBlue, esNull].join(","));

  // checkcast stub-ancestor tolerance (allows cast on soft-stubbed hierarchy, still rejects real mismatch!)
  var subStub = rt.newInstance("com/example/j25/SubOfUnknownStub");
  rt.invokeSpecial(subStub, "com/example/j25/SubOfUnknownStub", "<init>", "()V", []);
  var castStubOk = rt.invokeStatic("com/example/j25/SyncPacket", "castToStubIface", "(Ljava/lang/Object;)Lcom/example/j25/MissingStubIface;", [subStub]) === subStub;
  var castRealThrows = false;
  try {{
    rt.invokeStatic("com/example/j25/SyncPacket", "castToSquare", "(Ljava/lang/Object;)Lcom/example/j25/SealedSquare;", [circObj]);
  }} catch (ce) {{
    castRealThrows = !!(ce && ce.__cls === "java/lang/ClassCastException");
  }}
  check("checkcast_stub_ancestor_and_strict_known",
    castStubOk && castRealThrows,
    "castStubOk=" + castStubOk + " castRealThrows=" + castRealThrows);

  // overwriteMethod + compiled wrapper without __direct (makeStaticInvoker packing) + IC invalidation
  var addBefore = rt.invokeStatic(swCls, "callAddTwo", "(II)I", [3, 4]);
  var wrappedAdd = function (selfObj, argsArr) {{ return ((argsArr[0] | 0) * (argsArr[1] | 0)) | 0; }};
  wrappedAdd.__isCompiled = true;
  rt.overwriteMethod(swCls, "addTwo", "(II)I", wrappedAdd);
  var addAfter = rt.invokeStatic(swCls, "callAddTwo", "(II)I", [3, 4]);
  check("overwriteMethod_compiled_wrapper_and_ic_invalidation",
    addBefore === 7 && addAfter === 12,
    "before=" + addBefore + " after=" + addAfter);

  // New JDK / Fastutil / Commons IO / Codec stdlib coverage
  var eSet = rt.invokeStatic("java/util/EnumSet", "allOf", "(Ljava/lang/Class;)Ljava/util/EnumSet;", [rt.getClassObject("com/example/j25/ColorEnum")]);
  var eSetSize = rt.invokeInterface(eSet, "java/util/Set", "size", "()I", []);
  var eSetIt = rt.invokeInterface(eSet, "java/lang/Iterable", "iterator", "()Ljava/util/Iterator;", []);
  var eSetHasNext = rt.invokeInterface(eSetIt, "java/util/Iterator", "hasNext", "()Z", []);
  var intSum = rt.invokeInterface(
    rt.invokeStatic("java/util/stream/IntStream", "range", "(II)Ljava/util/stream/IntStream;", [1, 6]),
    "java/util/stream/IntStream", "sum", "()I", []
  );
  var wr = rt.newInstance("java/lang/ref/WeakReference");
  rt.invokeSpecial(wr, "java/lang/ref/WeakReference", "<init>", "(Ljava/lang/Object;)V", ["weak-val"]);
  var wrGet = rt.invokeVirtual(wr, "get", "()Ljava/lang/Object;", []);
  var privAct = {{
    __cls: "java/security/PrivilegedAction",
    __interfaces: ["java/security/PrivilegedAction"],
    __samMethodMap: {{ "run()Ljava/lang/Object;": function () {{ return "priv-ok"; }} }}
  }};
  var privOut = rt.invokeStatic("java/security/AccessController", "doPrivileged", "(Ljava/security/PrivilegedAction;)Ljava/lang/Object;", [privAct]);
  var i2o = rt.newInstance("it/unimi/dsi/fastutil/ints/Int2ObjectOpenHashMap");
  rt.invokeSpecial(i2o, "it/unimi/dsi/fastutil/ints/Int2ObjectOpenHashMap", "<init>", "()V", []);
  rt.invokeVirtual(i2o, "put", "(ILjava/lang/Object;)Ljava/lang/Object;", [7, "seven"]);
  var i2oVal = rt.invokeVirtual(i2o, "get", "(I)Ljava/lang/Object;", [7]);
  var customOps = {{
    __cls: "com/mojang/serialization/DynamicOps",
    __interfaces: ["com/mojang/serialization/DynamicOps"],
    __samMethodMap: {{ "emptyMap()Ljava/lang/Object;": function () {{ return "custom-empty-map"; }} }}
  }};
  var encRes = rt.invokeInterface(idCodec, "com/mojang/serialization/Codec", "encodeStart", "(Lcom/mojang/serialization/DynamicOps;Ljava/lang/Object;)Lcom/mojang/serialization/DataResult;", [customOps, {{ __cls: "DummyPojo" }}]);
  var encVal = rt.invokeVirtual(rt.invokeInterface(encRes, "com/mojang/serialization/DataResult", "result", "()Ljava/util/Optional;", []), "orElse", "(Ljava/lang/Object;)Ljava/lang/Object;", [null]);
  var supEx = rt.makeException("java/lang/RuntimeException", "outer");
  var supInner = rt.makeException("java/lang/IllegalStateException", "inner");
  rt.invokeVirtual(supEx, "addSuppressed", "(Ljava/lang/Throwable;)V", [supInner]);
  var supArr = rt.invokeVirtual(supEx, "getSuppressed", "()[Ljava/lang/Throwable;", []);
  var tmpFile = rt.newInstance("java/io/File");
  rt.invokeSpecial(tmpFile, "java/io/File", "<init>", "(Ljava/lang/String;)V", ["/config/selfcheck_fu.txt"]);
  rt.invokeStatic("org/apache/commons/io/FileUtils", "write", "(Ljava/io/File;Ljava/lang/CharSequence;)V", [tmpFile, "hello-bop"]);
  var fuRead = rt.invokeStatic("org/apache/commons/io/FileUtils", "readFileToString", "(Ljava/io/File;)Ljava/lang/String;", [tmpFile]);
  check("stdlib_enumset_intstream_ref_access_fastutil_fileutils_codec",
    eSetSize === 2 && !!eSetHasNext && intSum === 15 && wrGet === "weak-val" &&
    privOut === "priv-ok" && i2oVal === "seven" && encVal === "custom-empty-map" &&
    supArr && supArr.length === 1 && supArr[0] === supInner && fuRead === "hello-bop",
    "eSet=" + eSetSize + " intSum=" + intSum + " wr=" + wrGet + " priv=" + privOut + " i2o=" + i2oVal + " enc=" + encVal + " fu=" + fuRead);

  T.unloadMod("java25_reg");

  // --- Suite 3: Mixin 0.8.7 + MixinExtras 0.5.0 bytecode weaving, IMixinConfigPlugin, @Implements, @Pseudo, @Restriction & rollback ---
  var mxStr = g.atob({json.dumps(mx_b64)});
  var mxBytes = new Uint8Array(mxStr.length);
  for (var mxi = 0; mxi < mxStr.length; mxi++) mxBytes[mxi] = mxStr.charCodeAt(mxi) & 0xFF;
  var mxRep = T.loadJar("mixin_full_test", mxBytes, {{ id: "mixin_full_test", name: "MixinFull", version: "1.0.0" }});
  check("mixin_087_extras_zero_unsupported_and_plugin",
    mxRep && mxRep.ok && mxRep.mixinsAttached >= 5 && mxRep.mixinsUnsupported === 0 &&
    rt.getStatic("com/example/mx/TestPlugin", "onLoadPkg") === "com.example.mx.mixin",
    "attached=" + (mxRep && mxRep.mixinsAttached) + " unsup=" + (mxRep && mxRep.mixinsUnsupported) + " onLoadPkg=" + rt.getStatic("com/example/mx/TestPlugin", "onLoadPkg"));

  var calcInst = rt.newInstance("com/example/mx/CalcTarget");
  rt.invokeSpecial(calcInst, "com/example/mx/CalcTarget", "<init>", "()V", []);
  var compVal = rt.invokeVirtual(calcInst, "compute", "(I)I", [5]);
  var constVal = rt.invokeVirtual(calcInst, "constantMath", "(I)I", [5]);
  var gatedVal = rt.invokeVirtual(calcInst, "gated", "(I)I", [9]);
  var seHits = rt.getStatic("com/example/mx/CalcTarget", "sideEffectHits");
  var headHits = rt.getStatic("com/example/mx/mixin/CalcMixin", "headHits");
  var blockedHits = rt.getStatic("com/example/mx/mixin/BlockedMixin", "blockedHits");
  var implTag = rt.invokeInterface(calcInst, "com/example/mx/TaggedApi", "getTag", "()I", []);
  check("mixin_087_extras_bytecode_weaving_semantics",
    compVal === 63 && constVal === 105 && gatedVal === 9 && seHits === 0 && headHits === 1 && blockedHits === 0 && implTag === 777,
    "compute(5)=" + compVal + " constantMath(5)=" + constVal + " gated(9)=" + gatedVal + " seHits=" + seHits + " headHits=" + headHits + " blockedHits=" + blockedHits + " implTag=" + implTag);

  // Verify unloading rolls back bytecode weaves cleanly (cross-mod weave & unload on a live class)
  T.unloadMod("mixin_full_test");
  var crossTargetUnloaded = !rt.classDefs || !rt.classDefs["com/example/mx/CalcTarget"];
  // Reload CalcTarget via mod_base (no mixins) and apply a runtime weave owned by mod_overlay, then unload mod_overlay
  var ovlRes = T.loadJar("mixin_full_test", mxBytes, {{ id: "mixin_full_test", name: "MixinFull", version: "1.0.0" }});
  var calcBeforeRb = rt.newInstance("com/example/mx/CalcTarget");
  rt.invokeSpecial(calcBeforeRb, "com/example/mx/CalcTarget", "<init>", "()V", []);
  var beforeRb = rt.invokeVirtual(calcBeforeRb, "constantMath", "(I)I", [5]);
  rt.addMethodWeave("com/example/mx/CalcTarget", "constantMath", "(I)I", {{
    modId: "__rb_overlay__", kind: "ModifyReturnValue", priority: 2000,
    run: function (mCtx, rv) {{ return rv + 1000; }}
  }});
  var withOvl = rt.invokeVirtual(calcBeforeRb, "constantMath", "(I)I", [5]);
  rt.unregisterMod("__rb_overlay__");
  var afterRb = rt.invokeVirtual(calcBeforeRb, "constantMath", "(I)I", [5]);
  T.unloadMod("mixin_full_test");
  check("mixin_unload_rollback_restores_original_bytecode",
    crossTargetUnloaded && ovlRes && ovlRes.ok && beforeRb === 105 && withOvl === 1105 && afterRb === 105,
    "unloaded=" + crossTargetUnloaded + " before=" + beforeRb + " withOvl=" + withOvl + " after=" + afterRb);

  // --- Suite 4: Bridge 64-bit hook bitmask, epoch, dispatchChatSendEx, 6-field FogData, durability tooltip, key/block/simple events ---
  var ep0 = B.getHookEpoch();
  var fogSeen = null;
  var keySeen = null;
  var blockSeen = null;
  var tipDamageSeen = -1;
  var ctxRef = rt.__bridgeCtx;
  rt.registerHook("__sc_bit__", "chatSend", function (ev) {{
    if (ev.message === "cancel_me") {{ ev.cancelled = true; }}
    else {{ ev.message = "[rewritten] " + ev.message; }}
  }});
  rt.registerHook("__sc_bit__", "fogSetup", function (ev) {{
    ev.fogData.skyEnd = 512;
    ev.fogData.cloudEnd = 768;
    fogSeen = ev.fogData;
  }});
  rt.registerHook("__sc_bit__", "key", function (ev) {{ keySeen = ev.key; ev.cancelled = (ev.key === 75); }});
  rt.registerHook("__sc_bit__", "blockUse", function (ev) {{ blockSeen = ev.pos && ev.pos.x + "," + ev.pos.y + "," + ev.pos.z; ev.cancelled = true; }});
  rt.registerHook("__sc_bit__", "tooltipRender", function (ev) {{
    tipDamageSeen = rt.invokeVirtual(ev.itemStack, "getDamageValue", "()I", []);
    rt.invokeInterface(ev.list, "java/util/List", "add", "(Ljava/lang/Object;)Z", ["Extra Durability Line"]);
  }});
  if (ctxRef) {{ ctxRef._hookEpoch = (ctxRef._hookEpoch + 1) | 0; }}
  var ep1 = B.getHookEpoch();
  var maskLo = B.getHookBitmaskLo();
  var maskHi = B.getHookBitmaskHi();
  var hasReal = B.hasAnyRealHooks();
  var rwMsg = B.dispatchChatSendEx("hello");
  var cnMsg = B.dispatchChatSendEx("cancel_me");
  var fogOut = B.dispatchFogSetup(10, 100, 128, 20, 110, 200, 300);
  var keyCancel = B.dispatchKey(75, 0, 1, 0);
  var blkCancel = B.dispatchBlockAction("blockUse", 10, 64, -5);
  var tipOut = B.dispatchTooltip("minecraft:diamond_pickaxe", 1, ["Diamond Pickaxe"], 10, 20, 42, 1561);
  rt.unregisterMod("__sc_bit__");
  var maskHiAfter = B.getHookBitmaskHi();
  var ep2 = B.getHookEpoch();
  check("bridge_bitmask_epoch_and_new_mc263_dispatchers",
    ep1 > ep0 && ep2 > ep1 && hasReal &&
    ((maskLo & (1 << 23)) !== 0) && ((maskLo & (1 << 30)) !== 0) &&
    ((maskHi & (1 << 0)) !== 0) && ((maskHi & (1 << 5)) !== 0) && ((maskHi & (1 << 17)) !== 0) &&
    ((maskHiAfter & ((1 << 0) | (1 << 5) | (1 << 17))) === 0) &&
    rwMsg === "[rewritten] hello" && cnMsg === null &&
    fogOut && fogOut.skyEnd === 512 && fogOut.cloudEnd === 768 &&
    keyCancel === true && keySeen === 75 &&
    blkCancel === true && blockSeen === "10,64,-5" &&
    tipDamageSeen === 42 && Array.isArray(tipOut) && tipOut.length >= 2,
    "ep=" + ep0 + "->" + ep1 + "->" + ep2 + " real=" + hasReal + " lo=" + maskLo + " hi=" + maskHi + "->" + maskHiAfter + " rw=" + rwMsg + " cn=" + cnMsg + " fogSky=" + (fogOut && fogOut.skyEnd) + " key=" + keySeen + " blk=" + blockSeen + " tipDmg=" + tipDamageSeen);

  // --- Suite 5: New JDK bitwise/UnicodeBlock/String.chars + MC 26.3 enums, DebugScreenEntries, ID_MAPPER, BrushableBlock & Registry.entrySet ---
  var lnlz = rt.invokeStatic("java/lang/Long", "numberOfLeadingZeros", "(J)I", [BigInt(1)]);
  var ibc = rt.invokeStatic("java/lang/Integer", "bitCount", "(I)I", [0xF0F]);
  var ubLat = rt.invokeStatic("java/lang/Character$UnicodeBlock", "of", "(I)Ljava/lang/Character$UnicodeBlock;", [65]);
  var ubCjk = rt.invokeStatic("java/lang/Character$UnicodeBlock", "of", "(I)Ljava/lang/Character$UnicodeBlock;", [0x4E00]);
  var strCharsSum = rt.invokeInterface(rt.invokeVirtual("ABC", "chars", "()Ljava/util/stream/IntStream;", []), "java/util/stream/IntStream", "sum", "()I", []);
  var planeH = rt.getStatic("net/minecraft/core/Direction$Plane", "HORIZONTAL");
  var planeLen = rt.invokeVirtual(planeH, "length", "()I", []);
  var sndSrc = rt.getStatic("net/minecraft/sounds/SoundSource", "MASTER");
  var dbgMap = rt.getStatic("net/minecraft/client/gui/components/debug/DebugScreenEntries", "ENTRIES_BY_ID");
  rt.invokeInterface(dbgMap, "java/util/Map", "put", "(Ljava/lang/Object;Ljava/lang/Object;)Ljava/lang/Object;", ["k1", "v1"]);
  var dbgGot = rt.invokeInterface(dbgMap, "java/util/Map", "get", "(Ljava/lang/Object;)Ljava/lang/Object;", ["k1"]);
  var susSand = rt.getStatic("net/minecraft/world/level/block/Blocks", "SUSPICIOUS_SAND");
  var susIsBrush = !!(susSand && susSand.__cls === "net/minecraft/world/level/block/BrushableBlock");
  var selMapper = rt.getStatic("net/minecraft/client/renderer/item/properties/select/SelectItemModelProperties", "ID_MAPPER");
  var blkReg = rt.getStatic("net/minecraft/core/registries/BuiltInRegistries", "BLOCK");
  var stoneId = rt.invokeStatic("net/minecraft/resources/Identifier", "parse", "(Ljava/lang/String;)Lnet/minecraft/resources/Identifier;", ["minecraft:suspicious_sand"]);
  rt.invokeStatic("net/minecraft/core/Registry", "register", "(Lnet/minecraft/core/Registry;Lnet/minecraft/resources/Identifier;Ljava/lang/Object;)Ljava/lang/Object;", [blkReg, stoneId, susSand]);
  var regEntries = rt.invokeInterface(blkReg, "net/minecraft/core/Registry", "entrySet", "()Ljava/util/Set;", []);
  var regIt = rt.invokeInterface(regEntries, "java/lang/Iterable", "iterator", "()Ljava/util/Iterator;", []);
  var regFirstKeyCls = "";
  if (rt.invokeInterface(regIt, "java/util/Iterator", "hasNext", "()Z", [])) {{
    var e0 = rt.invokeInterface(regIt, "java/util/Iterator", "next", "()Ljava/lang/Object;", []);
    var k0 = rt.invokeInterface(e0, "java/util/Map$Entry", "getKey", "()Ljava/lang/Object;", []);
    regFirstKeyCls = k0 && k0.__cls ? k0.__cls : "";
  }}
  check("stdlib_pass2_and_mc263_enums_and_registries",
    lnlz === 63 && ibc === 8 && ubLat && ubCjk && ubLat !== ubCjk && strCharsSum === 198 &&
    planeLen === 4 && sndSrc && sndSrc.__cls === "net/minecraft/sounds/SoundSource" &&
    dbgGot === "v1" && susIsBrush === true && !!selMapper && regFirstKeyCls === "net/minecraft/resources/ResourceKey",
    "lnlz=" + lnlz + " ibc=" + ibc + " chars=" + strCharsSum + " planeLen=" + planeLen + " dbg=" + dbgGot + " brush=" + susIsBrush + " regKeyCls=" + regFirstKeyCls);

  var summary = {{ engine: {json.dumps(engine_kind)}, passed: passed.length, failed: failed.length, failures: failed }};
  if (failed.length === 0) {{
    console.log("LIVE_SELFCHECK_PASS:" + JSON.stringify(summary));
  }} else {{
    console.log("LIVE_SELFCHECK_FAIL:" + JSON.stringify(summary));
    if (typeof std !== "undefined" && std.exit) std.exit(1);
    if (typeof process !== "undefined" && process.exit) process.exit(1);
    throw new Error("Live selfcheck failures: " + failed.join("; "));
  }}
}})();
"""

def _i32(v: int) -> int:
    v &= 0xFFFFFFFF
    return v - 0x100000000 if v >= 0x80000000 else v

def _expected_bench_hot_loop(n: int) -> int:
    acc = 1
    for i in range(n):
        a31 = _i32(acc * 31)
        b17 = _i32(i + 17)
        x = _i32(a31 ^ b17)
        s = (acc & 0xFFFFFFFF) >> 3
        acc = _i32(x + s)
    return acc

def build_live_js_bench_harness(translator_path: Path, bridge_path: Path, jar_bytes: bytes, engine_kind: str) -> str:
    """Build Section 5: Live QuickJS Performance Benchmark running on the compiled Java 21 Fabric .jar."""
    jar_b64 = base64.b64encode(jar_bytes).decode("ascii")
    t_path_js = json.dumps(str(translator_path))
    b_path_js = json.dumps(str(bridge_path))
    hot_inner = 500
    hot_outer = 200
    expected_hot = _expected_bench_hot_loop(hot_inner)
    return f"""
// Auto-generated Section 5 performance benchmark harness for minecraft-web-jvm-translator.js + minecraft-web-jvm-bridge.js
(function () {{
  "use strict";
  var g = typeof globalThis !== "undefined" ? globalThis : this;
  if (typeof g.window === "undefined") g.window = g;
  if (typeof g.self === "undefined") g.self = g;
  if (typeof g.console === "undefined") {{
    g.console = {{
      log: function () {{ if (typeof print === "function") print(Array.prototype.join.call(arguments, " ")); }},
      info: function () {{ if (typeof print === "function") print(Array.prototype.join.call(arguments, " ")); }},
      warn: function () {{ if (typeof print === "function") print("WARN: " + Array.prototype.join.call(arguments, " ")); }},
      error: function () {{ if (typeof print === "function") print("ERROR: " + Array.prototype.join.call(arguments, " ")); }},
      debug: function () {{}}
    }};
  }}
  var nowMs = (typeof g.performance !== "undefined" && typeof g.performance.now === "function")
    ? function () {{ return g.performance.now(); }}
    : ((typeof os !== "undefined" && typeof os.now === "function")
      ? function () {{ return os.now(); }}
      : function () {{ return Date.now(); }});
  if (typeof g.performance === "undefined") {{
    var t0 = nowMs();
    g.performance = {{ now: function () {{ return nowMs() - t0; }} }};
  }}
  if (typeof g.TextDecoder === "undefined") {{
    g.TextDecoder = function () {{}};
    g.TextDecoder.prototype.decode = function (bytes) {{
      if (!bytes) return "";
      var u8 = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes.buffer || bytes, bytes.byteOffset || 0, bytes.byteLength || bytes.length || 0);
      var out = "", i = 0, n = u8.length;
      while (i < n) {{
        var b0 = u8[i++];
        if (b0 < 0x80) {{ out += String.fromCharCode(b0); }}
        else if ((b0 & 0xE0) === 0xC0 && i < n) {{
          out += String.fromCharCode(((b0 & 0x1F) << 6) | (u8[i++] & 0x3F));
        }} else if ((b0 & 0xF0) === 0xE0 && i + 1 < n) {{
          out += String.fromCharCode(((b0 & 0x0F) << 12) | ((u8[i++] & 0x3F) << 6) | (u8[i++] & 0x3F));
        }} else if ((b0 & 0xF8) === 0xF0 && i + 2 < n) {{
          var cp = (((b0 & 0x07) << 18) | ((u8[i++] & 0x3F) << 12) | ((u8[i++] & 0x3F) << 6) | (u8[i++] & 0x3F)) - 0x10000;
          out += String.fromCharCode(0xD800 + (cp >> 10), 0xDC00 + (cp & 0x3FF));
        }}
      }}
      return out;
    }};
  }}
  if (typeof g.TextEncoder === "undefined") {{
    g.TextEncoder = function () {{}};
    g.TextEncoder.prototype.encode = function (str) {{
      var arr = [];
      for (var i = 0; i < str.length; i++) {{
        var c = str.charCodeAt(i);
        if (c < 0x80) arr.push(c);
        else if (c < 0x800) arr.push(0xC0 | (c >> 6), 0x80 | (c & 0x3F));
        else arr.push(0xE0 | (c >> 12), 0x80 | ((c >> 6) & 0x3F), 0x80 | (c & 0x3F));
      }}
      return new Uint8Array(arr);
    }};
  }}
  if (typeof g.atob === "undefined") {{
    var B64 = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    g.atob = function (s) {{
      s = String(s).replace(/=+$/, "");
      var out = "";
      for (var i = 0; i < s.length; i += 4) {{
        var a = B64.indexOf(s[i]), b = B64.indexOf(s[i+1]);
        var c = i + 2 < s.length ? B64.indexOf(s[i+2]) : -1;
        var d = i + 3 < s.length ? B64.indexOf(s[i+3]) : -1;
        out += String.fromCharCode((a << 2) | (b >> 4));
        if (c >= 0) out += String.fromCharCode(((b & 15) << 4) | (c >> 2));
        if (d >= 0) out += String.fromCharCode(((c & 3) << 6) | d);
      }}
      return out;
    }};
  }}

  var winListeners = {{}};
  g.addEventListener = function (type, fn) {{
    if (!winListeners[type]) winListeners[type] = [];
    winListeners[type].push(fn);
  }};
  g.removeEventListener = function () {{}};
  function fireWinEvent(type, ev) {{
    var list = winListeners[type] || [];
    for (var i = 0; i < list.length; i++) list[i](ev);
  }}

  var canvasStats = {{ clearRects: 0, fillRects: 0, fillTexts: 0 }};
  function makeBenchCanvas(id) {{
    var ctx2d = {{
      fillStyle: "#ffffff",
      font: "10px monospace",
      textBaseline: "top",
      textAlign: "left",
      imageSmoothingEnabled: false,
      save: function () {{}},
      restore: function () {{}},
      scale: function () {{}},
      translate: function () {{}},
      clearRect: function () {{ canvasStats.clearRects++; }},
      fillRect: function () {{ canvasStats.fillRects++; }},
      fillText: function () {{ canvasStats.fillTexts++; }},
      measureText: function (txt) {{ return {{ width: String(txt).length * 6 }}; }},
      createLinearGradient: function () {{ return {{ addColorStop: function () {{}} }}; }}
    }};
    return {{
      id: id || "",
      width: 854, height: 480, clientWidth: 854, clientHeight: 480, style: {{}},
      getContext: function () {{ return ctx2d; }},
      getBoundingClientRect: function () {{ return {{ left: 0, top: 0, width: 854, height: 480 }}; }}
    }};
  }}

  var domById = {{ game_frame: makeBenchCanvas("game_frame") }};
  g.devicePixelRatio = 1;
  g.innerWidth = 854;
  g.innerHeight = 480;
  g.document = {{
    body: {{
      appendChild: function (el) {{ if (el && el.id) domById[el.id] = el; return el; }},
      removeChild: function (el) {{ if (el && el.id && domById[el.id] === el) delete domById[el.id]; }},
      contains: function (el) {{ return !!(el && el.id && domById[el.id] === el); }}
    }},
    getElementById: function (id) {{ return domById[id] || null; }},
    createElement: function () {{ return makeBenchCanvas(""); }},
    addEventListener: function () {{}}
  }};

  var currentFov = 70;
  var currentGamma = 0.5;
  var liveState = {{
    frameSeq: 1, inWorld: true, paused: false, tick: 1, frame: 1,
    fov: 70, gamma: 0.5, renderDistance: 8, fps: 60,
    guiScale: 2, guiWidth: 427, guiHeight: 240, windowWidth: 854, windowHeight: 480,
    screen: null, screenName: "", screenTitle: "", username: "BenchPlayer", profile: "vanilla",
    player: {{
      name: "BenchPlayer", x: 123.5, y: 64.0, z: -42.25,
      vx: 0, vy: 0, vz: 0, yaw: 90.0, pitch: 0.0,
      health: 18.5, maxHealth: 20.0, absorption: 0.0,
      food: 20, saturation: 5.0, exhaustion: 0.0, armor: 0,
      xpLevel: 12, xpProgress: 0.5,
      onGround: true, sprinting: false, sneaking: false, crouching: false,
      inWater: false, underWater: false, fallFlying: false, inVehicle: false,
      gameMode: "survival",
      mainHand: "minecraft:air", mainHandCount: 0, mainHandDamage: 0, mainHandMaxDamage: 0,
      offHand: "minecraft:air", offHandCount: 0, offHandDamage: 0, offHandMaxDamage: 0
    }},
    world: {{
      dimension: "minecraft:overworld", gameTime: 1200, dayTime: 6000, clockTime: 6000,
      raining: false, thundering: false
    }}
  }};
  g.EaglerMods = {{
    _liveState: liveState,
    _livePlayer: liveState.player,
    _liveWorld: liveState.world,
    getState: function () {{ return liveState; }},
    getFov: function () {{ return currentFov; }},
    setFov: function (v) {{ currentFov = v; liveState.fov = v; }},
    getGamma: function () {{ return currentGamma; }},
    setGamma: function (v) {{ currentGamma = v; liveState.gamma = v; }},
    onTick: function () {{}},
    onFrame: function () {{}},
    onScreenChange: function () {{}},
    onWorldJoin: function () {{}},
    onWorldLeave: function () {{}},
    chat: function () {{}},
    actionBar: function () {{}},
    sendChat: function () {{}}
  }};

  function readFileUtf8(p) {{
    if (typeof std !== "undefined" && typeof std.loadFile === "function") return std.loadFile(p);
    if (typeof require === "function") return require("fs").readFileSync(p, "utf8");
    if (typeof Deno !== "undefined") return Deno.readTextFileSync(p);
    if (typeof read === "function") return read(p);
    throw new Error("No file reader available in JS host");
  }}

  (0, eval)(readFileUtf8({t_path_js}));
  (0, eval)(readFileUtf8({b_path_js}));

  var T = g.EaglerJvmTranslator;
  var B = g.EaglerJvmBridge;
  var binStr = g.atob({json.dumps(jar_b64)});
  var jarBytes = new Uint8Array(binStr.length);
  for (var i = 0; i < binStr.length; i++) jarBytes[i] = binStr.charCodeAt(i);

  var tLoad0 = nowMs();
  var report = T.loadJar("selfcheck_mod.jar", jarBytes);
  var loadMs = nowMs() - tLoad0;
  if (!report || !report.ok) {{
    throw new Error("Benchmark JAR load failed: " + JSON.stringify(report));
  }}

  var rt = T.getSharedRuntime();
  var modCls = "com/example/selfcheck/SelfCheckClientMod";
  var injCls = "com/example/selfcheck/mixin/MinecraftTickInjectMixin";
  fireWinEvent("keydown", {{ code: "KeyC", key: "c", keyCode: 67, repeat: false }});

  var passed = [];
  var failed = [];
  var metrics = {{ jarLoadMs: Number(loadMs.toFixed(2)), hasHookApi: typeof T.hasHook === "function" }};
  function fmt(n, d) {{ return Number(n).toFixed(d); }}
  function benchCheck(name, ok, detail) {{
    if (ok) {{
      passed.push(name);
      console.log("  [BENCH PASS] " + name + ": " + detail);
    }} else {{
      failed.push(name + ": " + detail);
      console.log("  [BENCH FAIL] " + name + ": " + detail);
    }}
  }}

  // 1. Hot arithmetic / loop throughput (compiled JVM for-loop + static method calls)
  var HOT_OUTER = {hot_outer};
  var HOT_INNER = {hot_inner};
  var EXPECTED_HOT = {expected_hot};
  var hotArg = [HOT_INNER];
  // Warmup
  for (var w1 = 0; w1 < 5; w1++) rt.invokeStatic(modCls, "benchHotLoop", "(I)I", hotArg);
  var hotRes = 0;
  var tHot0 = nowMs();
  for (var h = 0; h < HOT_OUTER; h++) {{
    hotRes = rt.invokeStatic(modCls, "benchHotLoop", "(I)I", hotArg);
  }}
  var hotMs = nowMs() - tHot0;
  var totalInnerCalls = HOT_OUTER * HOT_INNER;
  var hotCallsPerSec = hotMs > 0 ? Math.round(totalInnerCalls / (hotMs / 1000)) : totalInnerCalls;
  var hotUsPerCall = (hotMs * 1000) / totalInnerCalls;
  metrics.hotLoop = {{
    outerCalls: HOT_OUTER, innerIters: HOT_INNER, totalCalls: totalInnerCalls,
    ms: Number(hotMs.toFixed(2)), usPerCall: Number(hotUsPerCall.toFixed(3)), callsPerSec: hotCallsPerSec
  }};
  benchCheck("hot_arithmetic_loop",
    hotRes === EXPECTED_HOT,
    fmt(hotMs, 2) + " ms total for " + totalInnerCalls + " JVM calls (" + fmt(hotUsPerCall, 3) + " us/call, " + hotCallsPerSec + " calls/sec, checksum=" + hotRes + ")");

  // 2. 10,000 simulated Minecraft ticks (tickStart + tickEnd + @Mixin @Inject + ClientTickEvents + LocalPlayer + KeyMapping)
  var TICKS = 10000;
  var tickCtx = {{ tick: 0, hasPlayer: true, state: liveState, cancelled: false }};
  // Warmup
  for (var wt = 0; wt < 20; wt++) {{
    tickCtx.tick = wt;
    T.dispatchHook("tickStart", tickCtx);
    T.dispatchHook("tickEnd", tickCtx);
  }}
  var ticksBefore = rt.getStatic(modCls, "tickCount");
  var injBefore = rt.getStatic(injCls, "injectHits");
  var keysBefore = rt.getStatic(modCls, "keyPressedCount");
  var tTick0 = nowMs();
  for (var tk = 1; tk <= TICKS; tk++) {{
    liveState.tick = tk;
    liveState.frameSeq++;
    liveState.player.x = 123.5 + (tk & 15);
    tickCtx.tick = tk;
    T.dispatchHook("tickStart", tickCtx);
    T.dispatchHook("tickEnd", tickCtx);
  }}
  var tickMs = nowMs() - tTick0;
  var tickDelta = rt.getStatic(modCls, "tickCount") - ticksBefore;
  var injDelta = rt.getStatic(injCls, "injectHits") - injBefore;
  var keysDelta = rt.getStatic(modCls, "keyPressedCount") - keysBefore;
  var usPerTick = (tickMs * 1000) / TICKS;
  var tickBudgetPct = ((tickMs / TICKS) / 50.0) * 100.0;
  metrics.ticks10k = {{
    count: TICKS, ms: Number(tickMs.toFixed(2)), usPerTick: Number(usPerTick.toFixed(2)),
    budgetPct: Number(tickBudgetPct.toFixed(3)), tickDelta: tickDelta, injDelta: injDelta, keysDelta: keysDelta
  }};
  benchCheck("ticks_10k_throughput",
    tickDelta === TICKS && injDelta === TICKS && keysDelta === TICKS && tickMs < 500,
    fmt(tickMs, 2) + " ms / 10,000 ticks (" + fmt(usPerTick, 2) + " us/tick, " + fmt(tickBudgetPct, 3) + "% of 50ms budget; limit <500ms; hits=" + tickDelta + "/" + injDelta + "/" + keysDelta + ")");

  // 3. 1,000 simulated HUD frames (hudRender + HudRenderCallback + GuiGraphics.drawString + dirty-skip check)
  var HUD_FRAMES = 1000;
  var hudCtx = {{ rt: rt, tickDelta: 0.5, partialTick: 0.5, guiWidth: 427, guiHeight: 240, guiScale: 2, inWorld: true, screenOpen: false, paused: false }};
  // Initial render (must draw once)
  canvasStats.clearRects = 0; canvasStats.fillRects = 0; canvasStats.fillTexts = 0;
  B.renderHudOverlay(hudCtx);
  var initDraws = canvasStats.fillTexts;
  // Reset counters and run 1,000 identical steady frames (text unchanged -> canvas redraws should be skipped!)
  canvasStats.clearRects = 0; canvasStats.fillRects = 0; canvasStats.fillTexts = 0;
  var hudBefore = rt.getStatic(modCls, "hudCount");
  var tHud0 = nowMs();
  for (var hf = 0; hf < HUD_FRAMES; hf++) {{
    B.renderHudOverlay(hudCtx);
  }}
  var hudMs = nowMs() - tHud0;
  var hudDelta = rt.getStatic(modCls, "hudCount") - hudBefore;
  var steadyClearRects = canvasStats.clearRects;
  var steadyFillTexts = canvasStats.fillTexts;
  // Mutate tickCount once and render 1 dirty frame to verify canvas DOES redraw on change
  rt.putStatic(modCls, "tickCount", rt.getStatic(modCls, "tickCount") + 1);
  canvasStats.clearRects = 0; canvasStats.fillTexts = 0;
  B.renderHudOverlay(hudCtx);
  var dirtyFillTexts = canvasStats.fillTexts;
  var usPerHud = (hudMs * 1000) / HUD_FRAMES;
  var steadySkipped = steadyClearRects === 0 && steadyFillTexts === 0;
  metrics.hud1k = {{
    frames: HUD_FRAMES, ms: Number(hudMs.toFixed(2)), usPerFrame: Number(usPerHud.toFixed(2)),
    hudDelta: hudDelta, initDraws: initDraws, steadyClearRects: steadyClearRects,
    steadyFillTexts: steadyFillTexts, dirtyFillTexts: dirtyFillTexts, steadySkipped: steadySkipped
  }};
  benchCheck("hud_1k_frames_and_dirty_skip",
    initDraws > 0 && hudDelta === HUD_FRAMES && dirtyFillTexts > 0 && steadySkipped && hudMs < 250,
    fmt(hudMs, 2) + " ms / 1,000 frames (" + fmt(usPerHud, 2) + " us/frame; limit <250ms; steadyClearRects=" + steadyClearRects + ", steadyFillTexts=" + steadyFillTexts + ", dirtyFillTexts=" + dirtyFillTexts + ")");

  // 4. 10,000 @Mixin @ModifyReturnValue FOV calls (fovModifier)
  var FOV_CALLS = 10000;
  var fovCtx = {{ value: 70.0, returnValue: undefined, cancelled: false }};
  // Warmup
  for (var wf = 0; wf < 20; wf++) {{
    fovCtx.value = 70.0; fovCtx.returnValue = undefined;
    T.dispatchHook("fovModifier", fovCtx);
  }}
  var lastFov = 0;
  var tFov0 = nowMs();
  for (var fc = 0; fc < FOV_CALLS; fc++) {{
    fovCtx.value = 70.0;
    fovCtx.returnValue = undefined;
    fovCtx.cancelled = false;
    var fovOut = T.dispatchHook("fovModifier", fovCtx);
    lastFov = (typeof fovCtx.returnValue === "number") ? fovCtx.returnValue : (typeof fovOut === "number" ? fovOut : fovCtx.value);
  }}
  var fovMs = nowMs() - tFov0;
  var usPerFov = (fovMs * 1000) / FOV_CALLS;
  metrics.fov10k = {{
    calls: FOV_CALLS, ms: Number(fovMs.toFixed(2)), usPerCall: Number(usPerFov.toFixed(2)), lastFov: lastFov
  }};
  benchCheck("mixin_fov_10k_calls",
    Math.abs(lastFov - 35.0) < 0.01 && fovMs < 200,
    fmt(fovMs, 2) + " ms / 10,000 calls (" + fmt(usPerFov, 2) + " us/call; limit <200ms; fov=" + lastFov + ")");

  T.unloadMod("selfcheck_mod");

  var summary = {{ engine: {json.dumps(engine_kind)}, passed: passed.length, failed: failed.length, metrics: metrics, failures: failed }};
  if (failed.length === 0) {{
    console.log("LIVE_BENCH_PASS:" + JSON.stringify(summary));
  }} else {{
    console.log("LIVE_BENCH_FAIL:" + JSON.stringify(summary));
    if (typeof std !== "undefined" && std.exit) std.exit(1);
    if (typeof process !== "undefined" && process.exit) process.exit(1);
    throw new Error("Live benchmark failures: " + failed.join("; "));
  }}
}})();
"""

def run_live_js_benchmarks(jar_bytes: bytes) -> tuple:
    engine = find_native_js_engine()
    if engine is None:
        return None, "No native Linux JS engine found (skipped live JS benchmarks)"
    kind, bin_path = engine
    harness = build_live_js_bench_harness(WASM_GC_DIR / TRANSLATOR_FILE, WASM_GC_DIR / BRIDGE_FILE, jar_bytes, kind)
    with tempfile.NamedTemporaryFile("w", suffix=".js", encoding="utf-8", delete=False) as tf:
        tf.write(harness)
        harness_path = tf.name
    try:
        if kind == "qjs":
            cmd = [bin_path, "--std", harness_path]
        elif kind == "deno":
            cmd = [bin_path, "run", "--allow-read", harness_path]
        else:
            cmd = [bin_path, harness_path]
        proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=30)
        return (kind, bin_path, proc.returncode, proc.stdout), None
    finally:
        try:
            os.unlink(harness_path)
        except OSError:
            pass

def run_live_js_tests(jar_bytes: bytes, j25_jar_bytes: bytes = None) -> tuple:
    engine = find_native_js_engine()
    if engine is None:
        return None, "No native Linux JS engine found (skipped live JS execution; run on host Node/browser)"
    kind, bin_path = engine
    harness = build_live_js_harness(WASM_GC_DIR / TRANSLATOR_FILE, WASM_GC_DIR / BRIDGE_FILE, jar_bytes, kind, j25_jar_bytes=j25_jar_bytes)
    with tempfile.NamedTemporaryFile("w", suffix=".js", encoding="utf-8", delete=False) as tf:
        tf.write(harness)
        harness_path = tf.name
    try:
        if kind == "qjs":
            cmd = [bin_path, "--std", harness_path]
        elif kind == "deno":
            cmd = [bin_path, "run", "--allow-read", harness_path]
        else:
            cmd = [bin_path, harness_path]
        proc = subprocess.run(cmd, stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True, timeout=15)
        return (kind, bin_path, proc.returncode, proc.stdout), None
    finally:
        try:
            os.unlink(harness_path)
        except OSError:
            pass

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--wiring-only", action="store_true",
                        help="Only verify HTML/packager/staging wiring and synthetic JAR builder")
    parser.add_argument("--skip-wiring-check", action="store_true",
                        help="Skip index.html/stage_site.py/make_offline.py wiring assertions")
    parser.add_argument("--skip-sync-check", action="store_true",
                        help="Skip javascript-wasm-gc/ sync check")
    parser.add_argument("--emit-jar", type=Path,
                        help="Optional path to write the synthetic Java 21 Fabric .jar fixture")
    parser.add_argument("--emit-js-harness", type=Path,
                        help="Optional path to write the standalone JS verification harness")
    args = parser.parse_args()

    if not args.skip_wiring_check:
        print("=== 1. HTML / Packager / Staging Wiring Checks ===")
        for line in check_wiring_and_packaging():
            print("  [PASS]", line)
    else:
        print("=== 1. HTML / Packager / Staging Wiring Checks (SKIPPED via --skip-wiring-check) ===")

    print("=== 2. Synthetic Java 21 Binary Fabric .jar Fixture (DEFLATE) ===")
    jar_bytes, parsed_classes = build_synthetic_fabric_jar()
    for info in parsed_classes:
        print(
            f"  [PASS] {info['class']}.class (Java 21 major={info['major']}, "
            f"cp={info['cp_count']}, fields={info['fields']}, methods={len(info['methods'])}, "
            f"attrs={info['class_attrs']}, {info['bytes']} B)"
        )
    print(f"  [PASS] Synthetic Fabric JAR assembled in memory: {len(jar_bytes)} bytes, sha256={hashlib.sha256(jar_bytes).hexdigest()[:12]}")
    j25_jar_bytes, j25_parsed = build_java25_regression_jar()
    print(f"  [PASS] Synthetic Java 25 (major 69) Multi-Release regression JAR: {len(j25_parsed)} verified classes, {len(j25_jar_bytes)} bytes")
    if args.emit_jar:
        args.emit_jar.write_bytes(jar_bytes)
        print(f"  [INFO] Wrote fixture JAR to {args.emit_jar}")

    if args.wiring_only:
        print("JVM_TRANSLATOR_WIRING_PASS")
        return 0

    print("=== 3. Translator, Bridge, CSS, Java Sources & make_offline.py 4-Format Dry Run ===")
    for line in check_css_and_java_mod_sources():
        print("  [PASS]", line)
    for line in check_js_files_and_offline_dry_run(skip_sync_check=args.skip_sync_check):
        print("  [PASS]", line)

    if args.emit_js_harness:
        harness = build_live_js_harness(WASM_GC_DIR / TRANSLATOR_FILE, WASM_GC_DIR / BRIDGE_FILE, jar_bytes, "host", j25_jar_bytes=j25_jar_bytes)
        args.emit_js_harness.write_text(harness, encoding="utf-8")
        print(f"  [INFO] Wrote standalone JS harness to {args.emit_js_harness}")

    print("=== 4. Live Native Linux JS Runtime Execution ===")
    result, skip_reason = run_live_js_tests(jar_bytes, j25_jar_bytes=j25_jar_bytes)
    if skip_reason:
        print("  [SKIP]", skip_reason)
    else:
        kind, bin_path, rc, out = result
        print(f"  [INFO] Engine: {kind} ({bin_path}), exit={rc}")
        for ln in out.splitlines():
            print("   ", ln)
        assert rc == 0, f"Live JS execution failed with exit code {rc}"
        assert "LIVE_SELFCHECK_PASS:" in out, "Live JS execution did not emit LIVE_SELFCHECK_PASS marker"
        print("  [PASS] Live end-to-end JVM -> JS execution succeeded")

    print("=== 5. Live QuickJS Performance Benchmark ===")
    bench_result, bench_skip = run_live_js_benchmarks(jar_bytes)
    if bench_skip:
        print("  [SKIP]", bench_skip)
    else:
        b_kind, b_path, b_rc, b_out = bench_result
        print(f"  [INFO] Engine: {b_kind} ({b_path}), exit={b_rc}")
        for ln in b_out.splitlines():
            print("   ", ln)
        assert b_rc == 0, f"Live JS performance benchmark failed with exit code {b_rc}"
        assert "LIVE_BENCH_PASS:" in b_out, "Live JS benchmark did not emit LIVE_BENCH_PASS marker"
        print("  [PASS] Live QuickJS performance benchmarks succeeded")

    print("JVM_TRANSLATOR_SELFCHECK_PASS")
    return 0

if __name__ == "__main__":
    sys.exit(main())
