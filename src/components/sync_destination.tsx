import { Box, ButtonBase, DialogTitle, Stack, Step, StepButton, StepLabel, Stepper, Typography } from "@mui/material";
import { Cloud, Laptop } from "lucide-react";
import { useRef } from "react";

type Target = "local" | "cloud";
export function SyncDestination({ target, onChange }: { target: Target; onChange: (value: Target) => void }) {
  const refs = useRef<Partial<Record<Target, HTMLButtonElement | null>>>({});
  return <Stack direction="row" alignItems="center" gap={2} flexWrap="wrap">
    <Typography variant="subtitle2">保存到</Typography>
    <Stack direction="row" role="radiogroup" aria-label="同步目标" sx={{ bgcolor: "action.hover", borderRadius: 2, p: .5 }}>
      {(["local", "cloud"] as const).map(value => {
        const selected = target === value;
        const Icon = value === "local" ? Laptop : Cloud;
        const title = value === "local" ? "本地目录" : "交大云盘";
        return <ButtonBase key={value} role="radio" aria-label={"同步到" + title}
          aria-checked={selected} tabIndex={selected ? 0 : -1} ref={node => { refs.current[value] = node; }}
          onClick={() => onChange(value)} onKeyDown={event => {
            if (!["ArrowLeft", "ArrowRight", "ArrowUp", "ArrowDown"].includes(event.key)) return;
            event.preventDefault();
            const next = value === "local" ? "cloud" : "local";
            onChange(next);
            refs.current[next]?.focus();
          }}
          sx={{ gap: .8, py: .8, px: 1.5, borderRadius: 1.5, color: selected ? "primary.main" : "text.secondary",
            bgcolor: selected ? "background.paper" : undefined, boxShadow: selected ? 1 : 0,
            "&:focus-visible": { outline: "2px solid", outlineOffset: 1 } }}>
          <Icon size={17}/><Typography variant="body2" fontWeight={600}>{title}</Typography>
        </ButtonBase>;
      })}
    </Stack>
  </Stack>;
}

export function SyncHeading({ id, title, step, onBack }: {
  id: string; title: string; step: number; onBack?: () => void;
}) {
  return <Box sx={{ display: "flex", alignItems: "center", flexWrap: "wrap", px: 2.5, py: 2, gap: 1.5 }}>
    <DialogTitle id={id} sx={{ p: 0 }}>{title}</DialogTitle>
    <Stepper activeStep={step} sx={{ ml: "auto", gap: .5, "& .MuiStep-root": { px: .5 },
      "& .MuiStepLabel-label": { fontSize: 12 }, "& .MuiStepIcon-root": { fontSize: 16 },
      "& .MuiStepLabel-iconContainer": { pr: .5 }, "& .MuiStepButton-root": { p: 0, m: 0 },
      "& .MuiStepConnector-root": { minWidth: 14 },
      "@media(max-width: 580px)": { "& .MuiStepLabel-labelContainer": { display: "none" },
        "& .Mui-active .MuiStepLabel-labelContainer": { display: "block" } } }}>
      <Step>{step === 1 && onBack ? <StepButton onClick={onBack}>配置同步选项</StepButton> : <StepLabel>配置同步选项</StepLabel>}</Step>
      <Step><StepLabel>检查差异并确认</StepLabel></Step>
      <Step><StepLabel>执行同步</StepLabel></Step>
    </Stepper>
  </Box>;
}
