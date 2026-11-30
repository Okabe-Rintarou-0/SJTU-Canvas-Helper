import { Channel, invoke } from "@tauri-apps/api/core";
import { hasVideoMaterial, recordingKey, type VideoMaterial, type VideoSession } from "./video_library";
import { recordingRequest } from "./video_library_tasks";
import { PPT_CLEANUP_POLICY, summaryCacheKey, type VideoSummaryCache } from "./video_summary_cache";
import { videoSummaryOptions, type VideoSummaryOptions } from "./video_summary_config";
import { summaryTopics, videoTopicIndex } from "./video_topics";
import { sourceCoverage, summarySource } from "./video_summary_sources";
import { summaryOrganizationInstruction, summaryScopeInstructions } from "./video_summary_prompt";
import type { ExternalAgentProvider } from "./external_agents";

export type VideoSummaryContext = Omit<VideoSummaryCache, "messages" | "savedAt"> & {
  saved?: boolean;
  cacheNotice?: string;
};

export interface VideoSummaryRequest {
  scopes: VideoSession[];
  organization: string;
  namespace: string;
  title: string;
  userPrompt?: string;
  sessionKey?: string;
  provider?: ExternalAgentProvider;
  canvasModelProfile?: string | null;
  cleanUpPpt: boolean;
  force?: boolean;
  summaryOptions?: VideoSummaryOptions;
  transcribeMissing?: boolean;
  generateTopics?: boolean;
}

export function videoSummaryContext(request: VideoSummaryRequest): VideoSummaryContext {
  const namespace = request.namespace.replace(/:ppt-(?:animation|cleanup)(?:-v\d+)?=[01]$/, `:${PPT_CLEANUP_POLICY}=${Number(request.cleanUpPpt)}`);
  const defaults = videoSummaryOptions();
  const options = request.summaryOptions ?? defaults;
  const summaryOptions = { ...options, prompt: options.prompt.trim() || defaults.prompt };
  const { scopes, organization, title, transcribeMissing = true, generateTopics = false } = request;
  const { provider } = request;
  const selectionKey = summaryCacheKey(namespace, scopes, organization, summaryOptions, transcribeMissing, provider);
  const key = request.sessionKey ?? (provider && request.force ? JSON.stringify([selectionKey, crypto.randomUUID()]) : selectionKey);
  return { key, namespace, title, scopes, organization, summaryOptions, transcribeMissing, generateTopics, text: "", coverage: "",
    ...(provider && { provider, selectionKey }) };
}

export function restoreVideoSummaryContext({ messages: _messages, savedAt, ...context }: VideoSummaryCache): VideoSummaryContext {
  return { ...context, saved: true, cacheNotice: `已读取本地历史 · ${new Date(savedAt).toLocaleString("zh-CN")}` };
}

const videoSummaryMaterials = new Map<string, VideoMaterial>();
export function clearVideoSummaryMaterials() { videoSummaryMaterials.clear(); }

function withTimeout<T>(promise: Promise<T>, milliseconds = 45_000): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = window.setTimeout(() => reject(new Error("请求超时，请刷新重试")), milliseconds);
    promise.then((value) => { clearTimeout(timer); resolve(value); }, (error) => { clearTimeout(timer); reject(error); });
  });
}

export async function prepareVideoSummary(context: VideoSummaryContext, cleanUpPpt: boolean, alive: () => boolean, report: (step: string) => void) {
  const { scopes, namespace, transcribeMissing, generateTopics } = context;
  const entries = scopes.flatMap((session) => session.videos.map((video, i) => ({ video, title: `${session.title} · ${video.courseBeginTime || `小节 ${i + 1}`}` })));
  const materials: VideoMaterial[] = [];
  for (const [index, entry] of entries.entries()) {
    if (!alive()) return;
    report(`正在读取字幕与 PPT OCR ${index + 1}/${entries.length}`);
    const materialKey = `${namespace}:${recordingKey(entry.video)}:${PPT_CLEANUP_POLICY}=${cleanUpPpt}:transcribe=${transcribeMissing}`;
    let material = videoSummaryMaterials.get(materialKey);
    if (!material) {
      const request = recordingRequest(entry.video, entry.title);
      try { material = await withTimeout(invoke<VideoMaterial>("prepare_video_material", { request, cleanUpPpt })); }
      catch (error) { material = { key: recordingKey(entry.video), title: entry.title, text: "", srt: "", subtitleAvailable: false, warnings: [`${entry.title}：${error}`] }; }
      if (!alive()) return;
      if (transcribeMissing && !material.subtitleAvailable && !material.transcriptAvailable
        && [entry.video, ...(entry.video.alternatives ?? [])].some((video) => video.playable)) {
        const onStatus = new Channel<string>();
        onStatus.onmessage = (status) => { if (alive()) report(`${status} ${index + 1}/${entries.length}`); };
        try {
          const transcript = await withTimeout(invoke<VideoMaterial>("transcribe_video_material", { request, onStatus }), 35 * 60_000);
          if (!alive()) return;
          if (transcript.transcriptAvailable) material = { ...material, text: `${material.text}\n${transcript.text}`, transcriptAvailable: true, warnings: [...material.warnings, ...(transcript.warnings ?? [])] };
        } catch (error) {
          if (!alive()) return;
          material.warnings.push(`${entry.title}：音频转录失败：${error}`);
        } finally { onStatus.onmessage = () => {}; }
      }
      // Recheck OCR-only recordings on later summaries in case a transcript has since been saved.
      if (hasVideoMaterial(material) && !material.warnings.length && (material.subtitleAvailable || material.transcriptAvailable)) {
        videoSummaryMaterials.set(materialKey, material);
      }
    }
    materials.push({ ...material, key: recordingKey(entry.video), title: entry.title });
  }
  const sources = materials.map(summarySource);
  const coverage = sourceCoverage(sources);
  const sections = entries.map(({ video }, index) => ({ key: recordingKey(video), time: video.courseBeginTime, included: hasVideoMaterial(materials[index]) }));
  const topicKeys = new Set(generateTopics ? sections.filter(({ included }) => included).map(({ key }) => key) : []);
  const text = sections.some(({ included }) => included) ? `${coverage}\n\n${materials.map((item, index) => `## 小节 ${index + 1} · ${sections[index].time} · 标识 ${item.key}\n${sections[index].included ? item.text : "未获取到授课资料，未纳入本次总结；不得推测其内容或主题。"}`).join("\n\n")}` : "";
  const instructions = `${summaryOrganizationInstruction(context.organization)}\n课堂总结要求：\n${context.summaryOptions?.prompt ?? videoSummaryOptions().prompt}\n${summaryScopeInstructions(sections, topicKeys.size > 0)}`;
  return { text, coverage, sources, instructions, topicKeys };
}

export async function saveSummaryTopics(content: string, keys: Set<string>, context: VideoSummaryContext, account: string, alive: () => boolean) {
  const topics = summaryTopics(content, keys);
  const collection = videoTopicIndex.forAccount(account);
  try {
    for (const [key, topic] of Object.entries(topics)) {
      if (!alive()) return;
      await collection.set(key, { topic, sourceHash: context.preparedContext?.sourceHash ?? "summary", policy: "summary-topics-v1" });
    }
  } catch { return "课堂主题保存失败"; }
  const missing = keys.size - Object.keys(topics).length;
  if (missing) return `${missing} 小节未生成课堂主题`;
}
