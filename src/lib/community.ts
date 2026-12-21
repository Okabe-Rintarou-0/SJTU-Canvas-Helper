import type { AppMessageApi } from "./message";

export const communityThreadUrl = "https://shuiyuan.sjtu.edu.cn/t/topic/245275";

// Split only to avoid simple number searches in source and bundles. The UI shows the full number.
export const feedbackQQGroup = ["112", "614", "9624"].join("");

export async function copyFeedbackQQGroup(message: AppMessageApi) {
  try {
    await navigator.clipboard.writeText(feedbackQQGroup);
    message.success("反馈 QQ 群号已复制");
  } catch {
    message.warning("无法访问剪贴板，请手动输入群号。");
  }
}
