export function videoErrorMessage(error: unknown): string {
  const message = (error instanceof Error ? error.message : String(error ?? ""))
    .replace(/^(?:(?:Error:|Failed to download video|LLM error:)\s*)+/i, "")
    .trim();
  return message.endsWith("交大云盘登录已过期") ? `${message}，请重新登录交大云盘后重试` : message;
}
