declare module "react-file-icon" {
  import type { ComponentType } from "react";

  export type DefaultExtensionType =
    | "3dm" | "3ds" | "3g2" | "3gp" | "7zip" | "aab" | "aac" | "aep" | "ai" | "aif" | "aiff"
    | "apk" | "apkm" | "apks" | "asf" | "asp" | "aspx" | "avi" | "bin" | "bmp" | "c" | "cpp"
    | "cs" | "css" | "csv" | "cue" | "dll" | "dmg" | "doc" | "docx" | "dwg" | "dxf" | "eot"
    | "eps" | "exe" | "flac" | "flv" | "fnt" | "fodp" | "fods" | "fodt" | "fon" | "gif" | "gz"
    | "heic" | "htm" | "html" | "indd" | "ini" | "java" | "jpeg" | "jpg" | "js" | "json" | "jsx"
    | "m4a" | "m4v" | "max" | "md" | "mid" | "mkv" | "mov" | "mp3" | "mp4" | "mpeg" | "mpg"
    | "obj" | "odp" | "ods" | "odt" | "ogg" | "ogv" | "otf" | "pdf" | "php" | "pkg" | "plist"
    | "png" | "ppt" | "pptx" | "pr" | "ps" | "psd" | "py" | "rar" | "rb" | "rm" | "rtf" | "scss"
    | "sitx" | "skp" | "svg" | "swf" | "sys" | "tar" | "tex" | "tif" | "tiff" | "ts" | "ttf" | "txt"
    | "wav" | "webm" | "wmv" | "woff" | "wpd" | "wps" | "xapk" | "xlr" | "xls" | "xlsx" | "yml" | "zip" | "zipx";

  interface FileIconStyle {
    color?: string;
    fold?: boolean;
    foldColor?: string;
    glyphColor?: string;
    gradientColor?: string;
    gradientOpacity?: number;
    labelColor?: string;
    labelTextColor?: string;
    labelUppercase?: boolean;
    radius?: number;
    type?: string;
  }

  export const defaultStyles: Record<DefaultExtensionType, FileIconStyle>;
  export const FileIcon: ComponentType<FileIconStyle & { extension?: string }>;
}
