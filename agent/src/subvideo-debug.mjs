// ズレ調査用デバッグクリップ: node agent/src/subvideo-debug.mjs --slug S --from 22 --to 30 [--speed 0.5] | --cue 13-17（キュー番号→clip秒に自動換算。推奨）
// from/to は clip時刻（リールの秒）。左下にclip秒(0.01桁)・中央下に現行字幕の英語行(発声中の語は黄色)を焼く。absは出さない。
import fs from "fs"; import path from "path"; import { execFileSync } from "child_process";
const a = process.argv.slice(2), g = k => { const i = a.indexOf("--" + k); return i < 0 ? null : a[i + 1]; };
const slug = g("slug"), D = path.resolve("agent/subvideo", slug);
const speed = +(g("speed") || 0.5);
const J = f => JSON.parse(fs.readFileSync(path.join(D, f), "utf8"));
const cues = (x => Array.isArray(x) ? x : x.cues)(J("captions.json")), parts = J("parts.json"), p = parts[+(g("part") || 0)];
const sel = cues.slice(p.fromIdx, p.toIdx + 1);
const t0 = p.t0 != null ? p.t0 : Math.max((p.fromIdx > 0 ? cues[p.fromIdx - 1].end : 0) / 1000, sel[0].start / 1000 - 0.4, 0);
let from = +g("from"), to = +g("to");
if (g("cue")) { const [ca, cb] = g("cue").split("-").map(Number), k = cues.slice(p.fromIdx, p.toIdx + 1); const A = k[ca - p.fromIdx], B = k[(cb ?? ca) - p.fromIdx]; if (!A || !B) { console.error(`--cue ${g("cue")} はパート範囲(${p.fromIdx}-${p.toIdx})外`); process.exit(2); } from = Math.max(0, A.start / 1000 - t0 - 1); to = B.end / 1000 - t0 + 1; }
if (!(to > from)) { console.error("clip秒の --from/--to（リールの秒）か --cue A-B（キュー番号）を指定。--from/--toにキュー番号を入れない"); process.exit(2); }
const nIn = sel.filter(c => c.end / 1000 - t0 >= from && c.start / 1000 - t0 <= to).length;
console.log(`clip ${from.toFixed(2)}-${to.toFixed(2)}s にキュー${nIn}本 / パート尺は${((sel.at(-1).end / 1000 - t0)).toFixed(1)}s`);
if (!nIn) { console.error("範囲にキューが0本。clip秒の指定を確認"); process.exit(2); }
const T = s => { const h = Math.floor(s / 3600), m = Math.floor(s % 3600 / 60), x = s % 60; return `${h}:${String(m).padStart(2, "0")}:${x.toFixed(2).padStart(5, "0")}`; };
let ev = "", out = (s, e, st, txt) => { ev += `Dialogue: 0,${T(s)},${T(e)},${st},,0,0,0,,${txt}\n`; };
const rt = s => (s - from) / speed;
const dur = (to - from) / speed;
for (let t = from; t < to; t += 0.01) out(rt(t), rt(t + 0.01) + 0.001, "T", `${t.toFixed(2)}`);
let _n = 0; for (const c of sel) { const cs = c.start / 1000 - t0, ce = c.end / 1000 - t0; for (const s of c.segments || []) s.lab = (ce < from || cs > to || s.s == null) ? 0 : ++_n; }
for (const c of sel) {
  const segs = (c.segments || []).filter(s => s.s != null);
  const cs = c.start / 1000 - t0, ce = c.end / 1000 - t0;
  if (ce < from || cs > to) continue;
  const edges = [cs, ...segs.flatMap(s => [s.s / 1000 - t0, s.e / 1000 - t0]), ce].sort((x, y) => x - y);
  for (let i = 0; i < edges.length - 1; i++) {
    const m = (edges[i] + edges[i + 1]) / 2; if (edges[i + 1] <= edges[i]) continue;
    const txt = (c.segments || []).map(s => (s.lab ? `{\\fs50\\c&H00FF00&}${2*s.lab-1}{\\r}` : "") + (s.s != null && s.s / 1000 - t0 <= m && m < s.e / 1000 - t0 ? `{\\c&H00FFFF&}${s.text}{\\c&HFFFFFF&}` : s.text) + (s.lab ? `{\\fs50\\c&H00FF00&}${2*s.lab}{\\r}` : "")).join("");
    out(rt(Math.max(edges[i], from)), rt(Math.min(edges[i + 1], to)), "L", txt);
  }
}
const hdr = `[Script Info]\nScriptType: v4.00+\nPlayResX: 1920\nPlayResY: 1080\n[V4+ Styles]\nFormat: Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,OutlineColour,BackColour,Bold,Italic,Underline,StrikeOut,ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,Encoding\nStyle: T,Helvetica,80,&H0000FFFF,&H0000FFFF,&H00000000,&HAA000000,-1,0,0,0,100,100,0,0,3,2,0,5,30,30,0,1\nStyle: L,Helvetica,64,&H00FFFFFF,&H00FFFFFF,&H00000000,&HAA000000,-1,0,0,0,100,100,0,0,3,2,0,2,30,30,170,1\n[Events]\nFormat: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text\n`;
const ass = path.join(D, "renders", `debug_${from}-${to}.ass`); fs.writeFileSync(ass, hdr + ev);
const o = path.join(D, "renders", `debug_${from}-${to}_x${speed}.mp4`);
execFileSync("ffmpeg", ["-y", "-v", "error", "-ss", String(t0 + from), "-t", String(to - from), "-i", path.join(D, "src.mp4"), "-vf", `setpts=${1 / speed}*(PTS-STARTPTS),ass=${ass}`, "-af", `atempo=${speed}`, "-c:v", "libx264", "-crf", "24", "-preset", "veryfast", o], { stdio: "inherit" });
console.log(o);
