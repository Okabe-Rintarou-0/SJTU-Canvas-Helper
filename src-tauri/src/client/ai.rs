use super::Client;
use super::file_parser::ExtractedFile;
use crate::{error::Result, model::File};
use std::path::Path;

impl Client {
    pub async fn chat<S: Into<String>>(&self, prompt: S) -> Result<String> {
        self.llm_cli
            .chat("You are a helpful assistant.", prompt.into())
            .await
    }

    pub(crate) async fn read_file_content(&self, file: &File) -> Result<ExtractedFile> {
        let path = Path::new(&file.display_name);
        let ext = path
            .extension()
            .and_then(|os_str| os_str.to_str())
            .unwrap_or("");
        let resp = self.get_request(&file.url, None::<&str>).await?;
        let data = resp.bytes().await?;
        let text = self.file_parser.parse(data, &ext.to_ascii_lowercase()).await?;
        Ok(text)
    }
}
