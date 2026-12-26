import { IconButton, Tooltip } from "@mui/material";
import { LayoutList } from "lucide-react";

export default function CourseBack({ onClick }: { onClick: () => void }) {
  return <Tooltip title="返回课程目录">
    <IconButton aria-label="返回课程目录" onClick={onClick} size="small" sx={{ ml: -.5 }}>
      <LayoutList size={20}/>
    </IconButton>
  </Tooltip>;
}
