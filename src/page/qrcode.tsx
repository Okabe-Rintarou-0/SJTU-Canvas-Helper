import { RefreshIcon } from "../lib/action_icons";
import CourseDirectory from "../components/course_directory";
import ContentCopyRoundedIcon from "@mui/icons-material/ContentCopyRounded";
import QrCode2RoundedIcon from "@mui/icons-material/QrCode2Rounded";
import SearchRoundedIcon from "@mui/icons-material/SearchRounded";
import { Alert, Box, Button, CardActionArea, CircularProgress, Dialog, DialogActions, DialogContent, DialogTitle, InputAdornment, Stack, TextField, Typography } from "@mui/material";
import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

import CourseSelect from "../components/course_select";
import BasicLayout from "../components/layout";
import { WorkspaceHero } from "../components/workspace_hero";
import { useCourses, useSelectedCourse } from "../lib/hooks";
import { QRCodeScanReport, QRCodeScanResult } from "../lib/model";


export default function QRCodePage() {
  const { selectedCourseId, setSelectedCourseId } = useSelectedCourse();
  const courses = useCourses();
  const selectedCourse = courses.data.find((course) => course.id === selectedCourseId);
  const [operating, setOperating] = useState(false);
  const [report, setReport] = useState<QRCodeScanReport | null>(null);
  const [error, setError] = useState("");
  const [keyword, setKeyword] = useState("");
  const [previewImage, setPreviewImage] = useState<QRCodeScanResult | null>(null);
  const [notice, setNotice] = useState<{ severity: "success" | "error"; text: string } | null>(null);
  const requestId = useRef(0);

  const scanCourse = useCallback(async (courseId?: number) => {
    const currentRequest = ++requestId.current;
    setReport(null);
    setError("");
    setNotice(null);
    setPreviewImage(null);
    setOperating(Boolean(courseId && courseId > 0));
    if (!courseId || courseId <= 0) return;
    try {
      const next = await invoke<QRCodeScanReport>("scan_course_qrcodes", { courseId });
      if (requestId.current === currentRequest) setReport(next);
    } catch {
      if (requestId.current === currentRequest) setError("无法扫描该课程的图片，请检查网络和 Canvas 登录状态后重试。");
    } finally {
      if (requestId.current === currentRequest) setOperating(false);
    }
  }, []);

  useEffect(() => {
    setKeyword("");
    void scanCourse(selectedCourse?.id);
    return () => { requestId.current += 1; };
  }, [selectedCourse?.id, scanCourse]);

  const filteredResults = useMemo(() => {
    const query = keyword.trim().toLowerCase();
    return (report?.results ?? []).filter((item) => !query ||
      item.file.display_name.toLowerCase().includes(query) || item.contents.some((content) => content.toLowerCase().includes(query)));
  }, [keyword, report]);

  const copyContent = async (content: string) => {
    try {
      await navigator.clipboard.writeText(content);
      setNotice({ severity: "success", text: "二维码内容已复制。" });
    } catch {
      setNotice({ severity: "error", text: "复制失败，请手动选择下方内容复制。" });
    }
  };

  const renderContents = (contents: string[]) => (
    <Stack spacing={1}>
      {contents.map((content, index) => (
        <Stack key={content} direction="row" spacing={1} alignItems="flex-start">
          <Typography component="code" variant="body2" sx={{ flex: 1, minWidth: 0, overflowWrap: "anywhere", userSelect: "text" }}>{content}</Typography>
          <Button size="small" startIcon={<ContentCopyRoundedIcon />} sx={{ flexShrink: 0 }}
            aria-label={`复制第 ${index + 1} 个二维码内容`} onClick={() => void copyContent(content)}>复制</Button>
        </Stack>
      ))}
    </Stack>
  );

  return (
    <BasicLayout>
      <Stack spacing={2.5}>
        <WorkspaceHero
          onBackToCourses={selectedCourse ? () => setSelectedCourseId(-1) : undefined}
          chipLabel="二维码管理" chipIcon={<QrCode2RoundedIcon />} title="二维码识别"
          aside={selectedCourse && <Box sx={{ width: "min(100%, 340px)", minWidth: 0 }}>
            <CourseSelect courses={courses.data} onChange={setSelectedCourseId} value={selectedCourseId} />
          </Box>}
        />

        {!selectedCourse ? courses.data.length
          ? <CourseDirectory courses={courses.data} onSelect={setSelectedCourseId} />
          : courses.error ? <Alert severity="error" action={<Button onClick={() => void courses.mutate()}>重试</Button>}>未能读取课程</Alert>
          : <Typography variant="body2" color="text.secondary">{courses.isLoading ? "正在读取课程…" : "暂无课程"}</Typography>
          : <Stack spacing={1.5}>
              {report && <Stack direction="row" gap={1} alignItems="center" flexWrap="wrap">
                <Typography variant="body2" color="text.secondary" role="status" sx={{ flex: "1 1 auto" }}>
                  已扫描 {report.scanned_images} / {report.image_files} 张图片，{report.results.length} 张包含二维码
                </Typography>
                {!!report.results.length && <TextField size="small" sx={{ width: "min(100%, 250px)" }} value={keyword}
                  onChange={event => setKeyword(event.target.value)} placeholder="搜索文件名或二维码内容"
                  inputProps={{ "aria-label": "搜索识别结果" }}
                  InputProps={{ startAdornment: <InputAdornment position="start"><SearchRoundedIcon fontSize="small" /></InputAdornment> }} />}
                <Button size="small" onClick={() => void scanCourse(selectedCourse.id)}
                  startIcon={<RefreshIcon size={16} />}>重新扫描</Button>
              </Stack>}
              {notice && <Alert severity={notice.severity} onClose={() => setNotice(null)}>{notice.text}</Alert>}
              {report && report.failed_images > 0 && <Alert severity="warning">
                有 {report.failed_images} 张图片未能下载或解码，结果可能不完整。请检查图片格式和大小，单张上限为 32 MiB。
              </Alert>}
              {error ? <Alert severity="error" action={<Button color="inherit" size="small" onClick={() => void scanCourse(selectedCourse?.id)}>重试</Button>}>{error}</Alert>
                : operating || !report ? (
                  <Stack spacing={1.5} alignItems="center" sx={{ py: 6 }}>
                    <CircularProgress size={22} /><Typography variant="body2" color="text.secondary">正在识别课程图片…</Typography>
                  </Stack>
                ) : filteredResults.length ? (
                  <Stack spacing={2}>
                    {filteredResults.map(result => (
                      <Box key={result.file.id} sx={{ display: "grid", alignItems: "start", pt: 2, borderTop: 1, borderColor: "divider",
                        gridTemplateColumns: "minmax(72px, 16%) minmax(0, 1fr)", gap: 2 }}>
                        <CardActionArea onClick={() => setPreviewImage(result)} aria-label={"查看原图：" + result.file.display_name}>
                          <Box component="img" src={result.file.url} alt={result.file.display_name}
                            sx={{ width: "100%", maxHeight: 144, objectFit: "contain", display: "block" }} />
                        </CardActionArea>
                        <Stack gap={1.25}>
                          <Typography variant="subtitle1" fontWeight={700} sx={{ overflowWrap: "anywhere" }}>{result.file.display_name}</Typography>
                          {renderContents(result.contents)}
                        </Stack>
                      </Box>
                    ))}
                  </Stack>
                ) : <Typography color="text.secondary" variant="body2" sx={{ py: 3 }}>
                  {keyword.trim() ? "没有匹配的识别结果，请调整搜索条件。"
                    : report?.image_files === 0 ? "没有可扫描的独立图片。暂不扫描 PDF 或 PPT 内嵌图片。"
                    : report?.failed_images === report?.image_files && report?.failed_images ? "本次图片均扫描失败，请重试。"
                    : "在课程图片中未识别到二维码。"}
                </Typography>}
            </Stack>}
      </Stack>
      <Dialog open={Boolean(previewImage)} onClose={() => setPreviewImage(null)} fullWidth maxWidth="md" aria-labelledby="qrcode-preview-title">
        <DialogTitle id="qrcode-preview-title">{previewImage?.file.display_name}</DialogTitle>
        <DialogContent dividers>
          {previewImage && <Stack spacing={2}>
            <Box component="img" src={previewImage.file.url} alt={previewImage.file.display_name}
              sx={{ width: "100%", maxHeight: "60vh", objectFit: "contain", display: "block" }} />
            {renderContents(previewImage.contents)}
            {notice && <Alert severity={notice.severity}>{notice.text}</Alert>}
          </Stack>}
        </DialogContent>
        <DialogActions sx={{ px: 3, py: 2 }}><Button onClick={() => setPreviewImage(null)}>关闭</Button></DialogActions>
      </Dialog>
    </BasicLayout>
  );
}
