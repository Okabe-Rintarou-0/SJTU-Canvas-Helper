use crate::error::{AppError, Result};
use async_trait::async_trait;
use bytes::Bytes;
use std::collections::HashMap;

mod docx;
mod pdf;
mod pptx;

#[derive(Debug)]
pub(crate) enum ExtractedFile {
    Pages(Vec<String>),
    Text(String),
}

impl ExtractedFile {
    pub(crate) fn byte_len(&self) -> usize {
        match self {
            Self::Pages(pages) => pages.iter().map(String::len).sum(),
            Self::Text(text) => text.len(),
        }
    }
    pub(crate) fn text(&self, start: Option<usize>, end: Option<usize>) -> Result<String> {
        match self {
            Self::Pages(pages) if pages.is_empty() && start.is_none() && end.is_none() => {
                Ok(String::new())
            }
            Self::Pages(pages) => {
                let start = start.unwrap_or(1);
                let end = end.unwrap_or(pages.len());
                if start == 0 || start > end || end > pages.len() {
                    return Err(AppError::AgentReference("文件页码范围无效".into()));
                }
                Ok(pages[start - 1..end]
                    .iter()
                    .enumerate()
                    .map(|(index, text)| format!("## 第 {} 页\n{}", start + index, text))
                    .collect::<Vec<_>>()
                    .join("\n\n"))
            }
            Self::Text(text) if start.is_none() && end.is_none() => Ok(text.clone()),
            Self::Text(_) => Err(AppError::AgentReference("该文件格式没有固定页码".into())),
        }
    }

    pub(crate) fn page_count(&self) -> Option<usize> {
        match self {
            Self::Pages(pages) => Some(pages.len()),
            Self::Text(_) => None,
        }
    }
}

#[async_trait]
pub(crate) trait FileParser: Send + Sync {
    // async_trait adds #[must_use] to this boxed Future, which is already must-use.
    #[allow(clippy::double_must_use)]
    async fn parse(&self, data: Bytes) -> Result<ExtractedFile>;
}

pub struct GenericFileParser {
    dispatcher: HashMap<String, Box<dyn FileParser>>,
}

impl GenericFileParser {
    pub(crate) async fn parse(&self, data: Bytes, extension: &str) -> Result<ExtractedFile> {
        let parser = self
            .dispatcher
            .get(extension)
            .ok_or(AppError::UnsupportedFileExtensionError(extension.into()))?;

        parser.parse(data).await
    }
}

pub fn new_generic_file_reader() -> GenericFileParser {
    let dispatcher = HashMap::from([
        ("pdf".into(), pdf::new()),
        ("docx".into(), docx::new()),
        ("pptx".into(), pptx::new()),
    ]);
    GenericFileParser { dispatcher }
}
