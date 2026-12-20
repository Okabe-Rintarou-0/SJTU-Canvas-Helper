use super::{ExtractedFile, FileParser};
use crate::error::{AppError, Result};
use async_trait::async_trait;
use bytes::Bytes;
use roxmltree::{Document, Node, ParsingOptions};
use std::collections::HashMap;
use std::io::{Cursor, Read};
use zip::{result::ZipError, ZipArchive};

const PRESENTATION_NS: [&str; 2] = [
    "http://schemas.openxmlformats.org/presentationml/2006/main",
    "http://purl.oclc.org/ooxml/presentationml/main",
];
const DRAWING_NS: [&str; 2] = [
    "http://schemas.openxmlformats.org/drawingml/2006/main",
    "http://purl.oclc.org/ooxml/drawingml/main",
];
const OFFICE_REL_NS: [&str; 2] = [
    "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    "http://purl.oclc.org/ooxml/officeDocument/relationships",
];
const PACKAGE_REL_NS: &str = "http://schemas.openxmlformats.org/package/2006/relationships";
const MAX_XML_BYTES: usize = 64 * 1024 * 1024;
const MAX_XML_NODES: u32 = 250_000;

struct PptxParser;

struct Package {
    archive: ZipArchive<Cursor<Bytes>>,
    remaining_xml_bytes: usize,
}

impl Package {
    fn read_xml(&mut self, part: &str) -> Result<Option<String>> {
        let entry = match self.archive.by_name(part) {
            Ok(entry) => entry,
            Err(ZipError::FileNotFound) => return Ok(None),
            Err(error) => return Err(pptx_error(error)),
        };
        let limit = self.remaining_xml_bytes;
        let too_large = || pptx_error("文件内的 XML 超出解析大小限制");
        if entry.size() > limit as u64 {
            return Err(too_large());
        }
        let mut bytes = Vec::new();
        entry.take(limit as u64 + 1).read_to_end(&mut bytes)?;
        self.remaining_xml_bytes = limit.checked_sub(bytes.len()).ok_or_else(too_large)?;
        decode_xml(bytes).map(Some)
    }

    fn required_xml(&mut self, part: &str) -> Result<String> {
        self.read_xml(part)?
            .ok_or_else(|| pptx_error(format!("缺少演示文稿部件 {part}")))
    }

    fn relationships(&mut self, source: &str, kind: &str) -> Result<HashMap<String, String>> {
        let (directory, name) = source.rsplit_once('/').unwrap_or(("", source));
        let rels_path = if directory.is_empty() {
            format!("_rels/{name}.rels")
        } else {
            format!("{directory}/_rels/{name}.rels")
        };
        let mut targets = HashMap::new();
        let Some(xml) = self.read_xml(&rels_path)? else {
            return Ok(targets);
        };
        let document = parse_xml(&xml)?;
        for relationship in document.root_element().children() {
            let expected_kind = relationship
                .attribute("Type")
                .and_then(|uri| uri.rsplit_once('/'));
            if !relationship.has_tag_name((PACKAGE_REL_NS, "Relationship"))
                || !expected_kind.is_some_and(|(namespace, name)| {
                    OFFICE_REL_NS.contains(&namespace) && name == kind
                })
                || !matches!(
                    relationship.attribute("TargetMode"),
                    None | Some("Internal")
                )
            {
                continue;
            }
            let invalid = || pptx_error(format!("{rels_path} 中的 {kind} 关系无效"));
            let id = relationship.attribute("Id").ok_or_else(invalid)?;
            let target = relationship
                .attribute("Target")
                .and_then(|target| resolve_target(directory, target))
                .ok_or_else(invalid)?;
            targets.insert(id.to_owned(), target);
        }
        Ok(targets)
    }
}

fn pptx_error(error: impl std::fmt::Display) -> AppError {
    AppError::AgentReference(format!("无法读取 PPTX（{error}）"))
}

fn decode_xml(bytes: Vec<u8>) -> Result<String> {
    if !matches!(bytes.as_slice(), [0xff, 0xfe, ..] | [0xfe, 0xff, ..]) {
        return String::from_utf8(bytes).map_err(pptx_error);
    }
    let (code_units, remainder) = bytes[2..].as_chunks::<2>();
    if !remainder.is_empty() {
        return Err(pptx_error("UTF-16 XML 已截断"));
    }
    let little_endian = bytes[0] == 0xff;
    let chars = std::char::decode_utf16(code_units.iter().copied().map(|pair| {
        if little_endian {
            u16::from_le_bytes(pair)
        } else {
            u16::from_be_bytes(pair)
        }
    }));
    chars
        .collect::<std::result::Result<String, _>>()
        .map_err(pptx_error)
}

fn parse_xml(xml: &str) -> Result<Document<'_>> {
    Document::parse_with_options(
        xml,
        ParsingOptions {
            allow_dtd: false,
            nodes_limit: MAX_XML_NODES,
        },
    )
    .map_err(pptx_error)
}

fn resolve_target(directory: &str, target: &str) -> Option<String> {
    if target.is_empty() || target.starts_with("//") || target.contains([':', '\\', '?', '#']) {
        return None;
    }
    let mut parts: Vec<_> = if directory.is_empty() || target.starts_with('/') {
        Vec::new()
    } else {
        directory.split('/').collect()
    };
    for component in target.trim_start_matches('/').split('/') {
        match component {
            "" | "." => {}
            ".." => {
                parts.pop()?;
            }
            name => parts.push(name),
        }
    }
    (!parts.is_empty()).then(|| parts.join("/"))
}

fn has_tag(node: Node<'_, '_>, namespaces: [&str; 2], name: &str) -> bool {
    namespaces
        .iter()
        .any(|namespace| node.has_tag_name((*namespace, name)))
}

fn append_text(root: Node<'_, '_>, output: &mut String) {
    for paragraph in root
        .descendants()
        .filter(|node| has_tag(*node, DRAWING_NS, "p"))
    {
        let mut line = String::new();
        for run in paragraph.children() {
            if has_tag(run, DRAWING_NS, "br") {
                line.push('\n');
            } else if let Some(text) = run
                .children()
                .find(|node| has_tag(*node, DRAWING_NS, "t"))
                .and_then(|node| node.text())
            {
                line.push_str(text);
            }
        }
        let line = line.trim();
        if !line.is_empty() {
            if !output.is_empty() {
                output.push('\n');
            }
            output.push_str(line);
        }
    }
}

fn speaker_notes(document: &Document<'_>) -> String {
    let mut notes = String::new();
    for shape in document
        .descendants()
        .filter(|node| has_tag(*node, PRESENTATION_NS, "sp"))
    {
        let placeholder = shape
            .children()
            .find(|node| has_tag(*node, PRESENTATION_NS, "nvSpPr"))
            .and_then(|node| {
                node.descendants()
                    .find(|child| has_tag(*child, PRESENTATION_NS, "ph"))
            })
            .and_then(|node| node.attribute("type"));
        if !matches!(
            placeholder,
            Some("sldImg" | "sldNum" | "dt" | "hdr" | "ftr")
        ) {
            append_text(shape, &mut notes);
        }
    }
    notes
}

fn extract(data: Bytes) -> Result<ExtractedFile> {
    let mut package = Package {
        archive: ZipArchive::new(Cursor::new(data)).map_err(pptx_error)?,
        remaining_xml_bytes: MAX_XML_BYTES,
    };
    let root_relationships = package.relationships("", "officeDocument")?;
    let presentation_path = root_relationships
        .values()
        .next()
        .ok_or_else(|| pptx_error("缺少演示文稿入口"))?;
    let presentation = package.required_xml(presentation_path)?;
    let presentation = parse_xml(&presentation)?;
    let slide_paths = package.relationships(presentation_path, "slide")?;
    let entries = presentation
        .root_element()
        .children()
        .find(|node| has_tag(*node, PRESENTATION_NS, "sldIdLst"))
        .into_iter()
        .flat_map(|list| list.children())
        .filter(|node| has_tag(*node, PRESENTATION_NS, "sldId"));

    let mut pages = Vec::new();
    let mut contains_text = false;
    for (index, entry) in entries.enumerate() {
        let number = index + 1;
        let path = OFFICE_REL_NS
            .iter()
            .find_map(|namespace| entry.attribute((*namespace, "id")))
            .and_then(|id| slide_paths.get(id))
            .ok_or_else(|| pptx_error(format!("缺少第 {number} 页的文件关系")))?;
        let slide_xml = package.required_xml(path)?;
        let slide = parse_xml(&slide_xml)?;
        let mut body = String::new();
        if let Some(shapes) = slide
            .descendants()
            .find(|node| has_tag(*node, PRESENTATION_NS, "spTree"))
        {
            append_text(shapes, &mut body);
        }

        let notes_paths = package.relationships(path, "notesSlide")?;
        let notes = if let Some(notes_path) = notes_paths.values().next() {
            let notes_xml = package.required_xml(notes_path)?;
            speaker_notes(&parse_xml(&notes_xml)?)
        } else {
            String::new()
        };

        contains_text |= !body.is_empty() || !notes.is_empty();
        if !notes.is_empty() {
            if !body.is_empty() {
                body.push('\n');
            }
            body.push_str("演讲者备注\n");
            body.push_str(&notes);
        }
        pages.push(body);
    }
    if !contains_text {
        return Err(pptx_error("演示文稿没有可提取的正文或备注，可能只包含图片"));
    }
    Ok(ExtractedFile::Pages(pages))
}

#[async_trait]
impl FileParser for PptxParser {
    async fn parse(&self, data: Bytes) -> Result<ExtractedFile> {
        tokio::task::spawn_blocking(move || extract(data)).await?
    }
}

pub fn new() -> Box<dyn FileParser> {
    Box::new(PptxParser)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fmt::Write as _;
    use std::io::Write as _;
    use zip::{write::SimpleFileOptions, ZipWriter};

    #[test]
    fn decodes_both_utf16_xml_encodings_and_rejects_broken_input() {
        let xml = "<example>文档🧪</example>";
        for little_endian in [true, false] {
            let mut bytes = if little_endian { vec![0xff, 0xfe] } else { vec![0xfe, 0xff] };
            for unit in xml.encode_utf16() {
                bytes.extend(if little_endian { unit.to_le_bytes() } else { unit.to_be_bytes() });
            }
            let decoded = decode_xml(bytes).unwrap();
            assert_eq!(decoded, xml);
            assert_eq!(parse_xml(&decoded).unwrap().root_element().text(), Some("文档🧪"));
        }
        assert!(decode_xml(vec![0xff, 0xfe, 0x41]).is_err());
        assert!(decode_xml(vec![0xff, 0xfe, 0x00, 0xd8]).is_err());
        assert!(decode_xml(vec![0xff]).is_err());
    }

    #[tokio::test]
    async fn reads_pptx_in_presentation_order_with_linked_speaker_notes() {
        let relationships = |entries: &[(&str, &str, &str)]| {
            let mut xml = format!(r#"<Relationships xmlns="{PACKAGE_REL_NS}">"#);
            for (id, kind, target) in entries {
                write!(
                    xml,
                    r#"<Relationship Id="{id}" Type="{}/{kind}" Target="{target}"/>"#,
                    OFFICE_REL_NS[0]
                )
                .unwrap();
            }
            xml.push_str("</Relationships>");
            xml
        };
        let page = |kind, content| {
            format!(
                r#"<p:{kind} xmlns:p="{}" xmlns:a="{}"><p:cSld><p:spTree>{content}</p:spTree></p:cSld></p:{kind}>"#,
                PRESENTATION_NS[0], DRAWING_NS[0]
            )
        };
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        let options =
            SimpleFileOptions::default().compression_method(zip::CompressionMethod::Deflated);
        let parts = [
            ("_rels/.rels", relationships(&[("rMain", "officeDocument", "slides/deck.xml")])),
            ("slides/deck.xml", format!(r#"<p:presentation xmlns:p="{}" xmlns:r="{}"><p:sldIdLst><p:sldId id="260" r:id="rB"/><p:sldId id="261" r:id="rA"/></p:sldIdLst></p:presentation>"#, PRESENTATION_NS[0], OFFICE_REL_NS[0])),
            ("slides/_rels/deck.xml.rels", relationships(&[("rA", "slide", "slide1.xml"), ("rB", "slide", "/slides/slide2.xml")])),
            ("slides/slide1.xml", page("sld", "<p:sp><p:txBody><a:p><a:r><a:t>第二页的正文</a:t></a:r></a:p></p:txBody></p:sp>")),
            ("slides/slide2.xml", page("sld", concat!(
                "<p:sp><p:txBody><a:p><a:r><a:t>第一</a:t></a:r><a:r><a:t>页 &amp; 正文</a:t></a:r>",
                "<a:br/><a:r><a:t>下一行</a:t></a:r></a:p></p:txBody></p:sp>",
            ))),
            ("slides/_rels/slide2.xml.rels", relationships(&[("rNote", "notesSlide", "../notes/note7.xml")])),
            ("notes/note7.xml", page("notes", concat!(
                "<p:sp><p:nvSpPr><p:nvPr><p:ph type='sldNum'/></p:nvPr></p:nvSpPr>",
                "<p:txBody><a:p><a:fld><a:t>99</a:t></a:fld></a:p></p:txBody></p:sp>",
                "<p:sp><p:txBody><a:p><a:r><a:t>演示时补充的例子</a:t></a:r></a:p></p:txBody></p:sp>",
            ))),
        ];
        for (path, xml) in parts {
            zip.start_file(path, options).unwrap();
            zip.write_all(xml.as_bytes()).unwrap();
        }
        let bytes = Bytes::from(zip.finish().unwrap().into_inner());
        let text = super::super::new_generic_file_reader()
            .parse(bytes, "pptx")
            .await
            .unwrap();
        assert_eq!(text.text(None, None).unwrap(), "## 第 1 页\n第一页 & 正文\n下一行\n演讲者备注\n演示时补充的例子\n\n## 第 2 页\n第二页的正文");
    }
}
