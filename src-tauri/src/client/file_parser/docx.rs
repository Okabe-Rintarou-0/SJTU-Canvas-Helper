use super::{ExtractedFile, FileParser};
use crate::error::Result;
use async_trait::async_trait;
use bytes::Bytes;
use docx_rs::read_docx;
use serde_json::Value;

struct DocxParser {}

fn read_children(node: &Value, text: &mut String) {
    let children_key = match node["type"].as_str() {
        Some("table") => "rows",
        Some("tableRow") => "cells",
        _ => "children",
    };
    if let Some(children) = node["data"][children_key].as_array() {
        children.iter().for_each(|child| {
            if child["type"] != "text" {
                read_children(child, text);
            } else {
                let mut paragraph = child["data"]["text"]
                    .as_str()
                    .unwrap_or_default()
                    .to_owned();
                paragraph.push('\n');
                text.push_str(&paragraph);
            }
        });
    }
}

#[async_trait]
impl FileParser for DocxParser {
    async fn parse(&self, data: Bytes) -> Result<ExtractedFile> {
        tokio::task::spawn_blocking(move || {
            let docx = read_docx(&data)?;
            let data: Value = serde_json::from_str(&docx.json())?;
            let mut text = String::new();
            if let Some(children) = data["document"]["children"].as_array() {
                children
                    .iter()
                    .for_each(|node| read_children(node, &mut text));
            }
            Ok(ExtractedFile::Text(text))
        })
        .await?
    }
}

pub fn new() -> Box<dyn FileParser> {
    Box::new(DocxParser {})
}

#[cfg(test)]
mod tests {
    use super::*;
    use docx_rs::{Docx, Paragraph, Run, Table, TableCell, TableRow};
    use std::io::Cursor;

    #[tokio::test]
    async fn reads_paragraphs_and_table_cells_without_inventing_page_numbers() {
        let paragraph = |text: &str| Paragraph::new().add_run(Run::new().add_text(text));
        let document = Docx::new()
            .add_paragraph(paragraph("文档正文"))
            .add_table(Table::new(vec![TableRow::new(vec![
                TableCell::new().add_paragraph(paragraph("表格示例")),
            ])]))
            .add_paragraph(paragraph("结尾"));
        let mut bytes = Cursor::new(Vec::new());
        document.build().pack(&mut bytes).unwrap();
        let extracted = new().parse(Bytes::from(bytes.into_inner())).await.unwrap();
        let text = extracted.text(None, None).unwrap();
        assert_eq!(text, "文档正文\n表格示例\n结尾\n");
        assert_eq!(extracted.byte_len(), text.len());
        assert_eq!(extracted.page_count(), None);
        assert!(extracted.text(Some(1), None).is_err());
        assert!(new().parse(Bytes::from_static(b"not a docx file")).await.is_err());
    }
}
