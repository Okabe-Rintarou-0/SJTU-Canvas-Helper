import jsQR from "jsqr";

// Keep the original payload untouched. Never open the URL or send it to a server.
function isAttendanceCode(value: string) {
  try {
    const u = new URL(value);
    return u.origin === "https://mlearning.sjtu.edu.cn" && !u.username && !u.password
      && /^\/lms\/mobile2\/forscan\/?$/.test(u.pathname)
      && u.searchParams.get("fromType") === "scanRollCall"
      && !!u.searchParams.get("courseCode")?.trim();
  } catch { return false; }
}
self.onmessage = ({ data }: MessageEvent<ImageData>) => {
  let value = "";
  try {
    const code = jsQR(data.data, data.width, data.height, { inversionAttempts: "dontInvert" });
    if (code && code.binaryData.length <= 1200 && isAttendanceCode(code.data)) {
      const bytes = new TextEncoder().encode(code.data);
      if (bytes.length === code.binaryData.length && bytes.every((b, i) => b === code.binaryData[i])) value = code.data;
    }
  } finally {
    self.postMessage(value);
  }
};
