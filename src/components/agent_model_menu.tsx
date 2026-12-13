import SearchRoundedIcon from "@mui/icons-material/SearchRounded";
import { Box, InputBase, ListItemText, ListSubheader, Popover, Typography } from "@mui/material";
import useAutocomplete from "@mui/material/useAutocomplete";

type ModelOption = { value: string; label: string; group?: { id: string; label: string } };

type ModelListProps = {
  options: ModelOption[];
  selected?: string | null;
  showModelId: boolean;
  onClose: () => void;
  onSelect: (model: string) => void;
};

export default function AgentModelMenu({ anchor, disableScrollLock, ...props }: ModelListProps & { anchor: HTMLElement; disableScrollLock?: boolean }) {
  return <Popover open anchorEl={anchor} onClose={props.onClose} disableScrollLock={disableScrollLock}
    anchorOrigin={{ vertical: "top", horizontal: "left" }} transformOrigin={{ vertical: "bottom", horizontal: "left" }}
    slotProps={{ paper: { role: "dialog", "aria-label": "选择模型", sx: {
      minWidth: 168, width: "max-content", maxWidth: "calc(100vw - 32px)", mb: 0.5, userSelect: "none",
    } } }}>
    <ModelList {...props} />
  </Popover>;
}

function ModelList({ options, selected, showModelId, onClose, onSelect }: ModelListProps) {
  const { getRootProps, getInputProps, getListboxProps, getOptionProps, groupedOptions } = useAutocomplete({
    open: true,
    options,
    groupBy: (option) => option.group?.id ?? "",
    getOptionLabel: (option) => option.label,
    getOptionKey: (option) => option.value,
    filterOptions: (models, { inputValue }) => {
      const query = inputValue.trim().toLowerCase();
      return models.filter(({ value, label, group }) => `${label} ${value} ${group?.label ?? ""}`.toLowerCase().includes(query));
    },
    onClose: (_, reason) => { if (reason === "escape") onClose(); },
    onChange: (_, option) => {
      if (!option) return;
      onSelect(option.value);
      onClose();
    },
  });
  const { ref, ...inputProps } = getInputProps();
  return <Box {...getRootProps()}>
    <InputBase fullWidth autoFocus inputRef={ref} inputProps={{ ...inputProps, "aria-label": "搜索模型" }}
      placeholder="搜索模型" startAdornment={<SearchRoundedIcon sx={{ fontSize: 16, color: "text.secondary" }} />}
      sx={{ gap: 0.75, px: 1.25, py: 0.25, borderBottom: 1, borderColor: "divider", fontSize: "0.8125rem",
        "& .MuiInputBase-input": { userSelect: "text" } }} />
    {groupedOptions.length ? <Box component="ul" {...getListboxProps()} aria-label="可用模型"
      sx={{ m: 0, px: 0, py: 0.5, maxHeight: "min(45dvh, 330px)", overflowY: "auto", listStyle: "none" }}>
      {groupedOptions.map(({ key, index, options: models }) => (
        <Box component="li" key={key} role="presentation">
          {models[0].group && <ListSubheader component="div" sx={{ px: 1.25, lineHeight: "26px" }}>{models[0].group.label}</ListSubheader>}
          <Box component="ul" role="presentation" sx={{ m: 0, p: 0, listStyle: "none" }}>
            {models.map((option, offset) => {
              const { key: optionKey, ...optionProps } = getOptionProps({ option, index: index + offset });
              return <Box component="li" {...optionProps} key={optionKey} title={option.value} aria-selected={option.value === selected}
                sx={{ px: 1.25, py: 0.5, minHeight: 28, display: "flex", alignItems: "center", cursor: "pointer",
                  "&[aria-selected='true']": { bgcolor: "action.selected" },
                  "&.Mui-focused": { bgcolor: "action.hover" },
                  "&.Mui-focusVisible": { bgcolor: "action.focus" } }}>
                <ListItemText primary={option.label} secondary={showModelId && option.value !== option.label ? option.value : undefined}
                  sx={{ m: 0, overflowWrap: "anywhere" }}
                  slotProps={{ primary: { variant: "body2" }, secondary: { variant: "caption", component: "div" } }} />
              </Box>;
            })}
          </Box>
        </Box>
      ))}
    </Box> : <Typography variant="body2" color="text.secondary" sx={{ px: 1.25, py: 0.75 }}>没有匹配的模型</Typography>}
  </Box>;
}
