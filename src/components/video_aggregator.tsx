import { useEffect, useState } from "react";
import { Channel, invoke } from "@tauri-apps/api/core";
import { open } from "@tauri-apps/plugin-shell";
import { Alert, Box, Button, ButtonBase, DialogActions, DialogContent, InputAdornment, Stack, TextField, Typography } from "@mui/material";
import { FileVideo, FolderOpen, ChevronRight, Film, Monitor, Presentation } from "lucide-react";
import { enqueueTask } from "../lib/task_runtime";
import { useVideoFfmpeg } from "../lib/use_video_ffmpeg";
import { useAppMessage } from "../lib/message";
import { defaultComposition, type VideoComposition, type VideoAggregateParams } from "../lib/model";
import { open as choose } from "@tauri-apps/plugin-dialog";
import { downloadDirectory, type DownloadCourse } from "../lib/downloads";
import { CompositionEditor } from "./video_composition";

export default function VideoAggregator({ course, defaults = defaultComposition, close }: {
  course?: DownloadCourse; defaults?: VideoComposition; close: () => void;
}) {
  const [message] = useAppMessage();
  const ffmpeg = useVideoFfmpeg(true);
  const [teacher, setTeacher] = useState("");
  const [screen, setScreen] = useState("");
  const [directory, setDirectory] = useState("");
  const [name, setName] = useState("");
  const [composition, setComposition] = useState(defaults);
  useEffect(() => {
    let current = true;
    void downloadDirectory("video", course).then(path => {
      if (current) setDirectory(previous => previous || path);
    }).catch(() => { /* Manual directory selection remains available. */ });
    return () => { current = false; };
  }, [course]);
  const stem = name.trim().replace(/\.mp4$/i, "") || (teacher && teacher.split(/[\\/]/).pop()?.replace(/(?:\s*机位\s*[12])?\.mp4$/i, "") + " · 画中画");
  const invalid = /[<>:"/\\|?*]/.test(stem);
  const duplicate = !!teacher && teacher === screen;
  const pick = async (target: "teacher" | "screen" | "folder") => {
    try {
      const path = await choose(target === "folder"
        ? { directory: true, defaultPath: directory || undefined, title: "选择保存位置" }
        : { defaultPath: await downloadDirectory("video", course).catch(() => directory || undefined),
            title: target === "teacher" ? "选择教师录像" : "选择屏幕录像", filters: [{ name: "MP4 视频", extensions: ["mp4"] }] });
      if (typeof path !== "string") return;
      if (target === "teacher") setTeacher(path);
      else if (target === "screen") setScreen(path);
      else setDirectory(path);
    } catch (error) { message.error(String(error)); }
  };
  const fileRow = (target: "teacher" | "screen" | "folder", label: string, path: string) => {
    const Icon = target === "folder" ? FolderOpen : target === "teacher" ? Presentation : Monitor;
    const display = target === "folder" ? path : path.split(/[\\/]/).pop();
    return <ButtonBase onClick={() => void pick(target)} title={path} aria-label={"选择" + label}
      sx={{ display: "flex", gap: 1.25, justifyContent: "flex-start", textAlign: "left", px: 1, py: 1.25,
        borderRadius: 1, "&:hover, &:focus-visible": { bgcolor: "action.hover" } }}>
      <Box sx={{ lineHeight: 0, color: "text.secondary" }}><Icon size={18}/></Box>
      <Typography variant="body2" fontWeight={600}>{label}</Typography>
      <Typography variant="body2" noWrap color={path ? "text.secondary" : "primary.main"} sx={{ flex: 1, textAlign: "right",
        direction: target === "folder" ? "rtl" : "ltr" }}><bdi>{display || "选择文件"}</bdi></Typography>
      <ChevronRight size={14}/>
    </ButtonBase>;
  };
  const submit = () => {
    const params: VideoAggregateParams = {
      mainVideoPath: teacher, subVideoPath: screen, outputDir: directory,
      outputName: stem + ".mp4", composition,
    };
    const outputPath = directory.replace(/[\\/]$/, "") + "/" + params.outputName;
    enqueueTask({
      id: "video-merge:" + outputPath, name: params.outputName,
      source: "video", kind: "video-merge", outputPath,
      locks: ["ffmpeg", "path:" + outputPath.toLowerCase()], stage: "正在合成视频",
      run: async ({ update }) => {
        const onProgress = new Channel<[number, number]>();
        let progress = 0;
        onProgress.onmessage = ([us, duration]) => {
          if (duration > 0) {
            progress = Math.max(progress, Math.min(99, Math.floor(100 * us / duration)));
            update({ progress });
          } else {
            update({ stage: "正在合成视频 · 已处理 " + Math.floor(us / 1e6) + " 秒" });
          }
        };
        const code = await invoke<number>("run_video_aggregate", { params, onProgress });
        if (code !== 0) throw new Error("视频合成失败，请查看任务日志");
      },
      open: () => open(outputPath),
    });
    message.success("已加入任务中心，可在那里查看进度和日志");
    close();
  };
  return <>
    <DialogContent dividers>
      <Box sx={{ display: "grid", gridTemplateColumns: { xs: "minmax(0,1fr)", sm: "minmax(0,1fr) minmax(0,1fr)" }, gap: 4 }}>
        <Stack gap={1.25}>
          <Typography variant="subtitle2">布局预览</Typography>
          <CompositionEditor value={composition} onChange={setComposition} reset={defaults} />
        </Stack>
        <Stack gap={.5} sx={{ minWidth: 0 }}>
          <Typography variant="subtitle2" mb={.75}>源文件</Typography>
          {fileRow("teacher", "教师录像", teacher)}
          {fileRow("screen", "屏幕录像", screen)}
          {duplicate && <Typography variant="caption" color="error">请选择两份不同的录像</Typography>}
          <Typography variant="caption" color="text.secondary" mb={1}>使用教师录像的声音，互换画面不影响音轨。</Typography>
          <Typography variant="subtitle2" sx={{ borderTop: 1, borderColor: "divider", pt: 2 }}>输出</Typography>
          {fileRow("folder", "保存到", directory)}
          <TextField aria-label="文件名" size="small" sx={{ mx: 1, "& .MuiInputBase-root": { fontSize: 14 }, "& .MuiInputBase-input": { py: .875 } }} value={name} placeholder={stem || "默认跟随教师录像命名"}
            error={invalid} onChange={e => setName(e.target.value.replace(/\.mp4$/i, ""))} helperText={invalid ? "文件名含有不支持的字符" : undefined}
            slotProps={{ htmlInput: { "aria-label": "输出文件名" }, input: { startAdornment: <InputAdornment position="start"><FileVideo size={16}/></InputAdornment>, endAdornment: <InputAdornment position="end">.mp4</InputAdornment> } }} />
        </Stack>
      </Box>
      {ffmpeg.available === false && <Alert sx={{ mt: 2 }} severity="warning" action={<Button onClick={ffmpeg.recheck}>重新检测</Button>}>合成需要 ffmpeg，请安装后重试。</Alert>}
    </DialogContent>
    <DialogActions sx={{ px: 3, py: 1.5 }}>
      <Button onClick={close}>取消</Button>
      <Button variant="contained" startIcon={<Film size={16}/>} disabled={!teacher || !screen || duplicate || !directory || !stem || invalid || !ffmpeg.available}
        onClick={submit}>开始合成</Button>
    </DialogActions>
  </>;
}
