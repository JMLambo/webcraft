// minecraft-web
//! Command-line build of the translator.
//!
//!   minecraft-web-wgsl --input-kind glsl --shader-stage vert|frag <in.glsl> <out.wgsl>
//!       one stage of GLSL 450, the call scripts/webgpu_generate_wgsl.py makes (naga-cli's arguments)
//!   minecraft-web-wgsl program <vertex.glsl> <fragment.glsl> [<out prefix>]
//!       a shader pack program as the engine's translator leaves it; writes <prefix>.vert.wgsl,
//!       <prefix>.frag.wgsl and <prefix>.json
//!   minecraft-web-wgsl programs <folder>
//!       every <name>.vsh + <name>.fsh pair in a folder, one line each

use std::path::Path;
use std::process::ExitCode;
use std::time::Instant;

use minecraft_web_wgsl::{adapt, glsl450_to_wgsl, program_to_json, program_to_wgsl};

fn read(path: &str) -> Result<String, String> {
    std::fs::read_to_string(path).map_err(|e| format!("{path}: {e}"))
}

fn write(path: &str, text: &str) -> Result<(), String> {
    std::fs::write(path, text).map_err(|e| format!("{path}: {e}"))
}

fn one_stage(args: &[String]) -> Result<(), String> {
    let mut stage = None;
    let mut files = Vec::new();
    let mut i = 0;
    while i < args.len() {
        match args[i].as_str() {
            "--input-kind" => {
                if args.get(i + 1).map(String::as_str) != Some("glsl") {
                    return Err("only --input-kind glsl is supported".into());
                }
                i += 1;
            }
            "--shader-stage" => {
                stage = match args.get(i + 1).map(String::as_str) {
                    Some("vert") => Some(naga::ShaderStage::Vertex),
                    Some("frag") => Some(naga::ShaderStage::Fragment),
                    other => return Err(format!("unsupported --shader-stage {other:?}")),
                };
                i += 1;
            }
            other => files.push(other.to_string()),
        }
        i += 1;
    }
    let (Some(stage), [input, output]) = (stage, files.as_slice()) else {
        return Err("usage: --input-kind glsl --shader-stage vert|frag <in.glsl> <out.wgsl>".into());
    };
    let translated = glsl450_to_wgsl(&read(input)?, stage)?;
    write(output, &translated.wgsl)
}

fn program(args: &[String]) -> Result<(), String> {
    let [vertex, fragment, rest @ ..] = args else {
        return Err("usage: program <vertex.glsl> <fragment.glsl> [<out prefix>]".into());
    };
    let (vs, fs) = (read(vertex)?, read(fragment)?);
    let prefix = rest.first();
    if let (Some(prefix), Ok(a)) = (prefix, adapt::adapt(&vs, &fs)) {
        write(&format!("{prefix}.vert.glsl"), &a.vertex)?;
        write(&format!("{prefix}.frag.glsl"), &a.fragment)?;
    }
    let p = program_to_wgsl(&vs, &fs)?;
    println!(
        "ok: {} uniforms in {} bytes, {} blocks, {} samplers declared, vertex binds {}, fragment binds {}, {} + {} bytes of WGSL",
        p.adapted.uniforms.len(),
        p.adapted.uniform_size,
        p.adapted.blocks.len(),
        p.adapted.samplers.len(),
        p.vertex.bindings.len(),
        p.fragment.bindings.len(),
        p.vertex.wgsl.len(),
        p.fragment.wgsl.len()
    );
    if let Some(prefix) = prefix {
        write(&format!("{prefix}.vert.wgsl"), &p.vertex.wgsl)?;
        write(&format!("{prefix}.frag.wgsl"), &p.fragment.wgsl)?;
        write(&format!("{prefix}.json"), &program_to_json(&vs, &fs))?;
    }
    Ok(())
}

fn programs(args: &[String]) -> Result<(), String> {
    let [folder] = args else { return Err("usage: programs <folder>".into()) };
    let mut names: Vec<String> = std::fs::read_dir(folder)
        .map_err(|e| format!("{folder}: {e}"))?
        .filter_map(|e| e.ok())
        .filter_map(|e| e.file_name().to_str().and_then(|n| n.strip_suffix(".vsh")).map(str::to_string))
        .collect();
    names.sort();
    let (mut good, mut bad) = (0, 0);
    for name in names {
        let vertex = Path::new(folder).join(format!("{name}.vsh"));
        let fragment = Path::new(folder).join(format!("{name}.fsh"));
        let (Ok(vs), Ok(fs)) = (std::fs::read_to_string(&vertex), std::fs::read_to_string(&fragment)) else {
            continue;
        };
        let started = Instant::now();
        match program_to_wgsl(&vs, &fs) {
            Ok(p) => {
                good += 1;
                let frag_tex = p.fragment.bindings.iter().filter(|b| b.kind.starts_with("texture")).count();
                let frag_smp = p.fragment.bindings.iter().filter(|b| b.kind.starts_with("sampler")).count();
                println!(
                    "ok   {name}: {:.0} ms, {} -> {} bytes, frag tex={frag_tex} smp={frag_smp}, ubo={}B, blocks={}",
                    started.elapsed().as_secs_f64() * 1000.0,
                    vs.len() + fs.len(),
                    p.vertex.wgsl.len() + p.fragment.wgsl.len(),
                    p.adapted.uniform_size,
                    p.adapted.blocks.len()
                );
            }
            Err(e) => {
                bad += 1;
                println!("FAIL {name}: {}", e.replace('\n', "\n       "));
            }
        }
    }
    println!("{good} translated, {bad} failed");
    Ok(())
}

fn main() -> ExitCode {
    let args: Vec<String> = std::env::args().skip(1).collect();
    // naga's parser recurses with the shader's expressions: more stack than a main thread has.
    let worker = std::thread::Builder::new().stack_size(64 << 20).spawn(move || match args.first().map(String::as_str) {
        Some("program") => program(&args[1..]),
        Some("programs") => programs(&args[1..]),
        _ => one_stage(&args),
    });
    let result = match worker.map(|w| w.join()) {
        Ok(Ok(result)) => result,
        Ok(Err(_)) => Err("the translator panicked".into()),
        Err(e) => Err(format!("cannot start a thread: {e}")),
    };
    match result {
        Ok(()) => ExitCode::SUCCESS,
        Err(e) => {
            eprintln!("{e}");
            ExitCode::FAILURE
        }
    }
}
