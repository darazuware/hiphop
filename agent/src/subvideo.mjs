#!/usr/bin/env node
/**
 * 字幕ショート量産: YouTube動画(フリースタイル/PV/インタビュー等)に「英字幕(単語カラオケ)＋日本語訳＋スラング解説」を焼き込み、
 * フル版と縦型(1080x1920)ショート分割を出す。手順は docs/subtitle-video.md。
 *
 *   node agent/src/subvideo.mjs init  --url <YouTube URL> --slug <slug> [--brand "EMINEM & PROOF"] [--sub "Stereo Car Freestyle"]
 *   (Claudeが lines.json / glossary.json を書く)
 *   node agent/src/subvideo.mjs run   --slug <slug>        # align → build → render(all) → check
 *   node agent/src/subvideo.mjs align|build|render|check --slug <slug> [--mode reels|full|all]
 *
 * 作業dir: agent/subvideo/{slug}/ （src.mp4 等の重い物は .gitignore）。歌詞の英語行はstdoutに出さない。
 */
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";
import { spawnSync } from "child_process";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const AGENT = path.resolve(__dirname, "..");
const PY = path.join(AGENT, ".fa-venv", "bin", "python");
const FONTS = path.join(AGENT, "assets", "fonts");
const WHISPER_MODEL = "/opt/homebrew/share/whisper-cpp/ggml-medium.en.bin";

const cmd = process.argv[2];
const arg = (n, d = null) => { const i = process.argv.indexOf(`--${n}`); return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : d; };
const slug = arg("slug");
if (!cmd || !slug) { console.error("Usage: node agent/src/subvideo.mjs <init|align|build|plan|render|check|run> --slug <slug> [...]"); process.exit(1); }
const DIR = path.join(AGENT, "subvideo", slug);
const P = f => path.join(DIR, f);
const rj = f => JSON.parse(fs.readFileSync(P(f), "utf8"));
const wj = (f, o) => fs.writeFileSync(P(f), JSON.stringify(o, null, 2));
const sh = (c, a, o = {}) => { const r = spawnSync(c, a, { stdio: "inherit", ...o }); if (r.status !== 0) { console.error(`[subvideo] 失敗: ${c} ${a.slice(0, 3).join(" ")}...`); process.exit(r.status || 1); } };
const NL = "\\N";

// ---------------- init ----------------
function init() {
  const url = arg("url");
  if (!url) { console.error("--url が必要"); process.exit(1); }
  fs.mkdirSync(DIR, { recursive: true });
  // Chromeクッキー付きで失敗する回がある("page needs to be reloaded")ので、クッキーなしに切り替える
  const meta_q = ["--no-playlist", "--print", "%(id)s\t%(title)s\t%(duration)s", "--skip-download", url];
  let cookies = ["--cookies-from-browser", "chrome"];
  let info = spawnSync("yt-dlp", [...cookies, ...meta_q], { encoding: "utf8" });
  if (info.status !== 0) { cookies = []; info = spawnSync("yt-dlp", meta_q, { encoding: "utf8" }); }
  if (info.status !== 0) { console.error("[subvideo] yt-dlp メタ取得失敗（Chromeにログイン中か確認）"); process.exit(2); }
  const [id, title, duration] = info.stdout.trim().split("\t");
  const meta = fs.existsSync(P("meta.json")) ? rj("meta.json") : {};
  Object.assign(meta, { youtubeId: id, sourceTitle: title, duration: Number(duration), url, brand: arg("brand", meta.brand || "TITLE"), sub: arg("sub", meta.sub || ""), footer: meta.footer ?? "", cardSrc: true, titleStyle: meta.titleStyle ?? "tight" });
  wj("meta.json", meta);
  if (!fs.existsSync(P("src.mp4"))) sh("yt-dlp", [...cookies, "--no-playlist", "-f", "bv*[height<=1080]+ba/b", "--merge-output-format", "mp4", "-o", P("src.%(ext)s"), url]);
  if (!fs.existsSync(P("audio.mp3"))) sh("ffmpeg", ["-y", "-loglevel", "error", "-i", P("src.mp4"), "-vn", "-q:a", "2", P("audio.mp3")]);
  spawnSync("yt-dlp", [...cookies, "--no-playlist", "--skip-download", "--write-auto-subs", "--sub-langs", "en", "-o", P("yt"), url], { stdio: "ignore" });
  if (fs.existsSync(P("yt.en.vtt"))) {
    const words = parseVtt(fs.readFileSync(P("yt.en.vtt"), "utf8"));
    wj("yt-words.json", words);
    console.log(`[subvideo] YT自動字幕: ${words.length}語`);
  } else console.log("[subvideo] YT自動字幕なし（自動検証はスキップされる）");
  if (!fs.existsSync(P(".stems/htdemucs/audio/vocals.wav"))) sh(PY, ["-m", "demucs", "--two-stems=vocals", "-o", P(".stems"), P("audio.mp3")]);
  if (!fs.existsSync(P("whisper-vocals.json"))) {
    sh("ffmpeg", ["-y", "-loglevel", "error", "-i", P(".stems/htdemucs/audio/vocals.wav"), "-ar", "16000", "-ac", "1", P(".vocals16k.wav")]);
    sh("whisper-cli", ["-m", WHISPER_MODEL, "-f", P(".vocals16k.wav"), "-ml", "1", "-oj", "-of", P("whisper-vocals"), "-nt"], { stdio: "ignore" });
  }
  writeDraft();
  const pr = spawnSync("ffprobe", ["-v", "error", "-select_streams", "v", "-show_entries", "stream=width,height,sample_aspect_ratio", "-of", "csv=p=0", P("src.mp4")], { encoding: "utf8" }).stdout.trim();
  console.log(`[subvideo] 準備完了 ${DIR}\n  映像 ${pr} / draft.md を読んで lines.json と glossary.json を書く（docs/subtitle-video.md §2）`);
}
function parseVtt(vtt) {
  const out = [];
  for (const l of vtt.split("\n")) {
    if (!l.includes("<c>")) continue;
    const parts = l.split(/<(\d\d:\d\d:\d\d\.\d+)>/);
    for (let i = 1; i < parts.length; i += 2) {
      const [, m, s] = parts[i].split(":"); const w = (parts[i + 1] || "").replace(/<\/?c>/g, "").trim().toLowerCase().replace(/[^a-z']/g, "");
      if (w) out.push({ s: +m * 60 + +s, w });
    }
  }
  return out;
}
function writeDraft() {
  const group = (items, key) => { let o = "", cur = [], t0 = null; for (const x of items) { if (t0 === null) t0 = x.s; cur.push(x.w); if (cur.length >= 10) { o += `${t0.toFixed(1)}\t${cur.join(" ")}\n`; cur = []; t0 = null; } } if (cur.length) o += `${t0.toFixed(1)}\t${cur.join(" ")}\n`; return o; };
  let md = "# draft（2つのASRの粗い文字起こし。lines.jsonの下書き用・時刻はYT字幕が実測に近い）\n\n## YouTube自動字幕\n" + (fs.existsSync(P("yt-words.json")) ? group(rj("yt-words.json")) : "(なし)\n");
  if (fs.existsSync(P("whisper-vocals.json"))) {
    const w = rj("whisper-vocals.json").transcription.map(x => ({ s: x.offsets.from / 1000, w: x.text.trim() })).filter(x => x.w && !/^\[/.test(x.w));
    md += "\n## whisper(ボーカル分離後)※時刻は序盤にズレやすいので語だけ参考に\n" + group(w);
  }
  fs.writeFileSync(P("draft.md"), md);
}

// ---------------- align ----------------
function align() {
  if (!fs.existsSync(P("lines.json"))) { console.error("lines.json が無い（docs/subtitle-video.md §2）"); process.exit(2); }
  sh(PY, [path.join(__dirname, "subvideo-align.py"), DIR]);
}

// ---------------- build ----------------
const HOOK_TPL = [["ooh", 0, 0.17], ["la", 0.2, 0.32], ["la", 0.58, 0.72], ["ah", 1.02, 1.36], ["oui", 1.4, 1.8], ["oui", 2.4, 2.83]];
function applyHookGrids(F, meta) {
  for (const g of meta.hookGrids || []) {
    for (let i = g.from; i <= g.to; i++) {
      const n = F[i].length, t = g.t0 + g.d * (i - g.from);
      if (n !== 6 && n !== 3) throw new Error(`hookGrids: 行${i}の語数が${n}（6か3のみ）`);
      F[i] = HOOK_TPL.slice(0, n).map(([w, a, b]) => ({ w, s: +(t + a).toFixed(3), e: +(t + b).toFixed(3) }));
      const ov = meta.wordStarts?.[i], oe = meta.wordEnds?.[i];
      if (ov) F[i].forEach((w, j) => { if (ov[j] != null) w.s = ov[j]; });
      if (ov) F[i].forEach((w, j) => { const nx = F[i][j + 1]; w.e = nx ? nx.s : w.s + 0.43; });
      if (oe) F[i].forEach((w, j) => { if (oe[j] != null) w.e = oe[j]; });
    }
  }
}
// 恒久ルール19: BANされないよう卑語は伏せ字表示（f**k/ni**a/b**ch等）。fa.json/lines.jsonの原文は変えず表示のみ censor。
function censorWord(w) {
  if (/^f+u+c+k/i.test(w)) { const suf = w.slice(4); return "f**k" + suf; }
  if (/^nigg(a|er|as|ers|az)?$/i.test(w)) { const plural = /s$/i.test(w) || /z$/i.test(w); return "ni**a" + (plural ? "s" : ""); }
  if (/^bitch(es)?$/i.test(w)) { const suf = w.slice(5); return "b**ch" + suf; }
  if (/^figgedy-faggots?$/i.test(w)) { return w.replace(/faggots?/i, m => "f**" + (/s$/i.test(m) ? "gots" : "got")); }
  if (/^faggots?$/i.test(w)) { const suf = w.slice(3); return "f**" + suf; }
  if (/^(mother|mutha|muh)f+u+c+k/i.test(w)) return w.replace(/f+u+c+k/i, "f**k");
  if (/^coochie/i.test(w)) return "c**chie" + w.slice(6);
  if (/^shit/i.test(w)) return "sh*t" + w.slice(4);
  if (/^cunts?$/i.test(w)) return "c**t" + w.slice(4);
  if (/^pussy$|^pussies$/i.test(w)) return "p**sy" + w.slice(5);
  if (/^dicks?$/i.test(w)) return "d**k" + w.slice(4);
  if (/^whores?$/i.test(w)) return "wh**e" + w.slice(5);
  if (/^(ass|asses|asshole|assholes)$/i.test(w)) return "a**" + w.slice(3);
  if (/^skunk$/i.test(w)) return "sk**k";
  if (/^gats?$/i.test(w)) return "g**" + w.slice(3);
  if (/^indo$/i.test(w)) return "i**o";
  if (/^hookers?$/i.test(w)) return "h**ker" + w.slice(6);
  if (/^pissy$/i.test(w)) return "pi**y";
  return w;
}
function applyAlignOffset(F, meta) {
  const off = meta.alignOffsetSec || 0;
  if (!off) return;
  for (const ws of F) for (const w of ws) { w.s = +(w.s + off).toFixed(3); w.e = +(w.e + off).toFixed(3); }
}
function build() {
  const L = rj("lines.json"), F = rj("fa.json"), meta = rj("meta.json");
  applyHookGrids(F, meta);
  applyAlignOffset(F, meta);
  if (L.length !== F.length) { console.error("lines.json と fa.json の行数が不一致（align を再実行）"); process.exit(2); }
  const cues = [];
  L.forEach(([eng, jpn, ko], i) => {
    if (jpn === null || jpn === undefined) return;
    const ws = F[i]; const toks = [...eng.matchAll(/([A-Za-z’']+)|([^A-Za-z’']+)/g)];
    if (toks.filter(t => t[1]).length !== ws.length) throw new Error(`行${i}: 語数不一致`);
    let k = 0; const segs = [];
    for (const t of toks) {
      if (t[1]) { const w = ws[k], nx = ws[k + 1]; let e = w.e; if (nx && nx.s - e < 0.25) e = Math.max(e, nx.s); k++; segs.push({ text: censorWord(t[1]), s: Math.round(w.s * 1000), e: Math.round(e * 1000) }); }
      else segs.push({ text: t[2] });
    }
    cues.push({ _line: i, eng, jpn, ...(ko ? { ko } : {}), ...(ko && meta.koStarts?.[i] ? { koSegs: (() => { const w = ko.split(/\s+/), st = meta.koStarts[i]; if (w.length !== st.length) throw new Error(`行${i}: koStarts語数不一致`); return w.map((t, k) => ({ text: (k ? " " : "") + t, s: Math.round(st[k] * 1000), e: Math.round((st[k + 1] ?? st[k] + 0.45) * 1000) })); })() } : {}), start: Math.max(0, Math.round((ws[0].s - 0.08) * 1000)), _last: ws.at(-1).e, segments: segs });
  });
  // 通常のend算出（fa.json自身の語末タイムに基づく）。同時に語単位ペース(rate)を記録し、
  // 後段でFAの語頭タイムそのものが不自然に早い(圧縮された)一続きの区間を検出・再配置する。
  cues.forEach((c, i) => { const nx = cues[i + 1]; const words = c.segments.filter(s => s.s != null).length; const floorEnd = c.start + Math.max(500, words * 150); const lastWordEnd = Math.max(Math.round(c._last * 1000) + 120, floorEnd); const cap = Math.round((c._last + 0.7) * 1000); c.end = nx ? Math.max(lastWordEnd, Math.min(cap, nx.start)) : cap; if (c.end <= c.start) c.end = c.start + 500; c._words = words; c._rate = (Math.round(c._last * 1000) - c.start) / words; });
  // 圧縮区間の再配置: FAの語頭タイム(start)自体が誤って早いため、endだけ伸ばしても
  // キュー切替のタイミング(=start)がずれたまま。信頼できる前後キューの境界の間を、
  // 圧縮区間内の語数比で按分してstart/endを引き直す(FAの内部タイムは使わない)。
  const _measured = new Set(Object.keys(meta.wordStarts || {}).map(Number));
  cues.forEach(c => { if (_measured.has(c._line)) c._rate = 999; });
  cues.forEach(c => { if (_measured.has(c._line) && meta.wordStartsTrim) c.end = Math.round(c._last * 1000) + 100; });
  const _measIdx = new Set(); cues.forEach((c, i) => { if (_measured.has(c._line)) _measIdx.add(i); });
  for (let i = 0; i < cues.length; i++) {
    if (cues[i]._rate >= 150) continue;
    let j = i; while (j + 1 < cues.length && cues[j + 1]._rate < 150) j++;
    const prevEnd = i > 0 ? cues[i - 1].end : cues[i].start;
    const nextStart = j + 1 < cues.length ? cues[j + 1].start : cues[j].end;
    const totalWords = cues.slice(i, j + 1).reduce((a, c) => a + c._words, 0);
    const avail = Math.max(0, nextStart - prevEnd);
    let cur = prevEnd;
    for (let k = i; k <= j; k++) { const share = Math.round(avail * cues[k]._words / totalWords); cues[k].start = cur; cues[k].end = cur + share; cur += share; }
    i = j;
  }
  cues.forEach(c => { delete c._line; delete c._last; delete c._rate; delete c._words; });
  // 手動補正: manual.jsonがあれば {idx, start?, end?} をcues配列(jpn非null・0始まり)に上書き適用する。
  // fa.jsonの語末タイムが実測とずれている場合の最終手段(実際の再生で計測した秒を焼く)。
  if (fs.existsSync(P("manual.json"))) {
    rj("manual.json").forEach(o => {
      const c = cues[o.idx]; if (!c) return; if (o.start != null) c.start = o.start; if (o.end != null) c.end = o.end;
      if (o.start == null && o.end == null) return;
      // 手動区間は語単位(karaoke)の時刻も字数比で割り直す。anchors={語番号:ms}は語頭を固定（語番号は0始まり・語のみ数える）
      const ws = c.segments.filter(x => x.s != null); const an = Object.entries(o.anchors || {}).map(([k, v]) => [+k, v]).sort((a, b) => a[0] - b[0]);
      const pts = [[0, c.start], ...an.filter(a => a[0] > 0), [ws.length, c.end - 60]];
      for (let q = 0; q < pts.length - 1; q++) { const [i0, t0_] = pts[q], [i1, t1_] = pts[q + 1]; const sl = ws.slice(i0, i1), tot = sl.reduce((a, w) => a + w.text.length + 1, 0); let cur = t0_; sl.forEach(w => { const d = (t1_ - t0_) * (w.text.length + 1) / tot; w.s = Math.round(cur); w.e = Math.round(cur + d); cur += d; }); }
      c._last = (c.end - 60) / 1000;
    });
  }
  for (let i = 0; i < cues.length - 1; i++) { if (_measIdx.has(i + 1)) cues[i].end = Math.min(cues[i].end, cues[i + 1].start); if (_measIdx.has(i)) cues[i].end = Math.min(cues[i].end, cues[i + 1].start); }
  Object.entries(meta.cueEndMs || {}).forEach(([i, ms]) => { if (cues[+i]) cues[+i].end = ms; });
  for (let i = 0; i < cues.length - 1; i++) { if (cues[i].end > cues[i + 1].start) cues[i + 1].start = cues[i].end; }
  cues.forEach(c => {
    const ws = c.segments.filter(x => x.s != null); if (!ws.length) return;
    const lim = c.end - 60; let prev = c.start;
    ws.forEach(w => { w.s = Math.min(Math.max(w.s, prev), lim - 30); w.e = Math.min(Math.max(w.e, w.s + 30), lim); prev = w.e; });
  });
  if (fs.existsSync(P("hook.json"))) {
    for (const h of rj("hook.json")) {
      const chars = [...h.ja], tot = chars.length, st = Math.round(h.s * 1000), en = Math.round(h.e * 1000);
      const pts = [[0, st], ...(h.a || []).map(([i, t]) => [i, Math.round(t * 1000)]), [tot, en]];
      const tAt = k => { for (let q = 0; q < pts.length - 1; q++) if (k <= pts[q + 1][0]) return pts[q][1] + (pts[q + 1][1] - pts[q][1]) * (k - pts[q][0]) / (pts[q + 1][0] - pts[q][0]); return en; };
      const segs = chars.map((ch, k) => ({ text: ch, s: Math.round(tAt(k)), e: Math.round(tAt(k + 1)) }));
      cues.push({ eng: h.ja, jpn: h.en, start: st, end: en, segments: segs, jaKaraoke: true });
    }
  }
  wj("captions.json", { youtubeId: meta.youtubeId, cues });
  if (!fs.existsSync(P("parts.json"))) { wj("parts.json", autoParts(cues)); console.log("[subvideo] parts.json を自動生成（labelを編集する）"); }
  console.log(`[subvideo] captions.json ${cues.length}キュー`);
}
function autoParts(cues) {
  const parts = []; let start = 0;
  for (let i = 0; i < cues.length; i++) {
    const dur = (cues[i].end - cues[start].start) / 1000; const nx = cues[i + 1];
    const gap = nx ? (nx.start - cues[i].end) / 1000 : 99;
    // fromIdx/toIdxで確定指定（from/toのテキスト一致は反復フレーズ(サビ等)で誤爆するため使わない）
    if (!nx || dur >= 50 || (dur >= 36 && gap >= 0.8)) { parts.push({ label: `Part ${parts.length + 1}`, fromIdx: start, toIdx: i }); start = i + 1; }
  }
  return parts;
}

// ---------------- plan (数値のみのdry-runサニティチェック。ffmpegを叩かない) ----------------
// parts.json + captions.json だけから各パートの fromIdx/toIdx・dur・OUT(outSec)・fO(fadeSec)・total・
// ロゴ表示秒(OUT-0.3)・59秒上限を計算して報告する。render()冒頭から自動で呼ばれ、❌があれば
// エンコード前に中断する。単独でも `node agent/src/subvideo.mjs plan --slug <slug>` で呼べる。
// lines.json（正）と captions.json（renderが読む）の eng/jpn 完全一致を検査。stale字幕のエンコード防止（2026-10-01 旧訳「俺」残存事故）。
function captionsStale() {
  const L = rj("lines.json").filter(l => l[1] != null), { cues: allCues } = rj("captions.json");
  const cues = allCues.filter(c => !c.jaKaraoke);
  if (L.length !== cues.length) { console.log(`❌ lines.json(jpn非null ${L.length}行) と captions.json(${cues.length}キュー) の数が不一致 → build を再実行`); return 1; }
  const diff = L.map((l, i) => (l[0] !== cues[i].eng || l[1] !== cues[i].jpn) ? i : -1).filter(i => i >= 0);
  if (diff.length) { console.log(`❌ captions.json が lines.json と不一致（cue idx: ${diff.join(",")}）→ build を再実行（または jpn を同期）してから render`); return 1; }
  return 0;
}
function sanityCheck() {
  const { cues } = rj("captions.json");
  const parts = rj("parts.json");
  let bad = 0;
  console.log(`[subvideo] plan: ${slug}（cues=${cues.length}）`);
  parts.forEach((p, n) => {
    const label = p.label || `Part ${n + 1}`;
    const a = p.fromIdx ?? cues.findIndex(c => c.eng.startsWith(p.from));
    const b = p.toIdx ?? cues.findIndex((c, i) => i >= a && c.eng.startsWith(p.to));
    if (a < 0 || b < 0) { console.log(`❌ ${label}: fromIdx/toIdx が見つからない (a=${a}, b=${b})`); bad++; return; }
    if (b > cues.length - 1) { console.log(`❌ ${label}: toIdx=${b} が captions.json のcues範囲(0〜${cues.length - 1})を超えている`); bad++; return; }
    const sel = cues.slice(a, b + 1);
    const t0 = p.t0 != null ? p.t0 : Math.max((a > 0 ? cues[a - 1].end : 0) / 1000, sel[0].start / 1000 - 0.4, 0);
    const dur = p.cutSec ?? sel.at(-1).end / 1000 + 0.6 - t0 + (p.tailSec || 0);
    const OUT = p.outSec ?? 2.8;
    const fO = p.fadeSec ?? (p.outSec != null ? Math.min(0.5, p.outSec) : 0.5);
    const total = dur + OUT;
    const logoVisible = OUT - 0.3;
    console.log(`  ${label}: idx ${a}-${b}/${cues.length - 1} t0=${t0.toFixed(2)}s dur=${dur.toFixed(2)}s OUT=${OUT} fO=${fO} total=${total.toFixed(2)}s ロゴ表示=${logoVisible.toFixed(2)}s`);
    if (logoVisible <= 0) { console.log(`  ❌ ロゴ非表示（OUT=${OUT} は0.3以下）`); bad++; }
    else if (logoVisible < 0.3) { console.log(`  ⚠️  ロゴほぼ見えない（表示 ${logoVisible.toFixed(2)}s）`); }
    if (total > 59.99 && !rj("meta.json").longOK) { console.log(`  ❌ total=${total.toFixed(2)}s が59.99秒を超えている（楽曲使用上限）`); bad++; }
  });
  console.log(bad ? `\n❌ plan NG: ${bad}件` : "\n✅ plan OK");
  return bad;
}

// タイトル標準(2026-12-01〜)は "tight"。Inter に無い文字(日本語等)を含む回は従来のASSタイトルに戻す
const isTight = m => m.titleStyle === "tight" && /^[\x20-\x7e\u00c0-\u024f\u2018\u2019]*$/.test(`${m.brand ?? ""}${m.sub ?? ""}${m.coverBrand ?? ""}${m.coverSub ?? ""}`);
const titleFx = (meta, style, t0, t1, text) => isTight(meta) ? "" : meta.titleFx === "hard" ? `Dialogue: 0,${t0},${t1},${style},,0,0,0,,{\\1c&HF2F2F2&\\3c&H000000&\\bord0\\4c&H8B1A5B&\\shad6\\fsp4}${esc(text)}\n` : !meta.titleFx ? `Dialogue: ${style === "Sub" ? 1 : 0},${t0},${t1},${style},,0,0,0,,${style === "Sub" && meta.subShear ? `{\\fax${meta.subShear}}` : ""}${(meta.titleWhite || []).reduce((t, w) => t.split(w).join(`{\\1c&HFFFFFF&}${w}{\\1c}`), esc(text))}\n`
  : `Dialogue: 0,${t0},${t1},${style},,0,0,0,,{\\1c&HFFC34F&\\3c&HFFC34F&\\bord16\\blur10\\1a&H60&\\3a&H50&}${esc(text)}\n`
  + `Dialogue: 1,${t0},${t1},${style},,0,0,0,,{\\1c&HD01F8B&\\3c&HFFFFFF&\\bord7\\blur1.5\\shad0\\frz-2}${esc(text)}\n`;
// ---------------- render ----------------
function geometry(mode) {
  const pr = spawnSync("ffprobe", ["-v", "error", "-select_streams", "v", "-show_entries", "stream=width,height,sample_aspect_ratio", "-of", "csv=p=0", P("src.mp4")], { encoding: "utf8" }).stdout.trim().split(",");
  const [w, h] = [+pr[0], +pr[1]]; const [sn, sd] = (pr[2] || "1:1").split(":").map(Number);
  let dar = (w * (sn && sd ? sn / sd : 1)) / h;
  const ev = x => Math.round(x / 2) * 2;
  const cd = spawnSync("ffmpeg", ["-ss", String(Math.round((rj("meta.json").duration || 60) * 0.4)), "-i", P("src.mp4"), "-t", "3", "-vf", "cropdetect=24:2:0", "-f", "null", "-"], { encoding: "utf8" }).stderr.match(/crop=(\d+):(\d+):(\d+):(\d+)/g);
  const lbSrc = cd ? +cd.at(-1).split(":")[3] : 0;
  const lb = Math.round(lbSrc * (mode === "reels" ? 1080 : 1280) / w);
  if (mode === "reels") {
    // 縦型ショート（Instagram/TikTok共通・分けない。恒久ルール16）。透かし・末尾ロゴあり。
    // Instagram安全域: 上300px(ヘッダー/プロフィール3:4切抜き) 下〜1540(キャプション) 右190px(いいね等のアイコン列)・左右100px(端末による左右切れ)
    // 字幕は映像に重ねる（黒20%半透明の帯を背にオーバーレイ。映像下の空きブロックには置かない）。恒久ルール14。
    // タイトル(brand/sub)は曲名・アーティスト名でなくキャッチフレーズ2行。レンダー前に必ず運営者に確認する（恒久ルール17）。フォントサイズは上下同一。
    const meta = rj("meta.json");
    // 黒帯クロップ: 映像内の上下黒帯が高さの8%以上なら切り落とし、タイトルと映像の間が空かないようにする（2026-10-10 Xzibit「X」: 4:3に16:9が入った素材）
    let crop = null; const VW0 = 1080;
    const cm = cd && cd.at(-1).match(/crop=(\d+):(\d+):(\d+):(\d+)/);
    if (cm && +cm[1] === w && +cm[4] >= h * 0.08 && !rj("meta.json").noCrop) { crop = { y: +cm[4], h: +cm[2] }; dar = (w * (sn && sd ? sn / sd : 1)) / crop.h; }
    if (!crop && VW0 / dar > 760 && !rj("meta.json").noCrop) { const ch = Math.round(h * 760 / (VW0 / dar)); crop = { y: Math.round((h - ch) * (rj("meta.json").portraitY ?? 0.35)), h: ch }; dar = (w * (sn && sd ? sn / sd : 1)) / ch; }
    const VW = 1080, VH = ev(VW / dar);
    const em = t => [...(t || "")].reduce((a, ch) => a + (ch.charCodeAt(0) > 0x2e80 ? 1 : 0.62), 0);
    const titleSz = Math.min(meta.titleSz || 110, Math.floor(1220 / Math.max(em(meta.brand), em(meta.sub), 1)));
    const brandY = meta.brandY || 300;
    const tight = meta.titleFont === "inter-black";
    const VY = meta.videoY || Math.round(brandY + titleSz * (tight ? 1.75 : 2.2));
    return { jpnOnly: !!meta.jpnOnly, overlay: true, al: 2, lb: crop ? 0 : lb, crop, W: 1080, H: 1920, VY, VW, VH, eng: meta.engSz || 44, jpn: meta.jpnSz || 36, koSz: meta.koSz || 38, gl: meta.glSz || 36, marg: 60, mL: 100, mR: 190, dynCard: false, jpMax: meta.jpMax || 21, glMax: 26, footY: 1600, titleFont: meta.titleFont, subFont: meta.subFont || (meta.titleFont ? undefined : "Inter ExtraBold"), subUpright: !!meta.subUpright, brandY, brandSz: titleSz, subY: Math.round(brandY + titleSz * (tight ? 0.67 : 1.25)), subSz: Math.round(titleSz * (meta.subScale || 1)), cardTopMax: 1540, glY: VY + VH + 40 };
  }
  const VW = 1280, VH = ev(VW / dar);
  return { lb, mL: 50, mR: 50, brandY: 190, brandSz: 68, subY: 275, subSz: 42, W: 1280, H: VH + 280, VY: 0, VW, VH, eng: 40, jpn: 34, gl: 26, engY: VH + 15, jpnY: VH + 115, glY: VH + 195, marg: 50, jpMax: 33, glMax: 44, footY: 0 };
}
const GOLD = "&H0000D7FF";
const PALETTE = { red: "&H000000FF", yellow: "&H0000FFFF", orange: "&H00007AFF", purple: "&H00A4007B", blue: "&H00FF8C00", green: "&H0000D704", green2: "&H003ADB2E", white: "&H00FFFFFF", cyan: "&H00FFFF00", rollin: "&H001640FF" };
function titleColors() {
  const meta = rj("meta.json");
  if (meta.titleColors && PALETTE[meta.titleColors[0]] && PALETTE[meta.titleColors[1]]) return meta.titleColors.map(k => PALETTE[k]);
  if (process.env.TITLE_RANDOM !== "1") { meta.titleColors = ["red", "white"]; wj("meta.json", meta); return [PALETTE.red, PALETTE.white]; }
  const names = Object.keys(PALETTE).filter(n => n !== "rollin");
  let h = 0; for (const ch of slug) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const a = names[h % names.length], rest = names.filter(n => n !== a);
  let b = rest[Math.floor(h / names.length) % rest.length];
  const SP = ["cyan", "green2"]; let A = a;
  if (SP.includes(a) && b !== "white") b = "white"; else if (SP.includes(b) && a !== "white") A = "white";
  meta.titleColors = [A, b]; wj("meta.json", meta);
  return [PALETTE[A], PALETTE[b]];
}
const wd = s => [...s].reduce((a, ch) => a + (/[\x00-\x7f]/.test(ch) ? (/[iljI'.,:;!|\s]/.test(ch) ? 0.32 : /[tfr()]/.test(ch) ? 0.42 : /[mwMW]/.test(ch) ? 0.85 : /[A-Z]/.test(ch) ? 0.68 : 0.58) : 1), 0);
const BR = "\u0001";
// 恒久ルール43: 日本語の折返しは「語の途中・括弧の途中・約物の直前」で切らない。トークン化＋禁則＋DPで最適な切れ目を選ぶ。
const KIN_HEAD = /^[、。」）』】！？!?…)ー・ゃゅょっぁぃぅぇぉゎ々,.，．]/;
const KIN_TAIL = /[「（『【(]$/;
const PARTICLE = /[はがをにでともへのやよね]$/;
function tokenizeJa(text, fine) {
  const out = []; let i = 0;
  while (i < text.length) {
    const r = text.slice(i); let m;
    if (!fine && /^[「（『【(]/.test(r)) {
      const cl = { "「": "」", "（": "）", "『": "』", "【": "】", "(": ")" }[r[0]]; const e = r.indexOf(cl);
      if (e > 0) { out.push(r.slice(0, e + 1)); i += e + 1; continue; }
    }
    if ((m = r.match(/^[A-Za-z0-9À-ÿ.'’&_\-+%$#@/:]+/))) { out.push(m[0]); i += m[0].length; continue; }
    if (!fine && (m = r.match(/^[ァ-ヶー・ヽヾ]+/))) { out.push(m[0]); i += m[0].length; continue; }
    if (fine && (m = r.match(/^[ァ-ヶー]+・?/))) { out.push(m[0]); i += m[0].length; continue; }
    if (!fine && (m = r.match(/^[一-龠々〇]+(?:[ぁ-ん]{2}|[まみむめもらりるれろせしすさきくけこたちつてなねぬひふほやゆよわ])[一-龠々〇]+/))) { out.push(m[0]); i += m[0].length; continue; }
    if (!fine && (m = r.match(/^[一-龠々〇]+/))) { out.push(m[0]); i += m[0].length; continue; }
    out.push(r[0]); i++;
  }
  const g = [];
  for (let q = 1; q < out.length; q++) if (out[q][0] === "(" && /[A-Za-z0-9]$/.test(out[q - 1])) { out[q - 1] += out[q]; out.splice(q, 1); q--; }
  for (const t of out) { if (g.length && (KIN_HEAD.test(t) || KIN_TAIL.test(g[g.length - 1]))) g[g.length - 1] += t; else g.push(t); }
  return g;
}
function breakPen(prev, next) {
  const pe = prev.at(-1), ns = next[0];
  if (/[、。！？!?…]/.test(pe)) return 0;
  if (/[\s　]/.test(pe)) return 0;
  if (/[」）』】]/.test(pe)) return 0.5;
  const ph = /[ぁ-ん]/.test(pe), nh = /[ぁ-ん]/.test(ns);
  if (ph) return PARTICLE.test(pe) && !nh ? 1 : nh ? 8 : 7;
  if (/[ァ-ヶー]/.test(pe) && /[一-龠々]/.test(ns)) return 9;
  if (/[一-龠々]/.test(pe)) return nh ? 8 : 3;
  return nh ? 3 : 2;
}
function wrapJa(text, max, minBreak = 0, wideBreak = false) {
  if (text.includes("\n")) return text.split("\n").map(t => wrapJa(t.trim(), max, 0, wideBreak)).join(BR);
  if (wd(text) <= max) return text;
  const tot = wd(text);
  for (const fine of [false, true]) {
    const toks = tokenizeJa(text, fine), n = toks.length;
    const W = toks.map(wd), pre = [0]; for (const w of W) pre.push(pre.at(-1) + w);
    const cpre = [0]; for (const t of toks) cpre.push(cpre.at(-1) + [...t].length);
    const width = (i, j) => pre[j] - pre[i] - (/[\s　]$/.test(toks[j - 1]) ? 0.55 : 0);
    for (let k = Math.max(2, Math.ceil(tot / max)); k <= Math.max(2, Math.ceil(tot / max)) + 2; k++) {
      const dp = Array.from({ length: k + 1 }, () => Array(n + 1).fill(Infinity)), bk = Array.from({ length: k + 1 }, () => Array(n + 1).fill(-1));
      dp[0][0] = 0;
      for (let l = 1; l <= k; l++) for (let j = 1; j <= n; j++) for (let i = l - 1; i < j; i++) {
        if (dp[l - 1][i] === Infinity) continue;
        const w = width(i, j); if (w > max) continue;
        let c = (w - tot / k) ** 2 * 0.12;
        if (i > 0) { if (cpre[i] < minBreak) continue; c += breakPen(toks[i - 1], toks[i]); }
        if (w < 4 && n > 1) c += 6;
        if (dp[l - 1][i] + c < dp[l][j]) { dp[l][j] = dp[l - 1][i] + c; bk[l][j] = i; }
      }
      if (dp[k][n] < Infinity) {
        const cuts = []; let j = n; for (let l = k; l >= 1; l--) { const i = bk[l][j]; cuts.unshift([i, j]); j = i; }
        return cuts.map(([i, j]) => toks.slice(i, j).join("").trim()).join(BR);
      }
    }
  }
  const chars = [...text]; let a2 = 0; const best = Math.min(chars.length - 1, Math.max(minBreak, chars.findIndex(ch => (a2 += wd(ch)) >= tot / 2) + 1));
  if (best < 1) return text;
  return wrapJa(chars.slice(0, best).join("").trim(), max, minBreak, wideBreak) + BR + wrapJa(chars.slice(best).join("").trim(), max, 0, wideBreak);
}
const esc = s => s.replace(/[{}\\]/g, "");
const ts = s => { const cs = Math.max(0, Math.round(s * 100)); return `${Math.floor(cs / 360000)}:${String(Math.floor(cs / 6000) % 60).padStart(2, "0")}:${String(Math.floor(cs / 100) % 60).padStart(2, "0")}.${String(cs % 100).padStart(2, "0")}`; };
function styles(L) {
  return `[Script Info]\nScriptType: v4.00+\nPlayResX: ${L.W}\nPlayResY: ${L.H}\nWrapStyle: 0\nScaledBorderAndShadow: yes\n\n[V4+ Styles]
Format: Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,OutlineColour,BackColour,Bold,Italic,Underline,StrikeOut,ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,Encoding
Style: Brand,${L.titleFont === "archivo-black" ? "Archivo Black" : L.titleFont === "outfit" ? "Outfit" : L.titleFont === "figtree" ? "Figtree" : L.titleFont === "anton" ? "Anton" : L.titleFont === "inter-black" ? "Inter Black" : "Inter ExtraBold"},${L.brandSz},${L.brandColor || "&H000000FF"},${L.brandColor || "&H000000FF"},&H00000000,&H00000000,${L.titleFont === "inter-black" || L.titleFont === "archivo-black" || L.titleFont === "anton" ? 0 : -1},0,0,0,100,100,${L.titleFont === "inter-black" ? (-0.05 * L.brandSz).toFixed(1) : 1},0,1,${L.tt ? 8 : 2},0,8,20,20,${L.brandY},1
Style: Sub,${L.subFont ? L.subFont : (L.titleFont === "archivo-black" ? "Archivo Black" : L.titleFont === "outfit" ? "Outfit" : L.titleFont === "figtree" ? "Figtree" : L.titleFont === "anton" ? "Anton" : L.titleFont === "inter-black" ? "Inter Black" : "Hiragino Sans")},${L.subSz},${L.subColor || "&H0000FFFF"},${L.subColor || "&H0000FFFF"},&H00000000,&H00000000,${L.subFont ? (L.subUpright ? "-1,0" : "-1,-1") : L.titleFont === "archivo-black" || L.titleFont === "anton" ? "0,0" : L.titleFont === "inter-black" ? "0,-1" : "-1,0"},0,0,100,100,${L.titleFont === "inter-black" ? (-0.05 * L.subSz).toFixed(1) : 0},0,1,${L.tt ? 5 : 2},0,8,20,20,${L.subY},1
Style: Part,Hiragino Sans,36,&H00CCCCCC,&H00CCCCCC,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,2,0,8,50,50,335,1
Style: Foot,Hiragino Sans,28,&H00888888,&H00888888,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,2,0,8,50,50,${L.footY},1
Style: Eng,Inter ExtraBold,${L.eng},${GOLD},&H80FFFFFF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,${L.tt ? 0 : 3},0,${L.al || 8},${L.mL},${L.mR},${L.engY || 0},1
Style: Ko,Apple SD Gothic Neo,${L.koSz},${GOLD},&H80FFFFFF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,${L.tt ? 0 : 3},0,${L.al || 8},${L.mL},${L.mR},${L.engY || 0},1
Style: Jpn,Hiragino Sans,${L.jpn},&H00FFFFFF,&H00FFFFFF,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,${L.tt ? 0 : 3},0,${L.al || 8},${L.mL},${L.mR},${L.jpnY || 0},1
Style: Card,Inter,20,&H00F6F6F6,&H00F6F6F6,&H00F6F6F6,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,0,0,0,1
Style: Tag,Inter,${L.tagSz || 25},&H00FFFFFF,&H00FFFFFF,&H00FFFFFF,&H00000000,-1,0,0,0,100,100,1,0,3,8,0,7,${L.mL + 36},${L.mR},${L.glY},1
Style: GTerm,Hiragino Sans,${L.gl + 2},&H00111111,&H00111111,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,0,0,7,${L.mL + 36},${L.mR},${L.glY + 58},1
Style: GMemo,Hiragino Sans,${L.gl - 4},&H00444444,&H00444444,&H00000000,&H00000000,0,0,0,0,100,100,0,0,1,0,0,7,${L.mL + 36},${L.mR},${L.glY + 58},1
Style: Gloss,Hiragino Sans,${L.gl},&H00DDDDDD,&H00DDDDDD,&H00000000,&H00000000,-1,0,0,0,100,100,0,0,1,2,0,8,${L.mL},${L.mR},${L.glY},1

[Events]\nFormat: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text\n`;
}
function events(L, sel, t0, dur, gloss, meta = {}) {
  const rel = ms => ms / 1000 - t0; let ev = "";
  const occ = new Map();
  const gk = c => { const base = Object.keys(gloss).filter(k => c.eng.startsWith(k.split("#")[0])); const n = (occ.get(c.eng) || 0) + 1; occ.set(c.eng, n); return base.find(k => k.endsWith("#" + n)) || base.find(k => !k.includes("#")); };
  const glRaw = sel.map(c => { const k = gk(c); return { c, g: k ? gloss[k] : null }; }).filter(x => x.g);
  // 同一見出し語が連続で再出現した場合は表示し直さず、最初の出現の終端キューを直近の再出現側まで延長する（連続表示化）
  // 恒久: 連続でなくても同一パート内で既出の見出し語は二度出さない（初出のみ。2026-10-09 kick-pushで「kick, push, coast」が再出現）
  const gl = [], seenTerm = new Set();
  for (const x of glRaw) {
    const prev = gl[gl.length - 1];
    if (prev && prev.g[0][0] === x.g[0][0]) { prev.extendTo = x.c; continue; }
    if (seenTerm.has(x.g[0][0])) continue;
    seenTerm.add(x.g[0][0]);
    gl.push(x);
  }
  // 縦型は英語の行数(推定)に合わせて日本語・カードの縦位置を詰める（Instagram安全域に収めるため）
  const cpl = Math.floor((L.W - L.mL - L.mR) / (L.eng * 0.6));
  const _el = spawnSync("/usr/bin/python3", [path.join(__dirname, "subvideo-measure.py")], { input: JSON.stringify({ font: path.join(FONTS, "Inter-ExtraBold.ttf"), size: L.eng, width: (L.W - L.mL - L.mR) / 0.83, texts: sel.map(c => c.eng) }), encoding: "utf8" });
  const _elMap = new Map(); try { const r = JSON.parse(_el.stdout); sel.forEach((c, i) => _elMap.set(c.eng, r[i])); } catch {}
  const engLines = c => L.jpnOnly ? 0 : (_elMap.get(c.eng) ?? Math.max(1, Math.ceil(c.eng.length * 1.06 / cpl)));
  const jpnMV = c => L.dynCard ? Math.round(L.engY + engLines(c) * L.eng * 1.22 + 14) : 0;
  const koLines = c => c.ko ? Math.ceil([...c.ko].length * L.koSz * 1.0 / (L.W - L.mL - L.mR)) : 0;
  const jpnLines = c => c.jpn ? wrapJa(c.jpn, L.jpMax, 0, !!L.jpnOnly).split(BR).length : 0;
  // ttBottom: 動画下端(VY+VH)からframe下端までの距離+余白(=映像の少し上に字幕を置くための、下端からのMarginV)
  const ttBottom = L.overlay ? Math.max(40, L.H - (L.VY + L.VH) + 30) : 0;
  const ttJpnMV = c => ttBottom;
  const ttEngMV = c => ttBottom + (c.jpn ? jpnLines(c) * L.jpn * 1.3 + 4 : 0);
  const cueBottom = c => jpnMV(c) + (c.jpn ? jpnLines(c) * L.jpn * 1.28 : 0);
  const TAGC = { AAVE: "&H00A4007B&", Slang: "&H0000A5FF&", "慣用句": "&H00FF8C00&", Memo: "&H0000D704&" };
  gl.forEach((x, k) => {
    const card = x.g[0][2];
    const endC = x.extendTo || x.c;
    const s = Math.max(0, rel(x.c.start)); let e = Math.max(rel(endC.end), s + (card ? 4.8 : 4.2)); if (gl[k + 1]) e = Math.min(e, rel(gl[k + 1].c.start)); e = Math.min(e, dur);
    if (card) {
      const fd = "{\\fad(80,120)}";
      const gy = L.overlay ? L.glY : L.dynCard ? Math.round(Math.max(...sel.filter(c => rel(c.start) < e && rel(c.end) > s).map(cueBottom), L.engY + 130) + 38) : L.glY;
      const mainW = Math.floor((L.W - L.mL - L.mR - 72) / (L.gl + 2) / 0.9);
      const blocks = []; let yy = gy;
      for (const [tm, d, tag, memo, fs0] of x.g) { const fs = typeof fs0 === "number" ? fs0 : undefined;
        const main = wrapJa(`${tm}　${d}`, Math.min(L.glMax, mainW), [...tm].length + 1); const mainH = main.split(BR).length * (L.gl + 14);
        const memoW = rj("meta.json").memoWd || Math.min(L.glMax + 3, Math.floor((L.W - L.mL - L.mR - 72) / (L.gl - 4) / 0.9)); const memoT = memo ? memo.split("\n").map(l => wrapJa(l, memoW)).join(BR) : ""; const memoLines = memo ? memoT.split(BR).length : 0;
        const off = x.g.length > 1 ? 50 : 58; const memoY = yy + off + mainH + 6; const endY = memo ? memoY + memoLines * (fs ? fs + 6 : L.gl + 6) : yy + off + mainH;
        blocks.push({ tm, tag, main, memoT, memo, fs, y: yy, memoY, off }); yy = endY + (x.g.length > 1 ? 8 : 18);
      }
      const cardTop = gy - 20, cardBot = yy - (x.g.length > 1 ? 8 : 18) + 20;
      const cw = L.W - L.mL - L.mR, ch = cardBot - cardTop, r = 26;
      if (L.cardTopMax && cardBot > L.cardTopMax) console.warn(`⚠️  注記カード下端 ${cardBot}px > 安全域 ${L.cardTopMax}px（${x.g[0][0]}）: 一口メモを短くする`);
      const shape = `m ${r} 0 l ${cw - r} 0 b ${cw} 0 ${cw} 0 ${cw} ${r} l ${cw} ${ch - r} b ${cw} ${ch} ${cw} ${ch} ${cw - r} ${ch} l ${r} ${ch} b 0 ${ch} 0 ${ch} 0 ${ch - r} l 0 ${r} b 0 0 0 0 ${r} 0`;
      ev += `Dialogue: 1,${ts(s)},${ts(e)},Card,,0,0,0,,${fd}{\\an7\\pos(${L.mL},${cardTop})\\p1}${shape}{\\p0}\n`;
      for (const B of blocks) {
        ev += `Dialogue: 3,${ts(s)},${ts(e)},Tag,,0,0,${B.y},,${fd}{\\3c${TAGC[B.tag] || "&H00999999&"}}${esc(B.tag)}\n`;
        ev += `Dialogue: 3,${ts(s)},${ts(e)},GTerm,,0,0,${B.y + B.off},,${fd}{\\b1}${esc(B.tm)}{\\b0\\c&H333333&}` + esc(B.main.slice(B.tm.length)).replaceAll(BR, NL) + "\n";
        if (B.memo) ev += `Dialogue: 3,${ts(s)},${ts(e)},GMemo,,0,0,${B.memoY},,${fd}${B.fs ? `{\\fs${B.fs}}` : ""}${esc(B.memoT).replaceAll(BR, NL).replace(/\*\*(.+?)\*\*/g, "{\\b1}$1{\\b0}")}\n`;
      }
      return;
    }
    const body = x.g.map(([tm, d]) => { const w = wrapJa(`${tm}　${d}`, L.glMax, [...tm].length + 1); return `{\\c${GOLD}&}${esc(tm)}{\\c&HDDDDDD&}` + esc(w.slice(tm.length)).replaceAll(BR, NL); }).join(NL);
    ev += `Dialogue: 2,${ts(s)},${ts(e)},Gloss,,0,0,0,,{\\fad(80,120)}${body}\n`;
  });
  const heldBackplates = new Set(meta.holdBackplateEng || []);
  for (let i = 0; i < sel.length; i++) {
    const c = sel[i];
    if (L.overlay) {
      // Eng/JpnスタイルはAlignment2(下端アンカー)。MarginVはframe下端からテキスト下端までの距離なので、
      // 下端座標は H-MarginV。カード矩形はこの下端アンカー基準で実際のテキストと一致させる。
      const pad = L.jpnOnly ? 8 : 12, eBot = L.H - ttEngMV(c), jBot = c.jpn ? L.H - ttJpnMV(c) : eBot;
      const eTop = L.jpnOnly ? jBot - jpnLines(c) * L.jpn * 1.2 : eBot - engLines(c) * L.eng * 1.08 - (c.ko ? koLines(c) * L.koSz * 1.2 + 6 : 0);
      const bx0 = L.mL - 24, bw = L.W - L.mL - L.mR + 48, by0 = Math.round(eTop - pad), bh = Math.round(jBot + pad - by0);
      // 同じ掛け声が続くときは、字幕の文字は各キューで反復しつつ、半透明の帯だけを連続表示する。
      const held = heldBackplates.has(c.eng);
      const below = (meta.jpnBelow || []).some(q => c.eng.startsWith(q));
      if (below) { ev += `Dialogue: 1,${ts(rel(c.start))},${ts(rel(c.end))},Jpn,,0,0,0,,{\\fad(60,100)\\an8\\pos(${Math.round((L.mL + L.W - L.mR) / 2)},${L.VY + L.VH + 40})}${esc(wrapJa(c.jpn, L.jpMax, 0, false)).replaceAll(BR, NL)}\n`; continue; }
      const prevHeld = held && sel[i - 1]?.eng === c.eng;
      if (!prevHeld) {
        let plateEnd = c.end;
        if (held) for (let j = i + 1; sel[j]?.eng === c.eng; j++) plateEnd = sel[j].end;
        ev += `Dialogue: -1,${ts(rel(c.start))},${ts(rel(plateEnd))},Card,,0,0,0,,{\\fad(60,100)\\an7\\pos(${bx0},${by0})\\1a&H99&\\1c&H000000&\\p1}m 0 0 l ${bw} 0 l ${bw} ${bh} l 0 ${bh}{\\p0}\n`;
      }
    }
    let ptr = Math.max(c.start, t0 * 1000), eng = "";
    if (c.koSegs) eng = "{\\1c&H00FFFFFF&}" + esc(c.segments.map(g => g.text).join(""));
    else for (const sg of c.segments) { if (sg.s == null) { eng += esc(sg.text); continue; } eng += `{\\k${Math.round(Math.max(0, sg.s - ptr) / 10)}}{\\kf${Math.max(1, Math.round((sg.e - sg.s) / 10))}}${esc(sg.text)}`; ptr = sg.e; }
    if (!L.jpnOnly) ev += `Dialogue: 0,${ts(rel(c.start))},${ts(rel(c.end))},Eng,,0,0,${L.overlay ? ttEngMV(c) : 0},,{\\fad(60,100)}${eng}\n`;
    if (c.ko) ev += `Dialogue: 1,${ts(rel(c.start))},${ts(rel(c.end))},Ko,,0,0,${ttEngMV(c) + Math.round(engLines(c) * L.eng * 1.12) + 4},,{\\fad(60,100)}${c.koSegs ? (() => { let q = Math.max(c.start, t0 * 1000), o = ""; for (const sg of c.koSegs) { o += `{\\k${Math.round(Math.max(0, sg.s - q) / 10)}}{\\kf${Math.max(1, Math.round((Math.min(sg.e, c.end) - sg.s) / 10))}}${esc(sg.text)}`; q = Math.min(sg.e, c.end); } return o; })() : esc(c.ko)}\n`;
    if (c.jpn) ev += `Dialogue: 1,${ts(rel(c.start))},${ts(rel(c.end))},Jpn,,0,0,${L.overlay ? ttJpnMV(c) : jpnMV(c)},,{\\fad(60,100)}${esc(wrapJa(c.jpn, L.jpMax, 0, !!L.jpnOnly)).replaceAll(BR, NL)}\n`;
  }
  return ev;
}
const LOGO = path.resolve(AGENT, "assets/brand/wax-think-logo.png");
// meta.titleStyle="tight" のタイトルはASSでなくPNG層で重ねる（無指定は従来どおりASS）
const tightTitle = () => isTight(rj("meta.json"));
function titlePng(L, brand, sub) {
  const m = rj("meta.json"), out = P("renders/reels/title.png");
  const colors = titleColors().map(c => [8, 6, 4].map(i => parseInt(c.slice(i, i + 2), 16)));
  const r = spawnSync("/usr/bin/python3", [path.join(__dirname, "subvideo-title.py")], { input: JSON.stringify({ font: path.join(FONTS, "Inter-BlackItalic.ttf"), brand: brand ?? m.brand, sub: sub ?? m.sub, colors, W: L.W, H: L.H, bottom: L.VY - 12, out }), encoding: "utf8" });
  if (r.status !== 0) { console.error("[subvideo] タイトル画像の生成に失敗\n" + r.stderr); process.exit(1); }
  return out;
}
function ffrender(L, base, ass, ss, dur, outOverride) {
  fs.writeFileSync(base + ".ass", ass);
  const title = tightTitle() ? titlePng(L, undefined, outOverride?.sub) : null;
  const OUT = outOverride?.OUT ?? 2.8, fO = outOverride?.fO ?? 0.5, wmW = L.W === 1080 ? 210 : 170, endW = L.W === 1080 ? 560 : 520, total = dur + OUT;
  const wx = (() => { try { if (rj("meta.json").wmLeft) return L.W === 1080 ? 100 : 20; } catch {} return L.W - wmW - (L.W === 1080 ? 130 : 20); })(), wy = L.VY + L.lb + (L.W === 1080 ? 22 : 18);
  const thru = !!outOverride?.thru;
  const over = outOverride?.logoOver;
  const fc = `[0:v]${thru && !over ? `trim=duration=${dur.toFixed(3)},setpts=PTS-STARTPTS,` : ""}${L.crop ? `crop=iw:${L.crop.h}:0:${L.crop.y},` : ""}scale=${L.VW}:${L.VH},setsar=1,pad=${L.W}:${L.H}:0:${L.VY}:black,ass=${base}.ass:fontsdir=${FONTS},setsar=1[${title ? "pre" : "base"}];` + (title ? `[pre][2:v]overlay=0:0[base];` : "")
    + `[1:v]format=rgba,split=2[a][b];[a]scale=${wmW}:-1,colorchannelmixer=aa=0.4[wm];[base][wm]overlay=${wx}:${wy}[v1];`
    + (over
    ? `[v1]null[v2];[b]scale=${endW}:-1,fade=t=in:st=0:d=0.6:alpha=1,setpts=PTS+${Number(over).toFixed(2)}/TB[lg];[v2][lg]overlay=(W-w)/2:(H-h)/2:eof_action=pass[v];`
    : `[v1]fade=t=out:st=${(dur - fO).toFixed(2)}:d=${fO},tpad=stop_mode=add:stop_duration=${OUT}:color=black[v2];`
    + `[b]scale=${endW}:-1,fade=t=in:st=0:d=0.6:alpha=1,setpts=PTS+${(dur + 0.3 - (outOverride?.lead ?? 0)).toFixed(2)}/TB[lg];`
    + `[v2][lg]overlay=(W-w)/2:(H-h)/2:eof_action=pass[v];`)
    + `[0:a]afade=t=out:st=${thru ? (outOverride?.aF ? (total - outOverride.aF).toFixed(2) : dur.toFixed(2)) : (dur - (outOverride?.aF ?? rj("meta.json").aFade ?? 0.6)).toFixed(2)}:d=${thru ? (outOverride?.aF ?? OUT) : (outOverride?.aF ?? rj("meta.json").aFade ?? 0.6)},apad=whole_dur=${total.toFixed(2)}[aud]`;
  sh("ffmpeg", ["-y", "-loglevel", "error", ...ss, "-i", P("src.mp4"), "-loop", "1", "-framerate", "30", "-t", total.toFixed(2), "-i", LOGO, ...(title ? ["-i", title] : []), "-filter_complex", fc, "-map", "[v]", "-map", "[aud]", "-t", total.toFixed(2), "-c:v", "libx264", "-crf", "21", "-preset", "medium", "-pix_fmt", "yuv420p", "-r", "30", "-c:a", "aac", "-b:a", "192k", "-movflags", "+faststart", base + ".mp4"]);
}
function render() {
  if (captionsStale() > 0) { console.error("[subvideo] captions.json が古いためrenderを中止"); process.exit(1); }
  if (sanityCheck() > 0) { console.error("[subvideo] plan チェックで❌が出たためrenderを中止（ffmpegは実行していない）"); process.exit(1); }
  const mode = arg("mode", "all"); const { cues } = rj("captions.json"); const meta = rj("meta.json");
  const gloss = fs.existsSync(P("glossary.json")) ? rj("glossary.json") : {};
  const parts = rj("parts.json"); fs.mkdirSync(P("renders/reels"), { recursive: true });
  if (mode === "full" || mode === "all") {
    const L = geometry("full"); const dur = meta.duration || 600;
    ffrender(L, P(`renders/${slug}_subs`), styles(L) + events(L, cues, 0, dur, gloss, meta), [], dur);
    console.log("[subvideo] full 完了");
  }
  if (mode === "reels" || mode === "all") {
    // 恒久ルール16: Instagram/TikTokで版を分けない。1本の縦型ショートを両方に使う（透かし・末尾ロゴは常にあり）。
    const L = geometry("reels");
    [L.brandColor, L.subColor] = titleColors();
    parts.forEach((p, n) => {
      const a = p.fromIdx ?? cues.findIndex(c => c.eng.startsWith(p.from)), b = p.toIdx ?? cues.findIndex((c, i) => i >= a && c.eng.startsWith(p.to));
      if (a < 0 || b < 0) throw new Error(`parts.json の範囲が見つからない: Part ${n + 1}`);
      // 恒久ルール20: fromIdx/toIdxはcaptions.json cues配列（jpn非nullのみ・0始まり）の添字。lines.jsonの行番号と混同すると
      // 範囲外がslice()で黙って切り詰められ、意図と違う区間が無音で出力される(2026-09-28実際に発生)。範囲外は必ずエラーにする。
      if (b > cues.length - 1) throw new Error(`parts.json Part ${n + 1}: toIdx=${b} が captions.json のcues範囲(0〜${cues.length - 1})を超えている。fromIdx/toIdxはlines.jsonの行番号ではなくcaptions.json.cuesの添字（jpn未設定行は除外済み）`);
      const sel = cues.slice(a, b + 1);
      const t0 = p.t0 != null ? p.t0 : Math.max((a > 0 ? cues[a - 1].end : 0) / 1000, sel[0].start / 1000 - 0.4, 0);
      const dur = p.cutSec ?? sel.at(-1).end / 1000 + 0.6 - t0 + (p.tailSec || 0);
      let ev = titleFx(meta, "Brand", ts(0), ts(dur), meta.brand);
      // 恒久ルール13/15: ヘッダーは曲名・アーティスト名・Verse/Partラベルを出さない。meta.sub のキャッチフレーズのみ。
      if (p.sub ?? meta.sub) ev += titleFx(meta, "Sub", ts(0), ts(dur), p.sub ?? meta.sub);
      if (meta.footer) ev += `Dialogue: 0,${ts(0)},${ts(dur)},Foot,,0,0,0,,${esc(meta.footer)}\n`;
      const thru = p.audioThru !== false;
      const outOverride = { sub: p.sub, thru, lead: p.logoLead, logoOver: p.logoOver, OUT: p.outSec, fO: p.fadeSec ?? (p.outSec != null ? Math.min(0.5, p.outSec) : undefined), aF: p.aFade };
      ffrender(L, P(`renders/reels/part${n + 1}`), styles(L) + ev + events(L, sel, t0, dur, gloss, meta), ["-ss", String(t0), "-t", String(thru ? dur + (p.outSec ?? 2.8) : dur)], dur, outOverride);
      console.log(`[subvideo] part${n + 1}: ${t0.toFixed(1)}s +${dur.toFixed(1)}s`);
    });
    // カバー写真用PNG（毎回出す）: 黒地にタイトル(brand/sub)のみ。字幕・注記・透かし・ロゴなし。運営者が映像のスクショを貼って使う
    const cass = P("renders/reels/cover.ass");
    fs.writeFileSync(cass, styles(L) + titleFx(meta, "Brand", ts(0), ts(1), meta.coverBrand ?? meta.brand) + ((meta.coverSub ?? meta.sub) ? titleFx(meta, "Sub", ts(0), ts(1), meta.coverSub ?? meta.sub) : ""));
    const wmW = 210, wx = meta.wmLeft ? 100 : L.W - wmW - 130, wy = L.VY + L.lb + 22;
    spawnSync("ffmpeg", ["-y", "-v", "error", "-f", "lavfi", "-i", `color=c=black:s=${L.W}x${L.H}:d=1`, "-i", LOGO, ...(tightTitle() ? ["-i", titlePng(L, meta.coverBrand, meta.coverSub)] : []), "-filter_complex", `[0:v]ass=${cass}:fontsdir=${FONTS}${tightTitle() ? "[pre];[pre][2:v]overlay=0:0" : ""}[b];[1:v]format=rgba,scale=${wmW}:-1,colorchannelmixer=aa=0.4[wm];[b][wm]overlay=${wx}:${wy}`, "-frames:v", "1", P("renders/reels/cover.png")]);
    console.log("[subvideo] cover.png 出力（タイトルのみ・映像は運営者がスクショを貼る）");
  }
}

// ---------------- check (DoD) ----------------
function check() {
  let bad = 0; const ok = (c, m, warn = false) => { console.log(`${c ? "✅" : warn ? "⚠️ " : "❌"} ${m}`); if (!c && !warn) bad++; };
  const L = rj("lines.json"), { cues } = rj("captions.json"), rep = rj("align-report.json"), meta = rj("meta.json");
  ok(meta.layoutOverrideReason || meta.titleSz == null && meta.brandY == null && meta.videoY == null, "タイトルのサイズ/位置overrideなし（標準110・長い行は自動縮小。恒久ルール21）");
  for (const f of fs.readdirSync(P("renders/reels")).filter(f => f.endsWith(".ass"))) ok(!/^Dialogue: \d+,-|^Dialogue: \d+,[^,]*,-/m.test(fs.readFileSync(P("renders/reels/" + f), "utf8")), `${f}: 負の時刻のイベントなし（先頭キューのカラオケ崩れ防止）`);
  ok(captionsStale() === 0, "captions.json が lines.json と一致（eng/jpn）");
  { const gj = fs.existsSync(P("glossary.json")) ? JSON.parse(fs.readFileSync(P("glossary.json"), "utf8")) : {}; const bad = Object.values(gj).flat().filter(c => [c[1], c[3]].some(t => /(です|ます|ました|でした|ません|ください)[。]?$/.test(t || ""))).map(c => c[0]); ok(bad.length === 0, `注記カードの文が敬体でない（恒久ルール53・体言止め/常体）${bad.length ? " 該当: " + bad.join(",") : ""}`); }
  { const gtxt = fs.existsSync(P("glossary.json")) ? fs.readFileSync(P("glossary.json"), "utf8") : ""; const bad = gtxt.match(/f+u+c+k|nigg(a|er)|bitch|faggot|\bcunt|pussy|\bdicks?\b|whore|shit/gi) || []; ok(bad.length === 0, `注記カード(見出し/意味/一口メモ)に卑語の生表記なし（恒久ルール36・伏せ字: f**k/ni**a/b**ch/sh*t等）${bad.length ? " 該当: " + [...new Set(bad.map(x => x.toLowerCase()))].join(",") : ""}`); }
  ok(!meta.footer, "footerは空（恒久ルール3・検索誘導文を入れない）");
  ok(!/と読める|かもしれない|と思われる|ではないか|だろう|誇張/.test(fs.existsSync(P("glossary.json")) ? fs.readFileSync(P("glossary.json"), "utf8") : ""), "glossaryに推量表現・「誇張」なし（恒久ルール30・47・断定できない事実は載せない）");
  ok(cues.length > 0, `キュー ${cues.length}本`);
  ok(cues.every((c, i) => i === 0 || c.start >= cues[i - 1].end), "キューが時系列・非重複");
  { const gl0 = fs.existsSync(P("glossary.json")) ? rj("glossary.json") : {}; const texts = [...cues.filter(c => !c.jaKaraoke).map(c => c.jpn).filter(Boolean).map(t => [t, 21, 0]), ...Object.values(gl0).flatMap(v => v.flatMap(e => [[`${e[0]}　${e[1]}`, 21, [...e[0]].length + 1], ...(e[3] ? String(e[3]).split("\n").map(m => [m, 27, 0]) : [])]))]; const badWrap = [];
    for (const [t, mx, mb] of texts) { const ls = wrapJa(t, mx, mb).split(BR); ls.forEach((l, k) => { const nx = ls[k + 1]; if (KIN_HEAD.test(l[0] || "") || (nx && (KIN_TAIL.test(l) || (/[A-Za-z0-9]$/.test(l) && nx[0] === "(") || (/[A-Za-z0-9]$/.test(l) && /^[A-Za-z0-9]/.test(nx) && t.includes(l.slice(-6) + nx.slice(0, 6))) || (/[ァ-ヶー]$/.test(l) && /^[ァ-ヶー]/.test(nx) && t.includes(l.slice(-6) + nx.slice(0, 6)))))) badWrap.push(t.slice(0, 12)); }); }
    ok(!badWrap.length, `日本語の折返しが語・括弧・約物の途中で切れない（恒久ルール43）${badWrap.length ? " 該当: " + badWrap.join(" / ") : ""}`); }
  ok(cues.every(c => { const w = c.segments.filter(s => s.s != null); return !w.length || (w[0].s >= c.start && w.at(-1).e <= c.end && w.every((x, k) => x.e > x.s && (!k || x.s >= w[k - 1].e))); }), "カラオケ語時刻がキュー内・単調（着色が途切れない）");
  const ign = rj("meta.json").alignIgnore || [];
  const badLines = rep.stats.filter(s => s.bad && !ign.includes(s.i)).map(s => s.i);
  if (ign.length) console.log(`ℹ️  人が確認済みで除外した行: ${ign.join(",")}（meta.alignIgnore）`);
  ok(badLines.length === 0, `YT字幕/語長との不整合なし（残 ${badLines.length}行: ${badLines.join(",")}）`);
  const med = rep.stats.filter(s => s.ytMedian != null && s.ytN >= 3 && !s.hidden).map(s => Math.abs(s.ytMedian)).sort((a, b) => a - b);
  ok(med.length === 0 || med[Math.floor(med.length * 0.9)] <= 0.3, `YT字幕との差 p90=${med.length ? med[Math.floor(med.length * 0.9)].toFixed(2) : "n/a"}s（≤0.30）`, true);
  const longC = cues.filter(c => (c.end - c.start) > 6500 && c.segments.filter(s => s.s != null).length >= 8);
  ok(longC.length === 0, `長すぎる字幕(>6.5s)なし（${longC.length}本→lines.jsonで分割）`, true);
  const hidden = L.filter(l => !l[1]).length; console.log(`ℹ️  非表示行 ${hidden}（聞き取り不能/掛け合い。字幕の空白になる）`);
  const gl = fs.existsSync(P("glossary.json")) ? rj("glossary.json") : {};
  const orphan = Object.keys(gl).filter(k => !cues.some(c => c.eng.startsWith(k.split("#")[0])));
  ok(orphan.length === 0, `glossaryの対応キュー切れなし（${orphan.length}件）`);
  ok(Object.keys(gl).length >= 8, `注記カード8枚以上（${Object.keys(gl).length}枚・恒久ルール29。Slang/Memoを多めに）`);
  // AAVEタグ誤分類ガード: 代表的なAAVE文法/語彙のホワイトリストに無い語がAAVEタグだと⚠️（機械的な正誤判定はできないため気づき促しのみ）
  const AAVE_WL = ["ain't", "finna", "steady", "they self", "he go", "she go", "been", "copula", "habitual be", "double negative", "y'all", "gon'", "tryna", "he be", "she be", "they be", "ain t"];
  const aaveTags = Object.entries(gl).flatMap(([k, arr]) => arr.filter(e => e[2] === "AAVE").map(e => ({ k, word: e[0] })));
  const suspectAAVE = aaveTags.filter(({ word }) => !AAVE_WL.some(w => word.toLowerCase().includes(w)));
  if (suspectAAVE.length) console.log(`⚠️  AAVEタグ要確認（ホワイトリスト外・文法現象か再確認）: ${suspectAAVE.map(s => s.word).join(", ")}`);
  const nz = s => s.toLowerCase().replace(/[’']/g, "").replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
  const cueOf = k => cues.find(c => c.eng.startsWith(k.split("#")[0]));
  const badHead = Object.entries(gl).flatMap(([k, arr]) => { const c = cueOf(k); return c ? arr.filter(e => !e[0].split("/").every(seg => nz(c.eng).includes(nz(seg)))).map(e => e[0]) : []; });
  ok(badHead.length === 0, `注記カードの見出し語が、そのキューの歌詞に実在する（恒久ルール47）${badHead.length ? " 不一致: " + badHead.join(", ") : ""}`);
  const mj = fs.existsSync(P("meta.json")) ? rj("meta.json") : {};
  if (mj.cardSrc) {
    const noSrc = Object.values(gl).flat().filter(e => ["Slang", "慣用句", "AAVE"].includes(e[2]) && !/^https?:\/\//.test(String(e[4] || ""))).map(e => e[0]);
    ok(noSrc.length === 0, `Slang/慣用句/AAVEカードに出典URL(5番目の要素)がある（辞書で裏取りできない語はMemoにする・恒久ルール51）${noSrc.length ? " 欠落: " + noSrc.join(", ") : ""}`);
  }
  const uncarded = cues.filter(c => c.jpn).flatMap(c => { const has = Object.entries(gl).filter(([k]) => cueOf(k) === c).flatMap(([, a]) => a.map(e => nz(e[0]))).join(" "); return [...c.eng.split(/\s+/).slice(1)].filter(w => /^[A-Z][A-Za-z]+/.test(w) && !has.includes(nz(w.replace(/[^A-Za-z']/g, "")))).map(w => w.replace(/[^A-Za-z']/g, "")); });
  if (uncarded.length) console.log(`⚠️  固有名詞/ブランドらしき語にカードなし（要否を確認）: ${[...new Set(uncarded)].join(", ")}`);
  const parts = rj("parts.json"); let over = 0;
  for (let n = 1; n <= parts.length; n++) {
    const f = P(`renders/reels/part${n}.mp4`);
    if (!fs.existsSync(f)) { ok(false, `part${n}.mp4 が無い`); continue; }
    const pr = spawnSync("ffprobe", ["-v", "error", "-select_streams", "v", "-show_entries", "stream=width,height,sample_aspect_ratio:format=duration", "-of", "default=nw=1", f], { encoding: "utf8" }).stdout;
    const g = k => (pr.match(new RegExp(`${k}=(.*)`)) || [])[1];
    const dur = Number(g("duration"));
    ok(g("sample_aspect_ratio") === "1:1" && g("width") === "1080" && g("height") === "1920", `part${n}: 1080x1920 SAR1:1 ${dur.toFixed(0)}s`);
    if (dur > 90) over++;
  }
  ok(over === 0, "全パート90秒以内");
  { // 恒久ルール16: Instagram/TikTok共通の1本なので、TikTok側の楽曲使用上限59秒を常に守る
    let ttOver = 0, ttChecked = 0;
    for (let n = 1; n <= parts.length; n++) {
      const f = P(`renders/reels/part${n}.mp4`);
      if (!fs.existsSync(f)) continue;
      const dur = Number(spawnSync("ffprobe", ["-v", "error", "-show_entries", "format=duration", "-of", "default=nw=1:nk=1", f], { encoding: "utf8" }).stdout.trim());
      ttChecked++; if (dur > 59.99) ttOver++;
    }
    ok(ttChecked > 0 && (ttOver === 0 || rj("meta.json").longOK), "全パート59.99秒以内（楽曲使用の上限・Instagram/TikTok共通）");
  }
  const full = P(`renders/${slug}_subs.mp4`);
  if (fs.existsSync(full)) { const pr = spawnSync("ffprobe", ["-v", "error", "-select_streams", "v", "-show_entries", "stream=sample_aspect_ratio", "-of", "csv=p=0", full], { encoding: "utf8" }).stdout.trim(); ok(pr === "1:1", "full: SAR 1:1"); }
  console.log(bad ? `\n❌ ${bad}件` : "\n✅ DoD OK"); process.exit(bad ? 1 : 0);
}

function coverphoto() {
  const shot = arg("shot"); const L = geometry("reels"), meta = rj("meta.json"); const wmW = 210, wx = meta.wmLeft ? 100 : L.W - wmW - 130, wy = L.VY + L.lb + 22;
  const cap = arg("caption"), out = arg("out", "cover_photo.png");
  const dim = spawnSync("ffprobe", ["-v", "error", "-select_streams", "v:0", "-show_entries", "stream=width,height", "-of", "csv=p=0", shot], { encoding: "utf8" }).stdout.trim().split(",").map(Number);
  const ph = Math.round(dim[1] * L.W / dim[0]);
  const dt = cap ? `[wo]drawtext=fontfile=${path.join(FONTS, "Outfit-Bold.ttf")}:text='${cap.replace(/'/g, "\\\\'")}':fontcolor=white:fontsize=${meta.capSz || 80}:x=(w-text_w)/2:y=${L.VY + ph + 50}` : "";
  sh("ffmpeg", ["-y", "-v", "error", "-i", P("renders/reels/cover.png"), "-i", shot, "-i", LOGO, "-filter_complex", `[1:v]scale=${L.W}:-2,setsar=1[s];[0:v][s]overlay=0:${L.VY}[o];[2:v]format=rgba,scale=${wmW}:-1,colorchannelmixer=aa=0.4[wm];[o][wm]overlay=${wx}:${wy}${cap ? "[wo];" + dt : ""}`, P("renders/reels/" + out)]);
  console.log(`[subvideo] ${out} 出力（透かし付き）`);
}
({ init, align, build, render, check, coverphoto, plan: () => process.exit(sanityCheck() > 0 ? 1 : 0), run: () => { align(); build(); render(); check(); } }[cmd] || (() => { console.error("unknown cmd"); process.exit(1); }))();
