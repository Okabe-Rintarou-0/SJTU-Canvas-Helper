import { useId } from "react";
import { Box } from "@mui/material";
import type { File } from "../lib/model";
import { getBigFileIcon } from "../lib/utils";

export function FolderArtwork() {
  const id = useId().replace(/:/g, "");
  return <Box component="span" aria-hidden="true" sx={{ height: 88, display: "grid", placeItems: "center",
    "& svg": { filter: "drop-shadow(0 3px 3px rgba(79,56,13,.12))" } }}>
    <svg width="88" height="72" viewBox="0 0 88 72" fill="none">
      <defs>
        <linearGradient id={id} x2="0%" y2="100%">
          <stop stopColor="#ffe19b"/><stop offset="1" stopColor="#f4b949"/>
        </linearGradient>
      </defs>
      <path fill="#d9952a" d="M4 15a7 7 0 017-7h18q4 0 7 3l4 4h37a7 7 0 017 7v34H4z"/>
      <rect x="9" y="19" width="70" height="33" rx="4" fill="#ffedc7"/>
      <rect x="7" y="22" width="74" height="32" rx="4" fill="#fffdf7"/>
      <rect x="3" y="26" width="82" height="39" rx="6" fill={"url(#"+id+")"} stroke="#d49826" strokeOpacity=".38"/>
      <path d="M5 31q1-4 5-4h68q4 0 5 4" stroke="white" strokeOpacity=".55"/>
    </svg>
  </Box>;
}

export function FileArtwork({ file }: { file: File }) {
  const extension = file.display_name.match(/\.([a-z0-9]{1,7})$/i)?.[1];
  return <Box component="span" aria-hidden="true" sx={{ display: "grid", placeItems: "center", height: 88 }}>
    <Box component="span" sx={{
      display: "grid", justifyItems: "center", alignContent: "center", gap: 0.25,
      width: 62, height: 78, isolation: "isolate", position: "relative",
      color: "text.secondary", fontSize: 10, fontWeight: 700, letterSpacing: ".06em",
      filter: "drop-shadow(0 2px 3px rgba(21,35,60,.10))",
    }}>
      <Box component="svg" viewBox="0 0 62 78" sx={{ position: "absolute", inset: 0, zIndex: -1, width: "100%", height: "100%" }}>
        <Box component="path" d="M5 .5H47L61.5 15V73Q61.5 77.5 57 77.5H5Q.5 77.5 .5 73V5Q.5 .5 5 .5Z"
          sx={{ fill: theme => theme.palette.background.paper, stroke: theme => theme.palette.divider }} />
        <path d="M47 .5V11Q47 15 51 15H61.5Z" fill="currentColor" opacity=".2" />
      </Box>
      {getBigFileIcon(file)}
      {extension && <Box component="span" data-extension={extension.toUpperCase()} sx={{ "&::after": { content: "attr(data-extension)" } }} />}
    </Box>
  </Box>;
}
