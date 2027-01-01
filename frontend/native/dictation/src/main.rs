use std::env;
use std::fs::File;
use std::io::{self, Read, Write};
use std::path::Path;
use std::process::ExitCode;
use std::sync::Mutex;
use std::time::Instant;

use tinyasr::{Event, Files, Models, Options, Session, Transcription, Word};

const SAMPLE_RATE: usize = 16_000;
const LEAD_PAD_SAMPLES: usize = SAMPLE_RATE * 200 / 1_000;
const TRAIL_PAD_SAMPLES: usize = SAMPLE_RATE * 300 / 1_000;
const MAX_FULL_PASS_SAMPLES: usize = SAMPLE_RATE * 300;
const SHORT_CLIP_RMS_THRESHOLD: f32 = 0.005;
const DEFAULT_CONTEXT_SCORE: f32 = 1.2;
const DEFAULT_FINAL_BEAM: usize = 8;
const SINC_HALF_TAPS_PER_RATIO: f64 = 28.0;
const SINC_CUTOFF_RATIO: f64 = 0.45; // 7.2 kHz cutoff at 16 kHz target (below 8 kHz Nyquist).

// Capped at tinyasr's MAX_PHRASES (32) and kept to distinct technical terms
// so everyday English words are not distorted by prefix boosting.
const TECH_VOCAB: &[&str] = &[
    "Tauri",
    "OpenCode",
    "Cloudflare",
    "Cloudflare Tunnel",
    "Kubernetes",
    "kubectl",
    "gVisor",
    "PostgreSQL",
    "SQLite",
    "WebSocket",
    "OAuth",
    "Tailwind",
    "Vite",
    "TypeScript",
    "JavaScript",
    "Electron",
    "SwiftUI",
    "Next.js",
    "Anthropic",
    "OpenAI",
    "Codex",
    "Antigravity",
    "TinyASR",
    "SpeechAnalyzer",
    "DictationTranscriber",
    "GraphQL",
    "Docker",
    "Terraform",
    "GitHub",
    "macOS",
    "iOS",
];

// Single-piece words skipped by tinyasr's BPE context filter (ids.len() < 2) plus exact casing.
const CANONICAL_TERMS: &[(&str, &str)] = &[
    ("jazz", "Jaz"),
    ("jaz", "Jaz"),
    ("gvisor", "gVisor"),
    ("kubectl", "kubectl"),
    ("opencode", "OpenCode"),
    ("websocket", "WebSocket"),
    ("oauth", "OAuth"),
    ("postgresql", "PostgreSQL"),
    ("sqlite", "SQLite"),
    ("typescript", "TypeScript"),
    ("javascript", "JavaScript"),
    ("cloudflare", "Cloudflare"),
    ("kubernetes", "Kubernetes"),
    ("tauri", "Tauri"),
    ("tailwind", "Tailwind"),
    ("vite", "Vite"),
    ("swiftui", "SwiftUI"),
    ("tinyasr", "TinyASR"),
    ("speechanalyzer", "SpeechAnalyzer"),
    ("dictationtranscriber", "DictationTranscriber"),
    ("github", "GitHub"),
    ("macos", "macOS"),
    ("ios", "iOS"),
    ("nextjs", "Next.js"),
    ("graphql", "GraphQL"),
];

static STDOUT_LOCK: Mutex<()> = Mutex::new(());

fn json_escape(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 2);
    for ch in input.chars() {
        match ch {
            '"' => out.push_str("\\\""),
            '\\' => out.push_str("\\\\"),
            '\n' => out.push_str("\\n"),
            '\r' => out.push_str("\\r"),
            '\t' => out.push_str("\\t"),
            c if (c as u32) < 0x20 => out.push_str(&format!("\\u{:04x}", c as u32)),
            c => out.push(c),
        }
    }
    out
}

fn emit_json(line: &str) {
    let _guard = STDOUT_LOCK.lock().unwrap_or_else(|e| e.into_inner());
    let mut stdout = io::stdout().lock();
    let _ = stdout.write_all(line.as_bytes());
    let _ = stdout.write_all(b"\n");
    let _ = stdout.flush();
}

fn emit_status(phase: &str) {
    emit_json(&format!(r#"{{"phase":"{}","type":"status"}}"#, json_escape(phase)));
}

fn emit_result(text: &str) {
    emit_json(&format!(r#"{{"text":"{}","type":"result"}}"#, json_escape(text)));
}

fn emit_complete(text: &str) {
    emit_json(&format!(r#"{{"text":"{}","type":"complete"}}"#, json_escape(text)));
}

fn emit_error(message: &str) {
    emit_json(&format!(r#"{{"message":"{}","type":"error"}}"#, json_escape(message)));
}

fn emit_available(available: bool, reason: Option<&str>) {
    match reason {
        Some(r) => emit_json(&format!(r#"{{"available":{},"reason":"{}"}}"#, available, json_escape(r))),
        None => emit_json(&format!(r#"{{"available":{}}}"#, available)),
    }
}

fn is_word_char(c: char) -> bool {
    c.is_alphanumeric() || c == '_'
}

fn canonicalize_text(input: &str) -> String {
    let chars: Vec<char> = input.chars().collect();
    let mut out = String::with_capacity(input.len());
    let mut i = 0;
    while i < chars.len() {
        if !is_word_char(chars[i]) {
            out.push(chars[i]);
            i += 1;
            continue;
        }
        let start = i;
        while i < chars.len() && is_word_char(chars[i]) {
            i += 1;
        }
        let word: String = chars[start..i].iter().collect();
        let lower = word.to_ascii_lowercase();
        if let Some((_, canonical)) = CANONICAL_TERMS.iter().find(|(k, _)| *k == lower) {
            out.push_str(canonical);
        } else {
            out.push_str(&word);
        }
    }
    out
}

fn join_words(words: &[Word]) -> String {
    let mut out = String::new();
    for (idx, word) in words.iter().enumerate() {
        if idx > 0 && !word.join && !out.ends_with(' ') && !word.text.is_empty() {
            out.push(' ');
        }
        out.push_str(&word.text);
    }
    out
}

fn rms(samples: &[f32]) -> f32 {
    if samples.is_empty() {
        return 0.0;
    }
    let sum: f32 = samples.iter().map(|s| s * s).sum();
    (sum / samples.len() as f32).sqrt()
}

fn pad_audio(samples: &[f32]) -> Vec<f32> {
    let mut padded = Vec::with_capacity(LEAD_PAD_SAMPLES + samples.len() + TRAIL_PAD_SAMPLES);
    padded.resize(LEAD_PAD_SAMPLES, 0.0);
    padded.extend_from_slice(samples);
    padded.resize(padded.len() + TRAIL_PAD_SAMPLES, 0.0);
    padded
}

fn load_models(model_path: &Path, vad_path: &Path) -> Result<Models, String> {
    let asr = std::fs::read(model_path).map_err(|e| format!("Could not read speech model: {e}"))?;
    let vad = std::fs::read(vad_path).map_err(|e| format!("Could not read VAD model: {e}"))?;
    let mut models = Models::load(Files { asr: &asr, vad: &vad }).map_err(|e| e.to_string())?;
    let threads = std::thread::available_parallelism().map(|n| n.get().min(4)).unwrap_or(2);
    models.set_threads(threads);
    Ok(models)
}

fn transcribe_full(models: &Models, lang: &str, samples: &[f32], score: f32) -> Result<String, String> {
    if samples.is_empty() {
        return Ok(String::new());
    }
    let padded = pad_audio(samples);
    let mut tx = Transcription::new(models, lang, DEFAULT_FINAL_BEAM)?;
    tx.set_context_phrases(TECH_VOCAB, score);
    tx.push(&padded);
    tx.finish();
    let mut words = Vec::new();
    for piece in tx {
        words.extend(piece);
    }
    if words.is_empty() && rms(samples) >= SHORT_CLIP_RMS_THRESHOLD {
        words = models.transcribe_raw(&padded, lang, DEFAULT_FINAL_BEAM, TECH_VOCAB, score)?;
    }
    Ok(canonicalize_text(join_words(&words).trim()))
}

fn read_wav_16k_mono(path: &Path) -> Result<Vec<f32>, String> {
    let mut file = File::open(path).map_err(|e| format!("Could not open audio file: {e}"))?;
    let mut bytes = Vec::new();
    file.read_to_end(&mut bytes).map_err(|e| format!("Could not read audio file: {e}"))?;
    parse_wav_16k_mono(&bytes)
}

fn parse_wav_16k_mono(bytes: &[u8]) -> Result<Vec<f32>, String> {
    if bytes.len() < 44 || &bytes[0..4] != b"RIFF" || &bytes[8..12] != b"WAVE" {
        return Err("Expected a RIFF WAVE audio file.".into());
    }
    let mut off = 12usize;
    let mut format_tag = 0u16;
    let mut channels = 0u16;
    let mut sample_rate = 0u32;
    let mut bits_per_sample = 0u16;
    let mut data: Option<&[u8]> = None;

    while off + 8 <= bytes.len() {
        let id = &bytes[off..off + 4];
        let size = u32::from_le_bytes([bytes[off + 4], bytes[off + 5], bytes[off + 6], bytes[off + 7]]) as usize;
        let payload_start = off + 8;
        let payload_end = payload_start.checked_add(size).ok_or("Invalid WAV chunk size.")?;
        if payload_end > bytes.len() {
            return Err("Truncated WAV chunk.".into());
        }
        let payload = &bytes[payload_start..payload_end];
        if id == b"fmt " && payload.len() >= 16 {
            format_tag = u16::from_le_bytes([payload[0], payload[1]]);
            channels = u16::from_le_bytes([payload[2], payload[3]]);
            sample_rate = u32::from_le_bytes([payload[4], payload[5], payload[6], payload[7]]);
            bits_per_sample = u16::from_le_bytes([payload[14], payload[15]]);
        } else if id == b"data" {
            data = Some(payload);
        }
        off = payload_end + (size & 1);
    }

    let pcm_bytes = data.ok_or("WAV file has no data chunk.")?;
    if channels == 0 || sample_rate == 0 {
        return Err("WAV file is missing format metadata.".into());
    }
    let ch = channels as usize;
    let interleaved: Vec<f32> = match (format_tag, bits_per_sample) {
        (1, 16) => pcm_bytes
            .chunks_exact(2)
            .map(|b| i16::from_le_bytes([b[0], b[1]]) as f32 / 32_768.0)
            .collect(),
        (3, 32) => pcm_bytes
            .chunks_exact(4)
            .map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]]))
            .collect(),
        _ => return Err(format!("Unsupported WAV format (tag={format_tag}, bits={bits_per_sample}).")),
    };
    let frames = interleaved.len() / ch;
    let mono: Vec<f32> = (0..frames)
        .map(|i| {
            let sum: f32 = (0..ch).map(|c| interleaved[i * ch + c]).sum();
            sum / ch as f32
        })
        .collect();
    Ok(if sample_rate == SAMPLE_RATE as u32 {
        mono
    } else {
        resample_audio(&mono, sample_rate, SAMPLE_RATE as u32)
    })
}

fn resample_audio(input: &[f32], src_rate: u32, dst_rate: u32) -> Vec<f32> {
    if input.is_empty() || src_rate == dst_rate {
        return input.to_vec();
    }
    let out_len = ((input.len() as u64 * dst_rate as u64) / src_rate as u64) as usize;
    let mut out = Vec::with_capacity(out_len);
    let ratio = src_rate as f64 / dst_rate as f64;
    if ratio > 1.0 {
        // Blackman-windowed sinc low-pass filter (~7.2 kHz cutoff at 16 kHz)
        // prevents >8 kHz energy from aliasing back into the speech band.
        let half_taps = (SINC_HALF_TAPS_PER_RATIO * ratio).ceil().max(8.0) as isize;
        let two_half = (2 * half_taps) as f64;
        let cutoff = (SINC_CUTOFF_RATIO * dst_rate as f64) / src_rate as f64;
        let len = input.len() as isize;
        for i in 0..out_len {
            let center = i as f64 * ratio;
            let base = center.floor() as isize;
            let start = (base - half_taps).max(0);
            let end = (base + half_taps).min(len - 1);
            let mut acc = 0.0f64;
            let mut weight_sum = 0.0f64;
            for j in start..=end {
                let d = j as f64 - center;
                let x = 2.0 * d * cutoff;
                let sinc = if x.abs() < 1e-8 {
                    1.0
                } else {
                    (std::f64::consts::PI * x).sin() / (std::f64::consts::PI * x)
                };
                let u = (d + half_taps as f64) / two_half;
                if !(0.0..=1.0).contains(&u) {
                    continue;
                }
                let window = 0.42
                    - 0.5 * (2.0 * std::f64::consts::PI * u).cos()
                    + 0.08 * (4.0 * std::f64::consts::PI * u).cos();
                let weight = sinc * window;
                acc += input[j as usize] as f64 * weight;
                weight_sum += weight;
            }
            out.push(if weight_sum > 0.0 {
                (acc / weight_sum) as f32
            } else {
                0.0
            });
        }
    } else {
        for i in 0..out_len {
            let pos = i as f64 * ratio;
            let idx = pos.floor() as usize;
            let frac = (pos - idx as f64) as f32;
            let a = input[idx.min(input.len() - 1)];
            let b = input[(idx + 1).min(input.len() - 1)];
            out.push(a + (b - a) * frac);
        }
    }
    out
}

fn read_exact_or_eof(reader: &mut impl Read, buf: &mut [u8]) -> io::Result<bool> {
    let mut read = 0;
    while read < buf.len() {
        match reader.read(&mut buf[read..]) {
            Ok(0) => {
                if read == 0 {
                    return Ok(false);
                }
                return Err(io::Error::new(io::ErrorKind::UnexpectedEof, "truncated frame"));
            }
            Ok(n) => read += n,
            Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
            Err(e) => return Err(e),
        }
    }
    Ok(true)
}

fn run_pcm_stdin(models: &Models, lang: &str, score: f32) -> Result<(), String> {
    let start = Instant::now();
    let options = Options {
        clock: Some(Box::new(move || start.elapsed().as_secs_f64())),
        beam: DEFAULT_FINAL_BEAM,
        ..Options::default()
    };
    let mut session = Session::new(models, lang, options)?;
    session.set_context_phrases(TECH_VOCAB, score);
    let mut committed: Vec<Word> = Vec::new();
    let mut retained_pcm: Vec<f32> = Vec::new();
    let mut overflowed = false;
    let mut stdin = io::stdin().lock();
    let mut header = [0u8; 8];
    let mut raw_buf = Vec::new();

    emit_status("recording");

    while read_exact_or_eof(&mut stdin, &mut header).map_err(|e| format!("Audio input failed: {e}"))? {
        let tag = u32::from_le_bytes([header[0], header[1], header[2], header[3]]);
        let len = u32::from_le_bytes([header[4], header[5], header[6], header[7]]) as usize;
        match tag {
            0 => {
                if len % 4 != 0 || len > 4 * SAMPLE_RATE * 10 {
                    return Err("Invalid PCM chunk length.".into());
                }
                raw_buf.resize(len, 0);
                if !read_exact_or_eof(&mut stdin, &mut raw_buf)
                    .map_err(|e| format!("Audio input failed: {e}"))?
                {
                    break;
                }
                let samples: Vec<f32> = raw_buf
                    .chunks_exact(4)
                    .map(|b| f32::from_le_bytes([b[0], b[1], b[2], b[3]]))
                    .collect();
                if !overflowed {
                    if retained_pcm.len() + samples.len() <= MAX_FULL_PASS_SAMPLES {
                        retained_pcm.extend_from_slice(&samples);
                    } else {
                        overflowed = true;
                        retained_pcm.clear();
                    }
                }
                let events = session.push(&samples);
                emit_session_events(&mut committed, events);
            }
            1 => {
                emit_status("transcribing");
                let events = session.finish();
                emit_session_events(&mut committed, events);
                let final_text = if !overflowed && !retained_pcm.is_empty() {
                    let full = transcribe_full(models, lang, &retained_pcm, score)?;
                    if !full.is_empty() {
                        full
                    } else {
                        canonicalize_text(join_words(&committed).trim())
                    }
                } else {
                    canonicalize_text(join_words(&committed).trim())
                };
                emit_complete(&final_text);
                return Ok(());
            }
            2 => {
                return Ok(());
            }
            _ => return Err(format!("Unknown input frame tag: {tag}.")),
        }
    }
    Ok(())
}

fn emit_session_events(committed: &mut Vec<Word>, events: Vec<Event>) {
    let mut partial: Option<String> = None;
    let mut committed_changed = false;
    for event in events {
        match event {
            Event::Commit(words) => {
                if !words.is_empty() {
                    committed.extend(words);
                    committed_changed = true;
                }
            }
            Event::Replace(words) => {
                *committed = words;
                committed_changed = true;
            }
            Event::Partial { open, tail } => {
                let mut combined = committed.clone();
                combined.extend(open);
                combined.extend(tail);
                partial = Some(canonicalize_text(join_words(&combined).trim()));
            }
            Event::Eou { .. } => {}
        }
    }
    if let Some(text) = partial {
        if !text.is_empty() {
            emit_result(&text);
        }
    } else if committed_changed {
        let text = canonicalize_text(join_words(committed).trim());
        if !text.is_empty() {
            emit_result(&text);
        }
    }
}

fn arg_value<'a>(args: &'a [String], flag: &str) -> Option<&'a str> {
    let idx = args.iter().position(|a| a == flag)?;
    args.get(idx + 1).map(|s| s.as_str())
}

fn main() -> ExitCode {
    let args: Vec<String> = env::args().collect();
    if args.iter().any(|a| a == "--check") {
        let model = arg_value(&args, "--model");
        let vad = arg_value(&args, "--vad");
        match (model, vad) {
            (Some(m), Some(v)) => {
                if Path::new(m).is_file() && Path::new(v).is_file() {
                    emit_available(true, None);
                } else {
                    emit_available(false, Some("Speech model will download on first use."));
                }
            }
            _ => emit_available(true, None),
        }
        return ExitCode::SUCCESS;
    }

    let Some(model_path) = arg_value(&args, "--model") else {
        emit_error("Missing --model argument.");
        return ExitCode::FAILURE;
    };
    let Some(vad_path) = arg_value(&args, "--vad") else {
        emit_error("Missing --vad argument.");
        return ExitCode::FAILURE;
    };
    let lang = arg_value(&args, "--lang").unwrap_or("en");
    let score = arg_value(&args, "--score")
        .and_then(|s| s.parse::<f32>().ok())
        .filter(|s| *s > 0.0 && s.is_finite())
        .unwrap_or(DEFAULT_CONTEXT_SCORE);

    let models = match load_models(Path::new(model_path), Path::new(vad_path)) {
        Ok(m) => m,
        Err(e) => {
            emit_error(&e);
            return ExitCode::FAILURE;
        }
    };

    if let Some(file_path) = arg_value(&args, "--file") {
        emit_status("transcribing");
        let result = read_wav_16k_mono(Path::new(file_path))
            .and_then(|pcm| transcribe_full(&models, lang, &pcm, score));
        return match result {
            Ok(text) => {
                emit_complete(&text);
                ExitCode::SUCCESS
            }
            Err(e) => {
                emit_error(&e);
                ExitCode::FAILURE
            }
        };
    }

    if args.iter().any(|a| a == "--pcm-stdin") {
        return match run_pcm_stdin(&models, lang, score) {
            Ok(()) => ExitCode::SUCCESS,
            Err(e) => {
                emit_error(&e);
                ExitCode::FAILURE
            }
        };
    }

    emit_error("Specify --check, --file <wav>, or --pcm-stdin.");
    ExitCode::FAILURE
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tech_vocab_fits_context_graph_limit() {
        assert!(TECH_VOCAB.len() <= 32, "TECH_VOCAB must fit tinyasr MAX_PHRASES=32");
    }

    #[test]
    fn canonicalizes_short_homophones_and_casing() {
        assert_eq!(
            canonicalize_text("Debug Jazz desktop with Gvisor, Kubectl, Oauth, and Typescript."),
            "Debug Jaz desktop with gVisor, kubectl, OAuth, and TypeScript."
        );
        assert_eq!(canonicalize_text("jazzier music"), "jazzier music");
    }

    #[test]
    fn pads_audio_front_and_back() {
        let input = vec![0.25f32; 100];
        let padded = pad_audio(&input);
        assert_eq!(padded.len(), LEAD_PAD_SAMPLES + 100 + TRAIL_PAD_SAMPLES);
        assert!(padded[..LEAD_PAD_SAMPLES].iter().all(|&s| s == 0.0));
        assert!(padded[LEAD_PAD_SAMPLES..LEAD_PAD_SAMPLES + 100].iter().all(|&s| s == 0.25));
        assert!(padded[LEAD_PAD_SAMPLES + 100..].iter().all(|&s| s == 0.0));
    }

    #[test]
    fn sinc_resampler_attenuates_high_frequencies() {
        let rms_of = |slice: &[f32]| -> f32 {
            (slice.iter().map(|s| s * s).sum::<f32>() / slice.len() as f32).sqrt()
        };
        let make_tone = |freq: f64, rate: u32| -> Vec<f32> {
            (0..rate as usize)
                .map(|i| (2.0 * std::f64::consts::PI * freq * i as f64 / rate as f64).sin() as f32)
                .collect()
        };
        let pass = resample_audio(&make_tone(1000.0, 48_000), 48_000, 16_000);
        let pass_rms = rms_of(&pass[1000..pass.len() - 1000]);
        assert!(pass_rms > 0.65, "1 kHz tone should pass cleanly, got rms={pass_rms}");

        let speech_hi = resample_audio(&make_tone(6000.0, 48_000), 48_000, 16_000);
        let speech_hi_rms = rms_of(&speech_hi[1000..speech_hi.len() - 1000]);
        let speech_hi_db = 20.0 * (speech_hi_rms / pass_rms).log10();
        assert!(speech_hi_db > -1.0, "6 kHz speech band should pass cleanly, got {speech_hi_db:.1} dB");

        for freq in [10_000.0, 12_000.0, 18_000.0] {
            let stop = resample_audio(&make_tone(freq, 48_000), 48_000, 16_000);
            let stop_rms = rms_of(&stop[1000..stop.len() - 1000]);
            let db = 20.0 * (stop_rms / pass_rms).log10();
            assert!(db < -40.0, "{freq} Hz should attenuate >40 dB, got {db:.1} dB");
        }
    }

    #[test]
    fn parses_16bit_mono_wav_and_resamples() {
        let mut wav = Vec::new();
        let samples: [i16; 4] = [0, 16384, -16384, 32767];
        let data_len = (samples.len() * 2) as u32;
        wav.extend_from_slice(b"RIFF");
        wav.extend_from_slice(&(36 + data_len).to_le_bytes());
        wav.extend_from_slice(b"WAVEfmt ");
        wav.extend_from_slice(&16u32.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes());
        wav.extend_from_slice(&1u16.to_le_bytes());
        wav.extend_from_slice(&8000u32.to_le_bytes());
        wav.extend_from_slice(&16000u32.to_le_bytes());
        wav.extend_from_slice(&2u16.to_le_bytes());
        wav.extend_from_slice(&16u16.to_le_bytes());
        wav.extend_from_slice(b"data");
        wav.extend_from_slice(&data_len.to_le_bytes());
        for s in samples {
            wav.extend_from_slice(&s.to_le_bytes());
        }
        let pcm = parse_wav_16k_mono(&wav).expect("wav parse");
        assert_eq!(pcm.len(), 8);
        assert!((pcm[2] - 0.5).abs() < 0.01);
        assert!((pcm[4] + 0.5).abs() < 0.01);
    }
}
