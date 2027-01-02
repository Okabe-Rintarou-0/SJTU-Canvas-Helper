import { Box, Stack, Typography } from "@mui/material";
import { GripVertical } from "lucide-react";
import type { DraggableProvided } from "react-beautiful-dnd";
import type { DraggableItem } from "../lib/model";

export default function DraggableListItem({ item, index, provided }: {
  item: DraggableItem; index: number; provided: DraggableProvided;
}) {
  return <div ref={provided.innerRef} {...provided.draggableProps}>
    <Stack direction="row" alignItems="center" gap={1} {...provided.dragHandleProps}
      aria-label={`调整第 ${index + 1} 个文件的顺序，${item.content}`}
      sx={{ py: 1, pr: 1, borderRadius: 1, bgcolor: "background.paper", cursor: "grab",
        "&:hover, &:focus-visible": { bgcolor: "action.hover" }, "&:active": { cursor: "grabbing" } }}>
      <Box sx={{ display: "flex", color: "text.secondary" }}><GripVertical size={17} /></Box>
      <Typography aria-hidden variant="body2" color="text.secondary" sx={{ fontVariantNumeric: "tabular-nums", minWidth: "2ch" }}>
        {index + 1}
      </Typography>
      <Typography variant="body2" noWrap title={item.content}>{item.content}</Typography>
    </Stack>
  </div>;
}
