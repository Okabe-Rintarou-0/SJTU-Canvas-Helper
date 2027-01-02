import { useImperativeHandle, useState, type MutableRefObject } from "react";
import { Box, IconButton, MenuItem, Popover, Stack, TextField, Tooltip, Typography } from "@mui/material";
import { SlidersHorizontal, X } from "lucide-react";
import { canvasAgentSession as session, type AgentDetails, type NativeImage } from "../lib/canvas_agent_session";

export function NativeControls({ details, disabled }: { details: AgentDetails; disabled: boolean }) {
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null);
  const options = details.configOptions ?? [];
  if (!options.length) return null;
  return <>
    <Tooltip disableInteractive title={anchor ? "" : "运行选项"}><IconButton size="small" aria-label="运行选项"
      aria-expanded={!!anchor} onClick={e => setAnchor(e.currentTarget)}>
      <SlidersHorizontal size={16} />
    </IconButton></Tooltip>
    <Popover anchorEl={anchor} open={!!anchor} disableScrollLock onClose={() => setAnchor(null)}
      anchorOrigin={{ vertical: "top", horizontal: "left" }} transformOrigin={{ vertical: "bottom", horizontal: "left" }}>
      <Stack spacing={1.5} sx={{ width: 284, maxWidth: "calc(100vw - 40px)", p: 1.75 }}>
        {options.map(option => <TextField select size="small" key={option.id} label={option.label} value={option.value}
          disabled={disabled} onChange={e => void session.nativeAction(option.id, e.target.value)}>
          {option.choices.map(choice => <MenuItem key={choice.value} dense value={choice.value}>{choice.label}</MenuItem>)}
        </TextField>)}
      </Stack>
    </Popover>
  </>;
}

export function NativeCommands({ details, input, focus, keys }: {
  details?: AgentDetails; input: string; focus: () => void;
  keys: MutableRefObject<((event: KeyboardEvent) => boolean) | null>;
}) {
  const [selection, setSelection] = useState<{ input: string; index: number }>();
  const index = selection?.input === input ? selection.index : 0;
  const matches = /^[/$]\S*$/.test(input) && index >= 0
    ? details?.commands?.filter(c => (input.startsWith("/") || c.name.startsWith("$")) &&
      c.name.toLowerCase().includes(input.slice(1).toLowerCase())) ?? [] : [];
  const active = Math.min(index, matches.length - 1);
  const choose = (name: string) => {
    const command = /^[$/]/.test(name) ? name : "/" + name;
    session.update({ input: command + " " });
    setSelection(undefined);
    focus();
  };
  useImperativeHandle(keys, () => event => {
    if (!matches.length || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return false;
    if (event.key === "Enter" || event.key === "Tab") choose(matches[active].name);
    else if (event.key === "ArrowUp" || event.key === "ArrowDown") {
      setSelection({ input, index: (active + (event.key === "ArrowDown" ? 1 : -1) + matches.length) % matches.length });
    } else if (event.key === "Escape") setSelection({ input, index: -1 });
    else return false;
    event.stopPropagation();
    return true;
  });
  if (!matches.length) return null;
  return <Stack aria-label="原生命令与技能" sx={{ overflowY: "auto", maxHeight: "min(220px, 25vh)", borderBottom: 1, borderColor: "divider" }}>
    {matches.map(({ name, description }, i) => (
      <MenuItem dense key={name} selected={active === i} ref={el => { if (active === i) el?.scrollIntoView?.({ block: "nearest" }); }}
        onClick={() => choose(name)} sx={{ gap: 1 }}>
        {name.startsWith("$") && <Typography variant="caption" color="text.secondary">技能</Typography>}
        <Typography variant="body2" fontWeight={600}>{/^[$/]/.test(name) ? name : "/" + name}</Typography>
        <Typography variant="caption" color="text.secondary" noWrap title={description}>{description}</Typography>
      </MenuItem>
    ))}
  </Stack>;
}

export function ImageList({ images }: { images: NativeImage[] }) {
  return <Stack direction="row" gap={1} sx={{ overflowX: "auto" }}>
    {images.map((image, i) => <Box key={i} sx={{ position: "relative", flexShrink: 0 }}>
      <Box component="img" src={`data:${image.mimeType};base64,${image.data}`} alt={`附图 ${i+1}`}
        sx={{ height: 62, maxWidth: 116, objectFit: "contain", borderRadius: 1 }} />
      <IconButton size="small" aria-label={`移除图片 ${i+1}`} onClick={() => session.update({ images: images.filter((_, index) => index !== i) })}
        sx={{ position: "absolute", top: 1, right: 1, bgcolor: "background.paper" }}><X size={12} /></IconButton>
    </Box>)}
  </Stack>;
}
