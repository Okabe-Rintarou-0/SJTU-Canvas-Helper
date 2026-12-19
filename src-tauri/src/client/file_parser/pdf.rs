use super::{ExtractedFile, FileParser};
use crate::error::Result;
use async_trait::async_trait;
use bytes::Bytes;
use pdf_extract::extract_text_from_mem_by_pages;

struct PdfParser {}

#[async_trait]
impl FileParser for PdfParser {
    async fn parse(&self, data: Bytes) -> Result<ExtractedFile> {
        tokio::task::spawn_blocking(move || {
            Ok(ExtractedFile::Pages(extract_text_from_mem_by_pages(&data)?))
        })
        .await?
    }
}

pub fn new() -> Box<dyn FileParser> {
    Box::new(PdfParser {})
}
