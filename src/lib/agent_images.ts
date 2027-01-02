import { canvasAgentSession as session, type NativeImage } from "./canvas_agent_session";

export async function attachImages(files: File[], error: (message: string) => void) {
  const before = session.getSnapshot();
  if (!before.details?.supportsImages || before.loading) return;
  try {
    if (files.length + before.images.length > 6) throw new Error("每条消息最多 6 张图片");
    session.pinPage();
    const incoming = await Promise.all(files.map(file => new Promise<NativeImage>((resolve, reject) => {
      if (file.size > 6 * 1024 * 1024 || !["image/png", "image/jpeg", "image/webp"].includes(file.type)) {
        reject(new Error("请选择不超过 6 MB 的 PNG、JPEG 或 WebP 图片")); return;
      }
      const reader = new FileReader();
      reader.onerror = () => reject(new Error("读取图片失败"));
      reader.onload = () => resolve({ data: String(reader.result).split(",")[1], mimeType: file.type });
      reader.readAsDataURL(file);
    })));
    const current = session.getSnapshot();
    if (current.workspaceId !== before.workspaceId || current.loading || !current.details?.supportsImages) return;
    const images = [...current.images, ...incoming];
    if (images.length > 6 || images.reduce((sum, x) => sum + x.data.length, 0) > 16 * 1024 * 1024) {
      throw new Error("每条消息最多 6 张图片，共 12 MB");
    }
    session.update({ images });
  } catch (e) { error(String(e)); }
}
