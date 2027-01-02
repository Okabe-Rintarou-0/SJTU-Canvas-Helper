import { Box, useMediaQuery } from "@mui/material";
import { useEffect, useState } from "react";

const recordings: Record<string, string> = import.meta.env.TOUR_RECORDINGS ?? {};
const duration = 5600;
const ink = "#19324b";
const green = "#00855d";
const slate = "#c9d6e2";
const ease = (v: number) => { const x = Math.max(0, Math.min(1, v)); return x * x * (3 - 2 * x); };

function Illustration({ scene, t }: { scene: string; t: number }) {
  const step = (start: number, end: number) => ease((t - start) / (end - start));
  const line = (x: number, y: number, width: number, color = slate) =>
    <rect x={x} y={y} width={width} height={7} rx={3.5} fill={color} />;
  const cursor = (x: number, y: number) => <g transform={"translate(" + x + " " + y + ")"}>
    <path d="M0 0L5 27L11 19L18 30L24 26L17 16L27 14Z" fill={ink} stroke="white" strokeWidth="2.5" strokeLinejoin="round"/>
  </g>;
  const boundary = 510 - 210 * step(.05, .28) + 72 * step(.38, .62) - 72 * step(.76, .91);
  const term = step(.22, .5);
  const month = step(.3, .54);
  const handout = <g>
    <rect width={152} height={118} rx={7} fill="#f0f5fb"/>
    <text x={14} y={24} fontWeight={700}>离散时间信号</text>
    {line(14, 36, 84)}
    <path d="M14 80 Q30 39 45 80 T76 80 T107 80 T138 80" fill="none" stroke="#5b88de" strokeWidth={3} />
    <path d="M14 80H138" stroke={slate} />
  </g>;
  return <svg aria-hidden="true" viewBox="0 0 600 268" width="100%" style={{ display: "block" }} fill={ink} fontSize={14}>
    <rect width="600" height="268" fill={import.meta.env.TOUR_YEAR && scene === "year" ? "#dce7fa" : "#d9f0e9"}/>
    <circle cx={540} cy={34} r={154} fill="#ffffff46"/><circle cx={34} cy={250} r={120} fill="#ffffff4d"/>
    <rect x={64} y={39} width={472} height={208} rx={14} fill="#1a40541a"/>
    <rect x={64} y={30} width={472} height={208} rx={14} fill="white"/>
    {[0, 1, 2].map(i => <circle key={i} cx={86 + 12 * i} cy={48} r={3.5} fill={slate}/>)}
    {line(410, 45, 52)}{line(473, 45, 39, green)}
    <path d="M64 65H536" stroke="#e0e8ef"/>
    {import.meta.env.TOUR_SPLIT && scene === "split" && <>
      <g opacity={step(.15, .28)} transform={"translate(" + (boundary + 12) + " 76) scale(" + ((520 - boundary - 12) / 208) + " 1)"}>
        <text x={0} y={16} fontWeight={650}>文件管理</text>
        <g transform="translate(0 29) scale(1.36 1)">{handout}</g>
      </g>
      <rect x={82} y={80} width={boundary - 96} height={142} rx={8} fill={ink}/>
      <g transform={"translate(" + ((boundary + 68) / 2) + " 144)"}>
        <circle r={25} fill="#ffffff26"/><path d="M-6 -11L11 0L-6 11Z" fill="#fff"/>
      </g>
      {line(96, 200, boundary - 124, "#465f79")}{line(96, 200, (boundary - 124) * (.22 + .62 * t), "#79e5bc")}
      <g opacity={step(.08, .26)}>
        <rect x={boundary-3} width={6} y={68} height={166} rx={3} fill="#d0ece4"/>
        <rect x={boundary-3} width={6} y={130} height={38} rx={3} fill={green}/>
      </g>
      {cursor(boundary - 12 * (1 - step(.05, .28)), 48 + 105 * step(.05, .28))}
    </>}
    {import.meta.env.TOUR_TERM && scene === "term" && <>
      <text x={90} y={87} fontWeight={650}>本学期</text>
      {["数字信号处理", "计算机系统基础", "大学物理", "数据结构与算法"].map((name, i) =>
        <g key={name} opacity={i < 2 ? 1 : term} transform={"translate(" + (91 + i % 2 * 218) + " " + (i < 2 ? 100 : 145 + 9 * term) + ")"}>
          <rect width={4} height={29} rx={2} fill={["#cf9759", "#6492cf", "#43a18b", "#9276ce"][i]} />
          <text x={16} y={13} fontWeight={600}>{name}</text>{line(16, 22, 92)}
        </g>)}
      <g transform={"translate(0 " + 49 * term + ")"}>
        <path d="M90 156H235M365 156H510" stroke="currentColor" opacity={.2}/>
        <text x={300} y={161} textAnchor="middle" fill={green}>{term > .5 ? "收起其他学期" : "展开其他学期"}</text>
      </g>
      {cursor(178 + 142 * step(0, .22), 111 + 49 * step(0, .22) + 38 * step(.52, .78))}
    </>}
    {import.meta.env.TOUR_YEAR && scene === "year" && <>
      <rect x={82} width={436} y={79} height={103} rx={9} fill={ink}/>
      {[16, 8, 18, 29, 40, 67, 11, 4, 33, 42, 52, 60].map((v, i) => {
        const height = v * (.15 + .85 * step(i / 52, .29 + i / 52));
        return <rect key={i} x={104 + i * 34} y={166 - height} width={19} height={height} rx={3} fill={i === 5 ? "#ffce8a" : "#9bd6ed"}/>;
      })}
      <text x={90} y={214} fontWeight={650}>{month > .5 ? "6 月 · 19 次提交" : "全年 · 93 次提交"}</text>
      {line(248, 198, 232 - 108 * month, green)}{line(248, 212, 161 - 85 * month)}
      {cursor(438 - 155 * step(.04, .33), 169 - 36 * step(.04, .33))}
    </>}
    {import.meta.env.TOUR_AGENT && scene === "agent" && <>
      <g transform="translate(88 92)">{handout}</g>
      <path d="M264 66V237" stroke="#e0e8ef"/>
      <text x={288} y={94} fontWeight={700}>Agents</text>
      <g opacity={step(.18, .42)}>
        <rect x={320} y={110} width={190} height={32} rx={9} fill="#d8f4ea"/>
        <text x={334} y={131}>解释课件中的采样定理</text>
      </g>
      {[0, 1, 2].map(i => <g key={i}>{line(290, 162 + 16 * i, (207 - i * 31) * step(.42 + i * .12, .61 + i * .12))}</g>)}
      {cursor(172 + 217 * step(.03, .31), 136 + 31 * step(.27, .53))}
    </>}
  </svg>;
}

function Demo({ scene, still }: { scene: string; still: boolean }) {
  const [t, setTime] = useState(still ? 0.85 : 0);
  useEffect(() => {
    if (still) return;
    const start = performance.now();
    const timer = window.setInterval(() => setTime(((performance.now() - start) % duration) / duration), 1000 / 30);
    return () => window.clearInterval(timer);
  }, [still]);
  return <Illustration scene={scene} t={still ? 0.85 : t} />;
}

function TourMedia({ scene, recording }: { scene: string; recording?: string }) {
  const still = useMediaQuery("(prefers-reduced-motion: reduce)");
  const [failed, setFailed] = useState(false);
  const source = recording ? "/updates/tours/" + recording : undefined;
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!source) return;
    // The packaged WebView may not support range requests on local assets.
    const controller = new AbortController();
    let local: string | undefined;
    fetch(source, { signal: controller.signal }).then(response => {
      if (!response.ok) throw new Error("Missing tour recording");
      return response.blob();
    }).then(blob => {
      if (!controller.signal.aborted) {
        local = URL.createObjectURL(blob);
        setUrl(local);
      }
    }).catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => {
      controller.abort();
      if (local) URL.revokeObjectURL(local);
    };
  }, [source]);
  if (failed && scene === "today") return null;
  return <Box aria-hidden sx={{ aspectRatio: "16 / 9", borderRadius: 2, overflow: "hidden", display: "grid", placeItems: "center" }}>
    {source && !failed ? url && <video key={String(still)} muted playsInline disablePictureInPicture
      loop autoPlay={!still} src={url} onError={() => setFailed(true)}
      onLoadedMetadata={e => { if (still) e.currentTarget.currentTime = e.currentTarget.duration * 0.7; }}
      style={{ width: "100%", height: "100%", objectFit: "contain", pointerEvents: "none" }} />
      : <Demo scene={scene} still={still} />}
  </Box>;
}

export function ReleaseAnimation({ scene }: { scene: string }) {
  const recording = Object.prototype.hasOwnProperty.call(recordings, scene) ? recordings[scene] : undefined;
  if (!recording && !(import.meta.env.TOUR_TERM && scene === "term") &&
    !(import.meta.env.TOUR_AGENT && scene === "agent")) return null;
  return <TourMedia key={scene} scene={scene} recording={recording} />;
}
