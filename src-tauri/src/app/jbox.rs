use super::App;
use crate::{
    error::{AppError, Result},
    model::{Account, JBoxEntry, JBoxLoginInfo},
};
use std::future::Future;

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
        let (account, info, _) = self.jbox_session(expected).await?;
        if !info.access_token.is_empty() {
            let attempt = operation(info.clone()).await;
            if !matches!(attempt, Err(AppError::JBoxAuthExpired)) {
                return attempt;
            }
        }
        let account_name = serde_json::to_value(account)?;
        let refreshed = {
            let _login = LOGIN.lock().await;
            let (_, current, _) = self.jbox_session(account_name.as_str()).await?;
            if current.access_token.is_empty() || current == info {
                self.refresh_jbox_login(account_name.as_str()).await?
            } else {
                current
            }
        };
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
