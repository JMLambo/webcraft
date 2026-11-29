// minecraft-web
//! A shader pack program as the engine's GLSL translator leaves it (GLSL ES 3.00, preprocessed,
//! one vertex and one fragment stage) rewritten into the Vulkan-flavoured GLSL 450 naga reads.
//!
//! - Loose uniforms move into one std140 block at binding 0, the same in both stages
//!   (`bool` is stored as an `int`, `mat2` is stored as a `vec4`).
//! - Each sampler becomes a texture at binding 2 + 2n and a sampler object at 3 + 2n, joined
//!   again where it is used (`sampler2D(t, s)`) or passed as two arguments to the pack's functions.
//! - Vertex-stage implicit-derivative texture calls (`texture`, `textureProj`, `textureOffset`,
//!   `textureProjOffset`) are rewritten to explicit-LOD (`textureLod(..., 0.0)`, etc.) so WGSL
//!   accepts them in the vertex stage.
//! - Attributes, varyings and fragment outputs get explicit locations; a matrix or array varying
//!   travels as one location per column or element.
//! - The pack's `main` becomes `mcw_main`; ours calls it and, in the vertex stage, negates clip y
//!   (targets keep OpenGL's row order, as the vanilla WGSL bundle does) and maps clip z from
//!   OpenGL's [-w, w] to [0, w], so stored depth is OpenGL's window depth.
//! - Functions `main` cannot reach are dropped before naga sees them.
//!
//! Every edit keeps the line count, so naga's line numbers are the input's.

use std::collections::{HashMap, HashSet};
use std::fmt::Write;

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Kind {
    Ident,
    Num,
    Punct,
    Directive,
}

#[derive(Clone, Copy, Debug)]
struct Tok {
    k: Kind,
    s: usize,
    e: usize,
}

fn lex(src: &str) -> Vec<Tok> {
    let b = src.as_bytes();
    let mut out = Vec::with_capacity(b.len() / 4);
    let mut i = 0;
    let mut line_start = true;
    while i < b.len() {
        let c = b[i];
        if c == b'\n' {
            line_start = true;
            i += 1;
            continue;
        }
        if c == b' ' || c == b'\t' || c == b'\r' {
            i += 1;
            continue;
        }
        if c == b'/' && i + 1 < b.len() && b[i + 1] == b'/' {
            while i < b.len() && b[i] != b'\n' {
                i += 1;
            }
            continue;
        }
        if c == b'/' && i + 1 < b.len() && b[i + 1] == b'*' {
            i += 2;
            while i + 1 < b.len() && !(b[i] == b'*' && b[i + 1] == b'/') {
                i += 1;
            }
            i = (i + 2).min(b.len());
            continue;
        }
        if c == b'#' && line_start {
            let s = i;
            while i < b.len() && b[i] != b'\n' {
                i += 1;
            }
            out.push(Tok { k: Kind::Directive, s, e: i });
            continue;
        }
        line_start = false;
        if c.is_ascii_alphabetic() || c == b'_' {
            let s = i;
            while i < b.len() && (b[i].is_ascii_alphanumeric() || b[i] == b'_') {
                i += 1;
            }
            out.push(Tok { k: Kind::Ident, s, e: i });
            continue;
        }
        if c.is_ascii_digit() || (c == b'.' && i + 1 < b.len() && b[i + 1].is_ascii_digit()) {
            let s = i;
            let hex = c == b'0' && i + 1 < b.len() && (b[i + 1] == b'x' || b[i + 1] == b'X');
            i += 1;
            while i < b.len() {
                let d = b[i];
                if d.is_ascii_alphanumeric() || d == b'.' || d == b'_' {
                    i += 1;
                } else if (d == b'+' || d == b'-') && !hex && (b[i - 1] == b'e' || b[i - 1] == b'E') {
                    i += 1;
                } else {
                    break;
                }
            }
            out.push(Tok { k: Kind::Num, s, e: i });
            continue;
        }
        out.push(Tok { k: Kind::Punct, s: i, e: i + 1 });
        i += 1;
    }
    out
}

const QUALIFIERS: [&str; 14] = [
    "uniform", "in", "out", "flat", "smooth", "noperspective", "centroid", "invariant", "highp", "mediump", "lowp", "const", "precise",
    "inout",
];
/// Words that come right before an identifier without declaring it.
const NOT_TYPES: [&str; 20] = [
    "return", "else", "case", "do", "in", "out", "inout", "const", "highp", "mediump", "lowp", "flat", "smooth", "uniform", "precise",
    "invariant", "discard", "centroid", "noperspective", "struct",
];

#[derive(Clone, Debug)]
pub struct Uniform {
    pub name: String,
    pub ty: String,
    /// Elements, 0 when it is not an array.
    pub count: u32,
    pub offset: u32,
}

#[derive(Clone, Debug)]
pub struct Sampler {
    pub name: String,
    pub ty: String,
    pub binding: u32,
}

#[derive(Clone, Debug)]
pub struct Located {
    pub name: String,
    pub ty: String,
    pub location: u32,
}

#[derive(Clone, Debug)]
struct Decl {
    name: String,
    ty: String,
    array: String,
}

#[derive(Clone, Debug)]
struct Io {
    name: String,
    ty: String,
    array: String,
    interp: String,
    location: Option<u32>,
}

#[derive(Clone, Copy, Debug, PartialEq)]
enum ItemKind {
    Directive,
    Precision,
    Uniform,
    /// A named uniform block (the game's own: `iris_Globals`, `iris_ChunkSection`...).
    Block,
    In,
    Out,
    Function,
    Other,
}

#[derive(Clone, Debug)]
struct Item {
    a: usize,
    b: usize,
    kind: ItemKind,
    /// Where the declarators of a uniform or in/out item start.
    decl: usize,
    ty: String,
    interp: String,
    location: Option<u32>,
    /// A function's name token, and the tokens of its parameter list's parentheses.
    name: usize,
    open: usize,
    close: usize,
    /// A function definition's body braces.
    body: Option<(usize, usize)>,
}

struct Scan<'a> {
    src: &'a str,
    toks: Vec<Tok>,
    items: Vec<Item>,
    uniforms: Vec<Decl>,
    samplers: Vec<Decl>,
    ins: Vec<Io>,
    outs: Vec<Io>,
    blocks: Vec<String>,
    functions: HashSet<String>,
}

impl<'a> Scan<'a> {
    fn text(&self, i: usize) -> &'a str {
        match self.toks.get(i) {
            Some(t) => &self.src[t.s..t.e],
            None => "",
        }
    }

    fn is_ident(&self, i: usize) -> bool {
        self.toks.get(i).is_some_and(|t| t.k == Kind::Ident)
    }

    /// The token closing the bracket that opens at `i`.
    fn matching(&self, i: usize) -> usize {
        let (open, close) = match self.text(i) {
            "(" => ("(", ")"),
            "[" => ("[", "]"),
            _ => ("{", "}"),
        };
        let mut depth = 0i32;
        let mut j = i;
        while j < self.toks.len() {
            let t = self.text(j);
            if t == open {
                depth += 1;
            } else if t == close {
                depth -= 1;
                if depth == 0 {
                    return j;
                }
            }
            j += 1;
        }
        self.toks.len().saturating_sub(1)
    }

    fn new(src: &'a str) -> Result<Scan<'a>, String> {
        let mut s = Scan {
            src,
            toks: lex(src),
            items: Vec::new(),
            uniforms: Vec::new(),
            samplers: Vec::new(),
            ins: Vec::new(),
            outs: Vec::new(),
            blocks: Vec::new(),
            functions: HashSet::new(),
        };
        let n = s.toks.len();
        let mut i = 0;
        while i < n {
            if s.toks[i].k == Kind::Directive {
                let item = s.blank_item(i, i, ItemKind::Directive);
                s.items.push(item);
                i += 1;
                continue;
            }
            let start = i;
            let mut depth = 0i32;
            let mut j = i;
            let mut end = n - 1;
            let mut body = None;
            while j < n {
                match s.text(j) {
                    "(" | "[" => depth += 1,
                    ")" | "]" => depth -= 1,
                    ";" if depth == 0 => {
                        end = j;
                        break;
                    }
                    "{" if depth == 0 => {
                        let k = s.matching(j);
                        if j > start && s.text(j - 1) == ")" {
                            body = Some((j, k));
                            end = k;
                        } else {
                            let mut m = k + 1;
                            let mut d2 = 0i32;
                            while m < n {
                                match s.text(m) {
                                    "(" | "[" => d2 += 1,
                                    ")" | "]" => d2 -= 1,
                                    ";" if d2 == 0 => break,
                                    _ => {}
                                }
                                m += 1;
                            }
                            end = m.min(n - 1);
                        }
                        break;
                    }
                    _ => {}
                }
                j += 1;
            }
            let item = s.classify(start, end, body)?;
            s.items.push(item);
            i = end + 1;
        }
        Ok(s)
    }

    fn blank_item(&self, a: usize, b: usize, kind: ItemKind) -> Item {
        Item { a, b, kind, decl: a, ty: String::new(), interp: String::new(), location: None, name: a, open: a, close: a, body: None }
    }

    fn classify(&mut self, a: usize, b: usize, body: Option<(usize, usize)>) -> Result<Item, String> {
        let mut item = self.blank_item(a, b, ItemKind::Other);
        item.body = body;
        if self.text(a) == "precision" {
            item.kind = ItemKind::Precision;
            return Ok(item);
        }
        let mut p = a;
        let mut quals: Vec<&str> = Vec::new();
        while p <= b {
            let t = self.text(p);
            if t == "layout" && self.text(p + 1) == "(" {
                let close = self.matching(p + 1);
                let mut q = p + 2;
                while q + 2 < close {
                    if self.text(q) == "location" && self.text(q + 1) == "=" {
                        item.location = self.text(q + 2).parse().ok();
                    }
                    q += 1;
                }
                p = close + 1;
            } else if QUALIFIERS.contains(&t) {
                quals.push(t);
                p += 1;
            } else {
                break;
            }
        }
        if p > b || !self.is_ident(p) {
            return Ok(item);
        }
        let ty = self.text(p);
        let uniform = quals.contains(&"uniform");
        let io = if quals.contains(&"in") {
            Some(ItemKind::In)
        } else if quals.contains(&"out") {
            Some(ItemKind::Out)
        } else {
            None
        };
        if uniform && self.text(p + 1) == "{" {
            item.kind = ItemKind::Block;
            item.ty = ty.to_string();
            item.name = p;
            self.blocks.push(ty.to_string());
            return Ok(item);
        }
        if uniform || io.is_some() {
            if ty == "struct" || self.text(p + 1) == "{" {
                return Err(format!("line {}: interface blocks and struct declarations in a uniform are not supported", self.line_of(a)));
            }
            item.kind = if uniform { ItemKind::Uniform } else { io.unwrap() };
            item.ty = ty.to_string();
            item.decl = p + 1;
            item.interp = quals.iter().filter(|q| matches!(**q, "flat" | "smooth" | "noperspective" | "centroid")).map(|q| format!("{q} ")).collect();
            let mut type_array = String::new();
            if self.text(p + 1) == "[" {
                let close = self.matching(p + 1);
                type_array = self.src[self.toks[p + 1].s..self.toks[close].e].to_string();
                item.decl = close + 1;
            }
            for (name, array) in self.declarators(item.decl, b) {
                let array = if array.is_empty() { type_array.clone() } else { array };
                if uniform {
                    let d = Decl { name, ty: item.ty.clone(), array };
                    if is_sampler(&item.ty) {
                        self.samplers.push(d);
                    } else {
                        self.uniforms.push(d);
                    }
                } else {
                    let d = Io { name, ty: item.ty.clone(), array, interp: item.interp.clone(), location: item.location };
                    if io == Some(ItemKind::In) {
                        self.ins.push(d);
                    } else {
                        self.outs.push(d);
                    }
                }
            }
            return Ok(item);
        }
        if self.is_ident(p + 1) && self.text(p + 2) == "(" {
            item.kind = ItemKind::Function;
            item.name = p + 1;
            item.open = p + 2;
            item.close = self.matching(p + 2);
            let name = self.text(p + 1).to_string();
            self.functions.insert(name);
        }
        Ok(item)
    }

    fn declarators(&self, mut p: usize, b: usize) -> Vec<(String, String)> {
        let mut out = Vec::new();
        while p <= b && self.is_ident(p) {
            let name = self.text(p).to_string();
            p += 1;
            let mut array = String::new();
            if p <= b && self.text(p) == "[" {
                let close = self.matching(p);
                array = self.src[self.toks[p].s..self.toks[close].e].to_string();
                p = close + 1;
            }
            if p <= b && self.text(p) == "=" {
                let mut d = 0i32;
                while p <= b {
                    match self.text(p) {
                        "(" | "[" => d += 1,
                        ")" | "]" => d -= 1,
                        "," | ";" if d == 0 => break,
                        _ => {}
                    }
                    p += 1;
                }
            }
            out.push((name, array));
            if p <= b && self.text(p) == "," {
                p += 1;
                continue;
            }
            break;
        }
        out
    }

    fn line_of(&self, tok: usize) -> usize {
        let at = self.toks.get(tok).map_or(0, |t| t.s);
        self.src[..at].matches('\n').count() + 1
    }

    /// The names of the functions `main` reaches.
    fn reachable(&self) -> HashSet<String> {
        let mut calls: HashMap<&str, HashSet<&str>> = HashMap::new();
        for item in &self.items {
            if item.kind != ItemKind::Function {
                continue;
            }
            let Some((open, close)) = item.body else { continue };
            let set = calls.entry(self.text(item.name)).or_default();
            for t in open..close {
                if self.is_ident(t) && self.text(t + 1) == "(" && self.functions.contains(self.text(t)) {
                    set.insert(self.text(t));
                }
            }
        }
        let mut seen: HashSet<String> = HashSet::new();
        let mut todo = vec!["main"];
        while let Some(name) = todo.pop() {
            if !seen.insert(name.to_string()) {
                continue;
            }
            if let Some(next) = calls.get(name) {
                todo.extend(next.iter().copied());
            }
        }
        seen
    }
}

pub fn is_sampler(ty: &str) -> bool {
    ty.starts_with("sampler") || ty.starts_with("isampler") || ty.starts_with("usampler")
}

/// A sampler type's texture type and sampler object type.
fn split_types(ty: &str) -> (String, &'static str) {
    let shadow = ty.ends_with("Shadow");
    let base = ty.strip_suffix("Shadow").unwrap_or(ty);
    let (prefix, rest) = match base.as_bytes()[0] {
        b'i' => ("i", &base[1..]),
        b'u' => ("u", &base[1..]),
        _ => ("", base),
    };
    (format!("{prefix}texture{}", &rest["sampler".len()..]), if shadow { "samplerShadow" } else { "sampler" })
}

/// Size, alignment and locations of a uniform or varying type.
/// `mat2` is stored as a `vec4` in `mcw_Uniforms` (16-byte size & alignment) because Naga's
/// std140 GLSL frontend rejects two-row matrices in uniform blocks; final member offsets are
/// read directly from Naga's validated `mcw_Uniforms` struct.
fn type_info(ty: &str) -> Option<(u32, u32, u32)> {
    Some(match ty {
        "float" | "int" | "uint" | "bool" => (4, 4, 1),
        "vec2" | "ivec2" | "uvec2" | "bvec2" => (8, 8, 1),
        "vec3" | "ivec3" | "uvec3" | "bvec3" => (12, 16, 1),
        "vec4" | "ivec4" | "uvec4" | "bvec4" => (16, 16, 1),
        "mat2" => (16, 16, 2),
        "mat3" => (48, 16, 3),
        "mat4" => (64, 16, 4),
        _ => return None,
    })
}

fn column_type(ty: &str) -> Option<&'static str> {
    Some(match ty {
        "mat2" => "vec2",
        "mat3" => "vec3",
        "mat4" => "vec4",
        _ => return None,
    })
}

fn array_len(array: &str, what: &str) -> Result<u32, String> {
    if array.is_empty() {
        return Ok(0);
    }
    array
        .trim_matches(|c| c == '[' || c == ']' || c == ' ')
        .parse()
        .map_err(|_| format!("{what}: array size {array} is not an integer literal"))
}

/// The parts one varying travels as: itself, or one per matrix column or array element.
struct Parts {
    /// The type of each part.
    ty: String,
    count: u32,
    /// "[i]" for an array or matrix, "" for a plain varying.
    composite: bool,
}

fn parts(io: &Io) -> Result<Parts, String> {
    let n = array_len(&io.array, &io.name)?;
    if let Some(col) = column_type(&io.ty) {
        if n != 0 {
            return Err(format!("varying {}: arrays of matrices are not supported", io.name));
        }
        let cols = type_info(&io.ty).unwrap().2;
        return Ok(Parts { ty: col.to_string(), count: cols, composite: true });
    }
    if n != 0 {
        return Ok(Parts { ty: io.ty.clone(), count: n, composite: true });
    }
    Ok(Parts { ty: io.ty.clone(), count: 1, composite: false })
}

pub struct Adapted {
    pub vertex: String,
    pub fragment: String,
    pub uniforms: Vec<Uniform>,
    pub uniform_size: u32,
    /// Named uniform blocks and their bindings.
    pub blocks: Vec<(String, u32)>,
    pub samplers: Vec<Sampler>,
    pub attributes: Vec<Located>,
    pub outputs: Vec<Located>,
    pub varying_locations: u32,
}

pub const UNIFORM_BINDING: u32 = 0;
pub const FIRST_SAMPLER_BINDING: u32 = 2;
/// Named uniform blocks sit above every sampler pair.
pub const FIRST_BLOCK_BINDING: u32 = 96;

pub fn adapt(vertex: &str, fragment: &str) -> Result<Adapted, String> {
    let vs = Scan::new(vertex).map_err(|e| format!("vertex {e}"))?;
    let fs = Scan::new(fragment).map_err(|e| format!("fragment {e}"))?;

    // One uniform block for both stages.
    let mut uniforms: Vec<Uniform> = Vec::new();
    let mut offset = 0u32;
    for (stage, scan) in [("vertex", &vs), ("fragment", &fs)] {
        for d in &scan.uniforms {
            if let Some(seen) = uniforms.iter().find(|u| u.name == d.name) {
                if seen.ty != d.ty {
                    return Err(format!("uniform {} is {} in one stage and {} in the other", d.name, seen.ty, d.ty));
                }
                continue;
            }
            let Some((size, align, _)) = type_info(&d.ty) else {
                return Err(format!("{stage}: uniform {} has unsupported type {}", d.name, d.ty));
            };
            if d.ty.starts_with("bvec") {
                return Err(format!("{stage}: uniform {} has unsupported type {}", d.name, d.ty));
            }
            let count = array_len(&d.array, &d.name)?;
            if d.ty == "mat2" && count > 0 {
                return Err(format!("{stage}: uniform array {} of mat2 is not supported", d.name));
            }
            let (size, align) = if count == 0 {
                (size, align)
            } else {
                if align != 16 {
                    return Err(format!("{stage}: uniform array {} of {} is not supported", d.name, d.ty));
                }
                let stride = size.div_ceil(16) * 16;
                (stride * count, 16)
            };
            offset = offset.div_ceil(align) * align;
            uniforms.push(Uniform { name: d.name.clone(), ty: d.ty.clone(), count, offset });
            offset += size;
        }
    }
    let uniform_size = offset.div_ceil(16) * 16;

    let mut blocks: Vec<(String, u32)> = Vec::new();
    for scan in [&vs, &fs] {
        for name in &scan.blocks {
            if !blocks.iter().any(|b| &b.0 == name) {
                let binding = FIRST_BLOCK_BINDING + blocks.len() as u32;
                blocks.push((name.clone(), binding));
            }
        }
    }

    let mut samplers: Vec<Sampler> = Vec::new();
    for scan in [&vs, &fs] {
        for d in &scan.samplers {
            if !d.array.is_empty() {
                return Err(format!("sampler array {} is not supported", d.name));
            }
            if let Some(seen) = samplers.iter().find(|s| s.name == d.name) {
                if seen.ty != d.ty {
                    return Err(format!("sampler {} is {} in one stage and {} in the other", d.name, seen.ty, d.ty));
                }
                continue;
            }
            let binding = FIRST_SAMPLER_BINDING + 2 * samplers.len() as u32;
            if binding + 1 >= FIRST_BLOCK_BINDING {
                return Err(format!("more than {} samplers", (FIRST_BLOCK_BINDING - FIRST_SAMPLER_BINDING) / 2));
            }
            samplers.push(Sampler { name: d.name.clone(), ty: d.ty.clone(), binding });
        }
    }

    // Varyings: a location per part, in the vertex stage's order.
    let mut varying_at: HashMap<String, u32> = HashMap::new();
    let mut next = 0u32;
    for out in &vs.outs {
        let p = parts(out)?;
        varying_at.insert(out.name.clone(), next);
        next += p.count;
    }
    let varying_locations = next;

    let mut attributes: Vec<Located> = Vec::new();
    let taken: HashSet<u32> = vs.ins.iter().filter_map(|i| i.location).collect();
    let mut free = 0u32;
    for input in &vs.ins {
        let location = match input.location {
            Some(l) => l,
            None => {
                while taken.contains(&free) {
                    free += 1;
                }
                free += 1;
                free - 1
            }
        };
        attributes.push(Located { name: input.name.clone(), ty: input.ty.clone(), location });
    }
    let mut outputs: Vec<Located> = Vec::new();
    let taken: HashSet<u32> = fs.outs.iter().filter_map(|o| o.location).collect();
    let mut free = 0u32;
    for out in &fs.outs {
        let location = match out.location {
            Some(l) => l,
            None => {
                while taken.contains(&free) {
                    free += 1;
                }
                free += 1;
                free - 1
            }
        };
        outputs.push(Located { name: out.name.clone(), ty: out.ty.clone(), location });
    }

    let shared = Shared { uniforms: &uniforms, blocks: &blocks, samplers: &samplers, varying_at: &varying_at, attributes: &attributes, outputs: &outputs };
    let vertex = rewrite(&vs, true, &shared).map_err(|e| format!("vertex {e}"))?;
    let fragment = rewrite(&fs, false, &shared).map_err(|e| format!("fragment {e}"))?;
    Ok(Adapted { vertex, fragment, uniforms, uniform_size, blocks, samplers, attributes, outputs, varying_locations })
}

struct Shared<'a> {
    uniforms: &'a [Uniform],
    blocks: &'a [(String, u32)],
    samplers: &'a [Sampler],
    varying_at: &'a HashMap<String, u32>,
    attributes: &'a [Located],
    outputs: &'a [Located],
}

struct Edits<'a> {
    src: &'a str,
    list: Vec<(usize, usize, String)>,
}

impl Edits<'_> {
    /// Replaces a range, keeping its line breaks so later lines keep their numbers.
    fn replace(&mut self, s: usize, e: usize, with: String) {
        let breaks = self.src[s..e].matches('\n').count();
        let mut text = with.replace('\n', " ");
        for _ in 0..breaks {
            text.push('\n');
        }
        self.list.push((s, e, text));
    }

    fn apply(mut self) -> String {
        // At one position: insertions first, then the widest replacement (the ones inside it are dropped).
        self.list.sort_by_key(|e| (e.0, e.1 != e.0, std::cmp::Reverse(e.1)));
        let mut out = String::with_capacity(self.src.len() + 4096);
        let mut at = 0;
        for (s, e, text) in self.list {
            if s < at {
                continue;
            }
            out.push_str(&self.src[at..s]);
            out.push_str(&text);
            at = e;
        }
        out.push_str(&self.src[at..]);
        out
    }
}

fn rewrite(scan: &Scan, vertex: bool, shared: &Shared) -> Result<String, String> {
    let mut edits = Edits { src: scan.src, list: Vec::new() };
    let own_uniforms: HashSet<&str> = scan.uniforms.iter().map(|d| d.name.as_str()).collect();
    let bools: HashSet<&str> = shared.uniforms.iter().filter(|u| u.ty == "bool" && own_uniforms.contains(u.name.as_str())).map(|u| u.name.as_str()).collect();
    let mat2s: HashSet<&str> = shared.uniforms.iter().filter(|u| u.ty == "mat2" && u.count == 0 && own_uniforms.contains(u.name.as_str())).map(|u| u.name.as_str()).collect();
    let own_samplers: HashMap<&str, &str> = scan.samplers.iter().map(|d| (d.name.as_str(), d.ty.as_str())).collect();
    let reachable = scan.reachable();
    // Every name the reachable functions mention: naga makes an entry point input of each `in`
    // it is shown, and a pipeline must then feed it, so the ones nothing reads stay plain globals.
    let mut used: HashSet<&str> = HashSet::new();
    for item in &scan.items {
        if item.kind != ItemKind::Function || !reachable.contains(scan.text(item.name)) {
            continue;
        }
        if let Some((open, close)) = item.body {
            used.extend((open..close).filter(|&t| scan.is_ident(t)).map(|t| scan.text(t)));
        }
    }
    let mut polyfills: HashSet<&'static str> = HashSet::new();
    let mut before_main = String::new();
    let mut after_main = String::new();
    let mut have_version = false;
    let mut have_main = false;

    for item in &scan.items {
        let (s, e) = (scan.toks[item.a].s, scan.toks[item.b].e);
        match item.kind {
            ItemKind::Directive => {
                if scan.text(item.a).trim_start_matches('#').trim_start().starts_with("version") {
                    edits.replace(s, e, "#version 450".into());
                    have_version = true;
                }
            }
            ItemKind::Precision => edits.replace(s, e, String::new()),
            ItemKind::Uniform => {
                let mut text = String::new();
                if is_sampler(&item.ty) {
                    for (name, _) in scan.declarators(item.decl, item.b) {
                        let smp = shared.samplers.iter().find(|x| x.name == name).unwrap();
                        let (tex_ty, smp_ty) = split_types(&smp.ty);
                        write!(
                            text,
                            "layout(set = 0, binding = {}) uniform {tex_ty} {name}_t; layout(set = 0, binding = {}) uniform {smp_ty} {name}_s; ",
                            smp.binding,
                            smp.binding + 1
                        )
                        .unwrap();
                    }
                }
                edits.replace(s, e, text);
            }
            ItemKind::Block => {
                let binding = shared.blocks.iter().find(|b| b.0 == item.ty).unwrap().1;
                edits.replace(s, scan.toks[item.name].s, format!("layout(std140, set = 0, binding = {binding}) uniform "));
            }
            ItemKind::In | ItemKind::Out => {
                let input = item.kind == ItemKind::In;
                let mut text = String::new();
                for (name, array) in scan.declarators(item.decl, item.b) {
                    let io = Io { name: name.clone(), ty: item.ty.clone(), array, interp: item.interp.clone(), location: item.location };
                    if input && !used.contains(name.as_str()) {
                        write!(text, "{} {name}{}; ", io.ty, io.array).unwrap();
                        continue;
                    }
                    if vertex == input {
                        // an attribute, or a fragment output
                        let list = if vertex { shared.attributes } else { shared.outputs };
                        let location = list.iter().find(|l| l.name == name).unwrap().location;
                        let dir = if input { "in" } else { "out" };
                        write!(text, "layout(location = {location}) {}{dir} {} {name}{}; ", io.interp, io.ty, io.array).unwrap();
                        continue;
                    }
                    let Some(&location) = shared.varying_at.get(&name) else {
                        // a fragment input the vertex stage does not write
                        write!(text, "{} {name}{}; ", io.ty, io.array).unwrap();
                        continue;
                    };
                    let p = parts(&io)?;
                    let dir = if input { "in" } else { "out" };
                    if !p.composite {
                        write!(text, "layout(location = {location}) {}{dir} {} {name}; ", io.interp, io.ty).unwrap();
                        continue;
                    }
                    write!(text, "{} {name}{}; ", io.ty, io.array).unwrap();
                    for i in 0..p.count {
                        write!(text, "layout(location = {}) {}{dir} {} mcw_v_{name}_{i}; ", location + i, io.interp, p.ty).unwrap();
                        if input {
                            write!(before_main, "{name}[{i}] = mcw_v_{name}_{i}; ").unwrap();
                        } else {
                            write!(after_main, "mcw_v_{name}_{i} = {name}[{i}]; ").unwrap();
                        }
                    }
                }
                edits.replace(s, e, text);
            }
            ItemKind::Function => {
                let name = scan.text(item.name);
                if !reachable.contains(name) {
                    edits.replace(s, e, String::new());
                    continue;
                }
                if name == "main" {
                    have_main = true;
                    let t = scan.toks[item.name];
                    edits.replace(t.s, t.e, "mcw_main".into());
                }
                function(scan, item, vertex, &own_samplers, &bools, &mat2s, &mut edits, &mut polyfills);
            }
            ItemKind::Other => {}
        }
    }
    if !have_main {
        return Err("has no main".into());
    }

    // Our declarations go in front of the first thing that is not a directive, on its line.
    let mut header = String::new();
    if !have_version {
        return Err("has no #version line".into());
    }
    if !shared.uniforms.is_empty() {
        write!(header, "layout(std140, set = 0, binding = {UNIFORM_BINDING}) uniform mcw_Uniforms {{ ").unwrap();
        for u in shared.uniforms {
            let ty = match u.ty.as_str() {
                "bool" => "int",
                "mat2" => "vec4",
                other => other,
            };
            let name = if !own_uniforms.contains(u.name.as_str()) {
                format!("mcw_x_{}", u.name)
            } else if u.ty == "bool" {
                format!("mcw_b_{}", u.name)
            } else if u.ty == "mat2" {
                format!("mcw_m2_{}", u.name)
            } else {
                u.name.clone()
            };
            if u.count == 0 {
                write!(header, "{ty} {name}; ").unwrap();
            } else {
                write!(header, "{ty} {name}[{}]; ", u.count).unwrap();
            }
        }
        header.push_str("}; ");
    }
    for (name, _) in POLYFILLS {
        if polyfills.contains(name) {
            polyfill(name, &mut header);
        }
    }
    if let Some(first) = scan.items.iter().find(|i| i.kind != ItemKind::Directive) {
        let at = scan.toks[first.a].s;
        edits.list.push((at, at, header));
    }
    let mut out = edits.apply();
    if vertex {
        write!(
            out,
            "\nvoid main() {{ {before_main}mcw_main(); {after_main}gl_Position.y = -gl_Position.y; gl_Position.z = (gl_Position.z + gl_Position.w) * 0.5; }}\n"
        )
        .unwrap();
    } else {
        write!(out, "\nvoid main() {{ {before_main}mcw_main(); {after_main}}}\n").unwrap();
    }
    Ok(out)
}

/// Built-ins the pack may call that naga's GLSL frontend or WGSL lack, written in GLSL as
/// `mcw_<name>`. A pack's own function of the same name wins.
const POLYFILLS: [(&str, &str); 3] = [
    // WGSL has neither (and its compilers may assume such values never occur): read the bits.
    ("isnan", ">"),
    ("isinf", "=="),
    ("modf", ""),
];

fn polyfill(name: &str, out: &mut String) {
    match name {
        "isnan" | "isinf" => {
            let (scalar, vector) = if name == "isnan" { (">", "greaterThan") } else { ("==", "equal") };
            write!(out, "bool mcw_{name}(float x) {{ return (floatBitsToUint(x) & 0x7fffffffu) {scalar} 0x7f800000u; }} ").unwrap();
            for n in 2..=4 {
                write!(out, "bvec{n} mcw_{name}(vec{n} x) {{ return {vector}(floatBitsToUint(x) & uvec{n}(0x7fffffffu), uvec{n}(0x7f800000u)); }} ").unwrap();
            }
        }
        "modf" => {
            out.push_str("float mcw_modf(float x, out float i) { i = trunc(x); return x - i; } ");
            for n in 2..=4 {
                write!(out, "vec{n} mcw_modf(vec{n} x, out vec{n} i) {{ i = trunc(x); return x - i; }} ").unwrap();
            }
        }
        _ => {}
    }
}

/// Top-level comma token indices inside a parenthesised argument list `(open .. close)`.
fn call_arg_commas(scan: &Scan, open: usize, close: usize) -> Vec<usize> {
    let mut commas = Vec::new();
    let mut depth = 0i32;
    for q in (open + 1)..close {
        match scan.text(q) {
            "(" | "[" => depth += 1,
            ")" | "]" => depth -= 1,
            "," if depth == 0 => commas.push(q),
            _ => {}
        }
    }
    commas
}

/// Rewrites one reachable function: sampler parameters and uses, `bool`/`mat2` uniforms,
/// vertex-stage implicit-derivative texture calls, and built-ins whose names differ.
#[allow(clippy::too_many_arguments)]
fn function(
    scan: &Scan,
    item: &Item,
    vertex: bool,
    samplers: &HashMap<&str, &str>,
    bools: &HashSet<&str>,
    mat2s: &HashSet<&str>,
    edits: &mut Edits,
    polyfills: &mut HashSet<&'static str>,
) {
    let mut local_samplers: HashMap<&str, &str> = HashMap::new();
    let mut scopes: Vec<HashSet<&str>> = vec![HashSet::new()];

    // parameters
    let mut p = item.open + 1;
    while p < item.close {
        let mut q = p;
        let mut depth = 0i32;
        while q < item.close {
            match scan.text(q) {
                "(" | "[" => depth += 1,
                ")" | "]" => depth -= 1,
                "," if depth == 0 => break,
                _ => {}
            }
            q += 1;
        }
        // p..q is one parameter: [qualifiers] type name [array]
        let mut name = None;
        let mut ty = None;
        for t in p..q {
            if scan.text(t) == "[" {
                break;
            }
            if scan.is_ident(t) && !QUALIFIERS.contains(&scan.text(t)) {
                ty = name;
                name = Some(t);
            }
        }
        if let (Some(ty), Some(name)) = (ty, name) {
            let (ty_text, name_text) = (scan.text(ty), scan.text(name));
            if is_sampler(ty_text) {
                let (tex_ty, smp_ty) = split_types(ty_text);
                edits.replace(scan.toks[p].s, scan.toks[q - 1].e, format!("{tex_ty} {name_text}_t, {smp_ty} {name_text}_s"));
                local_samplers.insert(name_text, ty_text);
            } else {
                scopes[0].insert(name_text);
            }
        }
        p = q + 1;
    }

    let Some((open, close)) = item.body else { return };
    let mut declared: HashSet<usize> = HashSet::new();
    let mut t = open;
    while t <= close {
        let text = scan.text(t);
        if text == "{" {
            scopes.push(HashSet::new());
        } else if text == "}" {
            scopes.pop();
            if scopes.is_empty() {
                scopes.push(HashSet::new());
            }
        } else if scan.is_ident(t) {
            let prev = scan.text(t - 1);
            if matches!(text, "discard" | "return" | "break" | "continue") && matches!(prev, ";" | "{" | "}") {
                // What follows an unconditional jump in its block never runs, and naga's frontend
                // builds code its own validator refuses from it: drop it, up to the block's end
                // or the next `case`.
                let mut q = t;
                let mut depth = 0i32;
                while q < close {
                    match scan.text(q) {
                        "(" | "[" => depth += 1,
                        ")" | "]" => depth -= 1,
                        ";" if depth == 0 => break,
                        _ => {}
                    }
                    q += 1;
                }
                let mut r = q + 1;
                let mut nested = 0i32;
                while r < close {
                    match scan.text(r) {
                        "{" => nested += 1,
                        "}" => {
                            if nested == 0 {
                                break;
                            }
                            nested -= 1;
                        }
                        "case" | "default" if nested == 0 => break,
                        _ => {}
                    }
                    r += 1;
                }
                if r > q + 1 && r <= close {
                    edits.replace(scan.toks[q + 1].s, scan.toks[r - 1].e, String::new());
                }
            }
            if declared.contains(&t) {
                // a later declarator of a declaration seen before
            } else if scan.is_ident(t - 1) && !NOT_TYPES.contains(&prev) {
                // `type name`: a declaration; the names after its commas are declared too
                scopes.last_mut().unwrap().insert(text);
                let mut q = t + 1;
                let mut depth = 0i32;
                while q < close {
                    match scan.text(q) {
                        "(" | "[" => depth += 1,
                        ")" | "]" => {
                            depth -= 1;
                            if depth < 0 {
                                break;
                            }
                        }
                        ";" if depth == 0 => break,
                        "," if depth == 0 && scan.is_ident(q + 1) => {
                            scopes.last_mut().unwrap().insert(scan.text(q + 1));
                            declared.insert(q + 1);
                        }
                        _ => {}
                    }
                    q += 1;
                }
            } else if prev == "." {
                // a member or swizzle
            } else if scopes.iter().any(|s| s.contains(text)) {
                // a local of that name
            } else if let Some(ty) = local_samplers.get(text).or_else(|| samplers.get(text)) {
                let tok = scan.toks[t];
                let next = scan.text(t + 1);
                let whole_argument = (prev == "(" || prev == ",") && (next == "," || next == ")");
                let mut callee = "";
                if whole_argument {
                    let mut depth = 0i32;
                    let mut q = t - 1;
                    while q > open {
                        match scan.text(q) {
                            ")" | "]" => depth += 1,
                            "(" | "[" => {
                                if depth == 0 {
                                    break;
                                }
                                depth -= 1;
                            }
                            _ => {}
                        }
                        q -= 1;
                    }
                    if scan.text(q) == "(" && scan.is_ident(q - 1) {
                        callee = scan.text(q - 1);
                    }
                }
                if !callee.is_empty() && scan.functions.contains(callee) {
                    edits.replace(tok.s, tok.e, format!("{text}_t, {text}_s"));
                } else {
                    edits.replace(tok.s, tok.e, format!("{ty}({text}_t, {text}_s)"));
                }
            } else if bools.contains(text) {
                let tok = scan.toks[t];
                edits.replace(tok.s, tok.e, format!("(mcw_b_{text} != 0)"));
            } else if mat2s.contains(text) {
                let tok = scan.toks[t];
                edits.replace(tok.s, tok.e, format!("(mat2(mcw_m2_{text}.xy, mcw_m2_{text}.zw))"));
            } else if text == "gl_VertexID" {
                let tok = scan.toks[t];
                edits.replace(tok.s, tok.e, "int(gl_VertexIndex)".into());
            } else if text == "gl_InstanceID" {
                let tok = scan.toks[t];
                edits.replace(tok.s, tok.e, "int(gl_InstanceIndex)".into());
            } else if scan.text(t + 1) == "(" && !scan.functions.contains(text) {
                if vertex && matches!(text, "texture" | "textureProj" | "textureOffset" | "textureProjOffset") {
                    // WGSL forbids implicit-derivative textureSample in the vertex stage;
                    // rewrite to explicit level 0.0 without spanning inner edits (samplers/bools).
                    let call_open = t + 1;
                    let call_close = scan.matching(call_open);
                    if call_close > call_open && call_close <= close {
                        let commas = call_arg_commas(scan, call_open, call_close);
                        let tok = scan.toks[t];
                        match text {
                            "texture" | "textureProj" => {
                                let lod_name = if text == "texture" { "textureLod" } else { "textureProjLod" };
                                if commas.len() == 1 {
                                    edits.replace(tok.s, tok.e, lod_name.into());
                                    let close_at = scan.toks[call_close].s;
                                    edits.list.push((close_at, close_at, ", 0.0".into()));
                                } else if commas.len() == 2 {
                                    edits.replace(tok.s, tok.e, lod_name.into());
                                    edits.replace(scan.toks[commas[1]].s, scan.toks[call_close].s, ", 0.0".into());
                                }
                            }
                            "textureOffset" | "textureProjOffset" => {
                                let lod_name = if text == "textureOffset" { "textureLodOffset" } else { "textureProjLodOffset" };
                                if commas.len() == 2 {
                                    edits.replace(tok.s, tok.e, lod_name.into());
                                    let insert_at = scan.toks[commas[1]].s;
                                    edits.list.push((insert_at, insert_at, ", 0.0".into()));
                                } else if commas.len() == 3 {
                                    edits.replace(tok.s, tok.e, lod_name.into());
                                    let insert_at = scan.toks[commas[1]].s;
                                    edits.list.push((insert_at, insert_at, ", 0.0".into()));
                                    edits.replace(scan.toks[commas[2]].s, scan.toks[call_close].s, String::new());
                                }
                            }
                            _ => {}
                        }
                    }
                } else if let Some((name, _)) = POLYFILLS.iter().find(|p| p.0 == text) {
                    let tok = scan.toks[t];
                    polyfills.insert(name);
                    edits.replace(tok.s, tok.e, format!("mcw_{text}"));
                }
            }
        }
        t += 1;
    }
}
