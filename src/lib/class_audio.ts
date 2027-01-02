import { useEffect, useRef, type RefObject } from "react";
import processor from "./audio_buffer.worklet.js?raw";

type Source = HTMLMediaElement & { captureStream?(): MediaStream };
export type AudioRoute = { kind: "native" | "school" } | { kind: "astra"; profile: string; endpoint: string };
export type ClassClip = {
  snapshot?: { context: { title: string; capturedAt: string; camera: string; [key: string]: unknown }; frame?: string };
  includeFrame?: boolean;
  declineAudio?: boolean;
  samples: Int16Array; live: boolean; seconds: number; route?: AudioRoute; referenceId?: string;
};

// No persistence. Freeze the preceding playback when the question is opened.
export function useClassAudio(ref: RefObject<HTMLMediaElement>, source: string | undefined, live: boolean) {
  const blocks = useRef<Int16Array[]>([]);
  useEffect(() => {
    const element: Source | null = ref.current;
    if (!element?.captureStream || !source || !window.AudioContext) return;
    let context: AudioContext | undefined;
    let stream: MediaStream | undefined;
    let node: AudioWorkletNode | undefined;
    let epoch = 0;
    const clear = () => {
      epoch++;
      if (node) { node.port.close(); node.disconnect(); }
      stream?.getTracks().forEach(track => track.stop());
      if (context) void context.close().catch(() => {});
      blocks.current = [];
      context = undefined; stream = undefined; node = undefined;
    };
    const start = async () => {
      if (element.paused || element.seeking || context || element.readyState < 2) return;
      const current = ++epoch;
      try {
        const capture = stream = element.captureStream!();
        capture.getVideoTracks().forEach(track => track.stop());
        const track = capture.getAudioTracks()[0];
        if (!track) { clear(); return; }
        const ctx = context = new AudioContext({ sampleRate: 16000 });
        const moduleUrl = URL.createObjectURL(new Blob([processor], { type: "text/javascript" }));
        try { await ctx.audioWorklet.addModule(moduleUrl); }
        finally { URL.revokeObjectURL(moduleUrl); }
        if (current !== epoch) return;
        const tap = node = new AudioWorkletNode(ctx, "class-clip");
        tap.port.onmessage = ({ data }: MessageEvent<Int16Array>) => {
          if (epoch !== current || element.paused || element.readyState < 2 || element.seeking) return;
          blocks.current.push(data);
          if (blocks.current.length > 240) blocks.current.shift();
        };
        ctx.createMediaStreamSource(new MediaStream([track])).connect(tap);
        tap.connect(ctx.destination); // The worklet leaves the output silent.
        if (ctx.state === "suspended") await ctx.resume();
      } catch { if (current === epoch) clear(); }
    };
    element.addEventListener("playing", start);
    element.addEventListener("seeking", clear);
    element.addEventListener("emptied", clear);
    void start();
    return () => {
      element.removeEventListener("playing", start);
      element.removeEventListener("seeking", clear);
      element.removeEventListener("emptied", clear);
      clear();
    };
  }, [ref, source]);
  return (): ClassClip | undefined => {
    const data = blocks.current;
    const duration = Math.floor(data.length / 4);
    if (!duration) return;
    const samples = new Int16Array(duration * 16000);
    data.slice(-duration * 4).forEach((packet, i) => samples.set(packet, i * 4000));
    if (!samples.some(value => Math.abs(value) > 10)) return;
    return { samples, live, seconds: Math.min(duration, 30) };
  };
}

export function encodeClip(clip: ClassClip) {
  const pcm = clip.samples.slice(-clip.seconds * 16000);
  const bytes = new Uint8Array(44 + pcm.byteLength);
  const view = new DataView(bytes.buffer);
  bytes.set(new TextEncoder().encode("RIFF....WAVEfmt "));
  view.setUint32(4, bytes.length - 8, true);
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 16000, true);
  view.setUint32(28, 32000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  bytes.set(new TextEncoder().encode("data"), 36);
  view.setUint32(40, pcm.byteLength, true);
  bytes.set(new Uint8Array(pcm.buffer), 44);
  let binary = "";
  for (let i = 0; i < bytes.length; i += 16384) binary += String.fromCharCode(...bytes.subarray(i, i + 16384));
  return btoa(binary);
}
