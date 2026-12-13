import { decodePreviewText } from "./preview_file_loader";
import DataObjectRoundedIcon from "@mui/icons-material/DataObjectRounded";
import { DocRendererProps } from "@cyntler/react-doc-viewer";
import { decodeBase64Data } from "../lib/utils";
import { IpynbRenderer } from "react-ipynb-renderer";
import type { Ipynb as IpynbType } from "react-ipynb-renderer";
import "react-ipynb-renderer/dist/styles/darkbronco.css";
import RendererShell from "./renderer_shell";

export default function JupiterNotebookRenderer({
    mainState: { currentDocument },
}: DocRendererProps) {
    if (!currentDocument || currentDocument.fileData === undefined) return null;
    const { fileData } = currentDocument;
    const data = JSON.parse(fileData instanceof ArrayBuffer ? decodePreviewText(fileData) : decodeBase64Data(fileData as string));

    return (
        <RendererShell
            title={currentDocument.fileName ?? "Notebook"}
            subtitle="Jupyter Notebook preview"
            fileType={currentDocument.fileType}
            icon={<DataObjectRoundedIcon />}
            headerMode="none"
        >
            <IpynbRenderer ipynb={data as IpynbType} />
        </RendererShell>
    );
}
