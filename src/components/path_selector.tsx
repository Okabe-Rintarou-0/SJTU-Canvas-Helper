import FolderOpenRoundedIcon from "@mui/icons-material/FolderOpenRounded";
import {
  IconButton,
  InputAdornment,
  Stack,
  TextField,
  TextFieldProps,
} from "@mui/material";
import { open } from "@tauri-apps/plugin-dialog";
import React, { useEffect, useState } from "react";

import { currentAccountSession } from "../lib/account_transition";
import { getConfig } from "../lib/config";
import { appMessage } from "../lib/message";

interface PathSelectorProps {
  value?: string;
  onChange?: (value: string) => void;
  directory?: boolean;
  extensions?: string[];
  placeholder?: string;
}

const DEFAULT_PLACE_HOLDER = "请输入文件下载保存目录";

export const PathSelector = React.forwardRef<HTMLInputElement, PathSelectorProps>(
  (
    {
      value,
      onChange,
      extensions,
      directory = true,
      placeholder = DEFAULT_PLACE_HOLDER,
    },
    ref
  ) => {
    const [saveDir, setSaveDir] = useState<string>("");

    useEffect(() => {
      setSaveDir(value ?? "");
    }, [value]);

    const handleSelectDirectory = async () => {
      const session = currentAccountSession();
      if (session === null) return;
      try {
        const config = await getConfig(true);
        if (session !== currentAccountSession()) return;
        const selected = await open({
          directory,
          defaultPath: config.save_path || undefined,
          filters: extensions ? [{ name: "", extensions }] : undefined,
        });
        const nextValue = Array.isArray(selected) ? selected[0] : selected;
        if (nextValue && session === currentAccountSession()) {
          setSaveDir(nextValue);
          onChange?.(nextValue);
        }
      } catch {
        if (session === currentAccountSession()) appMessage().error("无法选择目录，请重试。");
      }
    };

    const inputProps: TextFieldProps["InputProps"] = {
      endAdornment: (
        <InputAdornment position="end">
          <IconButton edge="end" onClick={handleSelectDirectory}>
            <FolderOpenRoundedIcon />
          </IconButton>
        </InputAdornment>
      ),
    };

    return (
      <Stack sx={{ width: "100%" }}>
        <TextField
          inputRef={ref}
          fullWidth
          value={saveDir}
          placeholder={placeholder}
          onChange={(event) => {
            const nextValue = event.target.value;
            setSaveDir(nextValue);
            onChange?.(nextValue);
          }}
          InputProps={inputProps}
        />
      </Stack>
    );
  }
);

PathSelector.displayName = "PathSelector";
