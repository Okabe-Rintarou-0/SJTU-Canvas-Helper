import { SaveToCloudIcon } from "../lib/action_icons";
import FolderOpenRoundedIcon from "@mui/icons-material/FolderOpenRounded";
import {
  Box,
  Button,
  Checkbox,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  FormControlLabel,
  MenuItem,
  Stack,
  TextField,
  Typography,
} from "@mui/material";
import { useState } from "react";
import { canConvertFileToPdf, type FileOutputFormat } from "../lib/file_conversion";
import type { CloudConflictStrategy } from "../lib/file_sync";
import type { File } from "../lib/model";
import JBoxDirPickerDialog from "./jbox_dir_picker_dialog";

export interface JBoxUploadConfirmation {
  targetDir: string;
  customDir: boolean;
  strategy: "overwrite" | "rename";
  outputFormat: FileOutputFormat;
}

export default function JBoxUploadDialog({
  files,
  batch,
  defaultDir,
  defaultStrategy,
  close,
  confirm,
}: {
  files: File[];
  batch: boolean;
  defaultDir: string;
  defaultStrategy: CloudConflictStrategy;
  close: () => void;
  confirm: (result: JBoxUploadConfirmation) => void;
}) {
  const [targetDir, setTargetDir] = useState(defaultDir);
  const [strategy, setStrategy] = useState<"overwrite" | "rename">(
    defaultStrategy === "overwrite" ? "overwrite" : "rename",
  );
  const [convertPdf, setConvertPdf] = useState(false);
  const [pickingDir, setPickingDir] = useState(false);

  const convertibleCount = files.filter(canConvertFileToPdf).length;
  const customDir = targetDir !== defaultDir;

  return (
    <>
      <Dialog open onClose={close} fullWidth maxWidth="sm" aria-labelledby="jbox-upload-title">
        <DialogTitle id="jbox-upload-title">
          {batch ? `将 ${files.length} 个文件存到交大云盘` : "存到交大云盘"}
        </DialogTitle>
        <DialogContent dividers>
          <Stack spacing={2}>
            <Box>
              <Typography variant="caption" color="text.secondary">
                {batch ? "所选文件" : "文件名"}
              </Typography>
              {batch ? (
                <Typography variant="body2" sx={{ overflowWrap: "anywhere" }}>
                  {files.slice(0, 3).map((file) => file.display_name).join("、")}
                  {files.length > 3 ? ` 等 ${files.length} 个文件` : ""}
                </Typography>
              ) : (
                <Typography variant="body2" fontWeight={600} sx={{ overflowWrap: "anywhere" }}>
                  {files[0]?.display_name}
                </Typography>
              )}
            </Box>

            <Box sx={{ p: 1.5, border: 1, borderColor: "divider", borderRadius: 1.5 }}>
              <Typography variant="caption" color="text.secondary">
                云盘保存目录{batch ? "（保留课程子目录结构）" : ""}
              </Typography>
              <Typography variant="body2" fontWeight={500} sx={{ mt: 0.25, overflowWrap: "anywhere" }}>
                交大云盘 / {targetDir || "根目录"}
              </Typography>
              <Stack direction="row" spacing={1} sx={{ mt: 1 }}>
                <Button
                  size="small"
                  variant="outlined"
                  startIcon={<FolderOpenRoundedIcon />}
                  onClick={() => setPickingDir(true)}
                >
                  更改目录…
                </Button>
                {customDir && (
                  <Button size="small" onClick={() => setTargetDir(defaultDir)}>
                    恢复默认
                  </Button>
                )}
              </Stack>
            </Box>

            <TextField
              select
              fullWidth
              size="small"
              label="同名文件处理方式"
              value={strategy}
              onChange={(event) =>
                setStrategy(event.target.value === "rename" ? "rename" : "overwrite")
              }
            >
              <MenuItem value="overwrite">覆盖更新（保留云盘历史版本）</MenuItem>
              <MenuItem value="rename">重命名保留副本</MenuItem>
            </TextField>

            {convertibleCount > 0 && (
              <FormControlLabel
                sx={{ m: 0 }}
                label={
                  batch
                    ? `将 ${convertibleCount} 个 Office 文档转换为 PDF 后保存`
                    : "转换为 PDF 后保存"
                }
                control={
                  <Checkbox
                    size="small"
                    checked={convertPdf}
                    onChange={(_, checked) => setConvertPdf(checked)}
                  />
                }
              />
            )}
          </Stack>
        </DialogContent>
        <DialogActions>
          <Button onClick={close}>取消</Button>
          <Button startIcon={<SaveToCloudIcon size={16} />}
            variant="contained"
            autoFocus
            onClick={() =>
              confirm({
                targetDir,
                customDir,
                strategy,
                outputFormat: convertPdf ? "pdf" : "original",
              })
            }
          >
            存到云盘
          </Button>
        </DialogActions>
      </Dialog>

      {pickingDir && (
        <JBoxDirPickerDialog
          initialPath={targetDir}
          close={() => setPickingDir(false)}
          select={(path) => setTargetDir(path)}
        />
      )}
    </>
  );
}
