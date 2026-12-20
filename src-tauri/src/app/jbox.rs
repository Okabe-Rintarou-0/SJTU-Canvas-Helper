use super::App;
use crate::{
    client::{constants::JBOX_BASE_URL, jbox::normalize_jbox_path},
    error::{unless_cancelled, AppError, Result},
    model::{Account, JBoxEntry, JBoxLoginInfo},
};
use serde::Serialize;
use std::future::Future;
use tauri::Url;
use tokio_util::sync::CancellationToken;

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct JBoxDirectoryBrowse {
    path: String,
    requested_path: String,
    fell_back: bool,
    entries: Vec<JBoxEntry>,
}

async fn browse_jbox_directory_with<F: Future<Output = Result<Vec<JBoxEntry>>> + Send>(
    path: &str,
    fallback_to_ancestor: bool,
    list: impl Fn(String) -> F + Send,
) -> Result<JBoxDirectoryBrowse> {
    let requested_path = normalize_jbox_path(path)?;
    let mut path = requested_path.as_str();
    loop {
        match list(path.to_owned()).await {
            Ok(entries) => {
                return Ok(JBoxDirectoryBrowse {
                    path: path.to_owned(),
                    fell_back: path != requested_path,
                    requested_path,
                    entries,
                });
            }
            Err(AppError::JBoxDirectoryNotFound) if fallback_to_ancestor && !path.is_empty() => {
                path = path.rsplit_once('/').map_or("", |(parent, _)| parent);
            }
            Err(error) => return Err(error),
        }
    }
}

async fn jbox_folder_open_url<F: Future<Output = Result<JBoxDirectoryBrowse>>>(
    path: &str,
    fallback_to_ancestor: bool,
    browse: impl FnOnce() -> F,
) -> Result<String> {
    let path = if fallback_to_ancestor {
        browse().await?.path
    } else {
        normalize_jbox_path(path)?
    };
    let mut url = Url::parse(&format!("{JBOX_BASE_URL}/web/desktop/personalSpace"))
        .expect("valid jBox personal space URL");
    if !path.is_empty() {
        url.query_pairs_mut().append_pair("path", &path);
    }
    Ok(url.into())
}

static LOGIN: tokio::sync::Mutex<()> = tokio::sync::Mutex::const_new(());

fn account_changed() -> AppError {
    AppError::JBoxError("账号已切换，请重新创建云盘任务".into())
}

impl App {
    pub async fn login_jbox(&self) -> Result<()> {
        let _login = LOGIN.lock().await;
        self.refresh_jbox_login(None).await.map(|_| ())
    }

    async fn jbox_session(
        &self,
        expected: Option<&str>,
    ) -> Result<(Account, JBoxLoginInfo, String)> {
        let _change = crate::external_agent::ACCOUNT_CHANGE.read().await;
        let account = self.current_account.read().await.clone();
        let name = serde_json::to_value(&account)?;
        if expected.is_some_and(|expected| name.as_str() != Some(expected)) {
            return Err(account_changed());
        }
        let config = self.config.read().await;
        Ok((
            account,
            config.jbox_login_info.clone(),
            config.ja_auth_cookie.clone(),
        ))
    }

    async fn refresh_jbox_login(&self, expected: Option<&str>) -> Result<JBoxLoginInfo> {
        let (account, _, cookie) = self.jbox_session(expected).await?;
        let token = self
            .client
            .login_jbox(&format!("JAAuthCookie={cookie}"))
            .await?;
        let info: JBoxLoginInfo = self.client.get_user_space_info(&token).await?.into();
        let _change = crate::external_agent::ACCOUNT_CHANGE.write().await;
        if *self.current_account.read().await != account
            || self.config.read().await.ja_auth_cookie != cookie
        {
            return Err(account_changed());
        }
        crate::diagnostics::protect_secret(&info.access_token);
        let mut config = self.config.write().await;
        let mut updated = config.clone();
        updated.jbox_login_info = info.clone();
        super::file_sync::write_atomic_bytes(
            std::path::Path::new(&Self::get_config_path(&account)),
            &serde_json::to_vec(&updated)?,
        )?;
        config.jbox_login_info = info.clone();
        Ok(info)
    }

    pub async fn with_jbox_retry<T, F: Future<Output = Result<T>> + Send>(
        &self,
        expected: Option<&str>,
        operation: impl Fn(JBoxLoginInfo) -> F + Send,
    ) -> Result<T> {
        self.with_jbox_retry_cancelable(expected, &CancellationToken::new(), operation).await
    }

    pub(super) async fn with_jbox_retry_cancelable<T, F: Future<Output = Result<T>> + Send>(
        &self,
        expected: Option<&str>,
        cancel: &CancellationToken,
        operation: impl Fn(JBoxLoginInfo) -> F + Send,
    ) -> Result<T> {
        let (account, info, _) = unless_cancelled(cancel, self.jbox_session(expected)).await?;
        if !info.access_token.is_empty() {
            let attempt = operation(info.clone()).await;
            if !matches!(attempt, Err(AppError::JBoxAuthExpired)) {
                return attempt;
            }
        }
        let account_name = serde_json::to_value(account)?;
        let refreshed = unless_cancelled(cancel, async {
            let _login = LOGIN.lock().await;
            let (_, current, _) = self.jbox_session(account_name.as_str()).await?;
            if current.access_token.is_empty() || current == info {
                self.refresh_jbox_login(account_name.as_str()).await
            } else {
                Ok(current)
            }
        }).await?;
        operation(refreshed).await
    }

    pub async fn create_jbox_directory(&self, path: &str) -> Result<()> {
        self.with_jbox_retry(None, |info| async move {
            self.client.create_jbox_directory(path, &info).await
        })
        .await
    }

    pub async fn list_jbox_directory(&self, path: &str) -> Result<Vec<JBoxEntry>> {
        self.with_jbox_retry(None, |info| async move {
            self.client.list_jbox_directory(path, &info).await
        })
        .await
    }

    pub async fn browse_jbox_directory(
        &self,
        path: &str,
        fallback_to_ancestor: bool,
    ) -> Result<JBoxDirectoryBrowse> {
        self.with_jbox_retry(None, |info| async move {
            browse_jbox_directory_with(path, fallback_to_ancestor, |path| {
                let info = &info;
                async move { self.client.list_jbox_directory(&path, info).await }
            })
            .await
        })
        .await
    }

    pub async fn get_jbox_file_open_url(&self, path: &str) -> Result<String> {
        self.with_jbox_retry(None, |info| async move {
            self.client.get_jbox_file_open_url(path, &info).await
        })
        .await
    }

    pub async fn get_jbox_folder_open_url(
        &self,
        path: &str,
        fallback_to_ancestor: bool,
    ) -> Result<String> {
        jbox_folder_open_url(path, fallback_to_ancestor, || {
            self.browse_jbox_directory(path, true)
        })
        .await
    }

    pub async fn list_jbox_directory_for_sync(
        &self,
        path: &str,
        account: &str,
    ) -> Result<Vec<JBoxEntry>> {
        let result = self
            .with_jbox_retry(Some(account), |info| async move {
                self.client.list_jbox_directory(path, &info).await
            })
            .await;
        match result {
            Err(AppError::JBoxDirectoryNotFound) => Ok(Vec::new()),
            result => result,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn opens_the_personal_space_root_and_normalized_subfolder() {
        let app = App {
            client: std::sync::Arc::new(crate::client::Client::new_without_proxy(
                "http://127.0.0.1", "", "", "", None,
            )),
            current_account: Default::default(),
            config: Default::default(),
            handle: Default::default(),
            mcp_handle: Default::default(),
            cache: Default::default(),
            agent_transcriptions: Default::default(),
        };
        let root = app.get_jbox_folder_open_url("", false).await.unwrap();
        assert_eq!(root, "https://pan.sjtu.edu.cn/web/desktop/personalSpace");
        let folder = app
            .get_jbox_folder_open_url(r"\Canvas\2025-2026 春\操作系统\", false)
            .await
            .unwrap();
        let url = Url::parse(&folder).unwrap();
        assert_eq!(url.host_str(), Some("pan.sjtu.edu.cn"));
        assert_eq!(url.path(), "/web/desktop/personalSpace");
        assert_eq!(
            url.query_pairs().collect::<Vec<_>>(),
            vec![("path".into(), "Canvas/2025-2026 春/操作系统".into())]
        );
    }

    #[tokio::test]
    async fn opens_the_nearest_existing_parent_in_personal_space() {
        let path = "Canvas/未同步课程/课件";
        let url = jbox_folder_open_url(path, true, || {
            browse_jbox_directory_with(path, true, |path| async move {
                if path == "Canvas" {
                    Ok(Vec::new())
                } else {
                    Err(AppError::JBoxDirectoryNotFound)
                }
            })
        })
        .await
        .unwrap();
        assert_eq!(url, "https://pan.sjtu.edu.cn/web/desktop/personalSpace?path=Canvas");
    }

    #[tokio::test]
    async fn browses_the_nearest_existing_directory_including_root() {
        for existing in ["docs/slides/today", "docs", ""] {
            let result =
                browse_jbox_directory_with(r"\docs\slides\today\", true, |path| async move {
                    if path == existing {
                        Ok(vec![JBoxEntry {
                            name: "child".into(),
                            ..Default::default()
                        }])
                    } else {
                        Err(AppError::JBoxDirectoryNotFound)
                    }
                })
                .await
                .unwrap();
            assert_eq!(result.requested_path, "docs/slides/today");
            assert_eq!(result.path, existing);
            assert_eq!(result.fell_back, existing != result.requested_path);
            assert_eq!(result.entries[0].name, "child");
        }
    }

    #[tokio::test]
    async fn stops_at_exact_path_or_propagates_auth_failure_during_fallback() {
        let result = browse_jbox_directory_with("docs/missing", false, |path| async move {
            assert_eq!(path, "docs/missing");
            Err(AppError::JBoxDirectoryNotFound)
        })
        .await;
        assert!(matches!(result, Err(AppError::JBoxDirectoryNotFound)));

        let result = browse_jbox_directory_with("docs/missing", true, |path| async move {
            match path.as_str() {
                "docs/missing" => Err(AppError::JBoxDirectoryNotFound),
                "docs" => Err(AppError::JBoxAuthExpired),
                _ => panic!("must stop at the first authentication failure"),
            }
        })
        .await;
        assert!(matches!(result, Err(AppError::JBoxAuthExpired)));
    }
}
