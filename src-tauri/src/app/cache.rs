use std::{
    collections::HashMap,
    future::Future,
    sync::{Arc, Mutex},
    time::{Duration, Instant},
};

use serde::{de::DeserializeOwned, Deserialize, Serialize};

use crate::{
    client::file_parser::ExtractedFile,
    error::{AppError, Result},
    utils::json::parse_json,
};

#[derive(Deserialize, Serialize)]
struct TimedEntry<T> {
    fetched_at: i64,
    value: T,
}

type FileTextEntry = (Instant, Arc<tokio::sync::OnceCell<Arc<ExtractedFile>>>);

#[derive(Debug, Default)]
pub struct Cache {
    generation: std::sync::atomic::AtomicU64,
    inner: Mutex<HashMap<String, String>>,
    file_texts: Mutex<HashMap<String, FileTextEntry>>,
}

impl Cache {
    pub(crate) async fn file_text(
        &self,
        key: String,
        ttl: Duration,
        load: impl Future<Output = Result<ExtractedFile>>,
    ) -> Result<Arc<ExtractedFile>> {
        let cell = {
            let mut entries = self.file_texts.lock().map_err(|_| AppError::MutexError)?;
            entries.retain(|_, (created, _)| created.elapsed() < Duration::from_secs(1800));
            if let Some((_, entry)) = entries
                .get(&key)
                .filter(|(created, _)| created.elapsed() < ttl)
            {
                entry.clone()
            } else {
                if entries.len() >= 32 {
                    if let Some(oldest) = entries
                        .iter()
                        .min_by_key(|(_, (created, _))| *created)
                        .map(|(key, _)| key.clone())
                    {
                        entries.remove(&oldest);
                    }
                }
                let cell = Arc::new(tokio::sync::OnceCell::new());
                entries.insert(key.clone(), (Instant::now(), cell.clone()));
                cell
            }
        };
        let text = cell
            .get_or_try_init(|| async { load.await.map(Arc::new) })
            .await?
            .clone();
        if text.byte_len() > 4 * 1024 * 1024 {
            let mut entries = self.file_texts.lock().map_err(|_| AppError::MutexError)?;
            if entries
                .get(&key)
                .is_some_and(|(_, cached)| Arc::ptr_eq(cached, &cell))
            {
                entries.remove(&key);
            }
        }
        Ok(text)
    }
    pub fn get<V>(&self, key: &str) -> Result<Option<V>>
    where
        V: DeserializeOwned + Serialize,
    {
        let cache = self.inner.lock().map_err(|_| AppError::MutexError)?;
        let value = cache.get(key);
        match value {
            Some(v) => {
                let value = parse_json(v.as_bytes())?;
                Ok(Some(value))
            }
            None => Ok(None),
        }
    }

    pub fn set<K, V>(&self, key: K, value: V) -> Result<()>
    where
        K: Into<String>,
        V: Serialize,
    {
        let mut cache = self.inner.lock().map_err(|_| AppError::MutexError)?;
        let value = serde_json::to_string(&value)?;
        cache.insert(key.into(), value);
        Ok(())
    }

    pub fn get_recent<V>(&self, key: &str, seconds: i64) -> Result<Option<V>>
    where
        V: DeserializeOwned + Serialize,
    {
        let entry: Option<TimedEntry<V>> = self.get(key)?;
        Ok(entry
            .filter(|entry| {
                (0..seconds).contains(&(chrono::Utc::now().timestamp() - entry.fetched_at))
            })
            .map(|entry| entry.value))
    }

    pub fn set_recent<V: Serialize>(&self, key: &str, value: V) -> Result<()> {
        self.set(
            key,
            TimedEntry {
                fetched_at: chrono::Utc::now().timestamp(),
                value,
            },
        )
    }

    pub fn generation(&self) -> u64 {
        self.generation.load(std::sync::atomic::Ordering::Acquire)
    }

    // Reject a late response if a submission or a context change invalidated it.
    pub fn set_recent_if_current<V: Serialize>(&self, generation: u64, key: &str, value: V) -> Result<()> {
        let mut cache = self.inner.lock().map_err(|_| AppError::MutexError)?;
        if generation == self.generation() {
            let entry = TimedEntry { fetched_at: chrono::Utc::now().timestamp(), value };
            cache.insert(key.into(), serde_json::to_string(&entry)?);
        }
        Ok(())
    }

    pub fn remove_matching(&self, should_remove: impl Fn(&str) -> bool) -> Result<()> {
        let mut cache = self.inner.lock().map_err(|_| AppError::MutexError)?;
        self.generation.fetch_add(1, std::sync::atomic::Ordering::Release);
        cache.retain(|key, _| !should_remove(key));
        Ok(())
    }

    pub fn clear(&self) -> Result<()> {
        let mut cache = self.inner.lock().map_err(|_| AppError::MutexError)?;
        self.generation.fetch_add(1, std::sync::atomic::Ordering::Release);
        cache.clear();
        self.file_texts
            .lock()
            .map_err(|_| AppError::MutexError)?
            .clear();
        Ok(())
    }

    #[allow(dead_code)]
    pub fn remove<V>(&self, key: &str) -> Result<Option<V>>
    where
        V: DeserializeOwned + Serialize,
    {
        let mut cache = self.inner.lock().map_err(|_| AppError::MutexError)?;

        let value = cache.get(key);
        match value {
            Some(v) => {
                let value = parse_json(v.as_bytes())?;
                cache.remove(key);
                Ok(Some(value))
            }
            None => Ok(None),
        }
    }
}

mod tests {
    use super::*;
    use serde::Deserialize;

    #[tokio::test]
    async fn extracted_file_cache_shares_concurrent_reads_and_clears() -> Result<()> {
        let cache = Cache::default();
        let loads = std::sync::atomic::AtomicUsize::new(0);
        let read = || {
            cache.file_text("file-version".into(), Duration::from_secs(60), async {
                loads.fetch_add(1, std::sync::atomic::Ordering::Relaxed);
                tokio::task::yield_now().await;
                Ok(ExtractedFile::Pages(vec![
                    "example".into(),
                    "second".into(),
                ]))
            })
        };
        let (a, b) = tokio::join!(read(), read());
        let a = a?;
        assert!(Arc::ptr_eq(&a, &b?));
        assert_eq!(a.text(Some(2), Some(2))?, "## 第 2 页\nsecond");
        assert_eq!(loads.load(std::sync::atomic::Ordering::Relaxed), 1);
        cache.clear()?;
        assert!(!Arc::ptr_eq(&a, &read().await?));
        assert_eq!(loads.load(std::sync::atomic::Ordering::Relaxed), 2);
        Ok(())
    }

    #[derive(Debug, Serialize, Deserialize, Clone, PartialEq)]
    #[allow(dead_code)] // only for test
    struct Person {
        age: usize,
        gender: String,
        name: String,
    }

    #[derive(Serialize, Deserialize)]
    #[allow(dead_code)] // only for test
    struct Pet {
        name: String,
        owner: String,
    }

    #[test]
    fn recent_entries_expire_and_selective_invalidation_preserves_other_data() -> Result<()> {
        let cache = Cache::default();
        let now = chrono::Utc::now().timestamp();
        cache.set_recent("calendar_events:current", vec![1])?;
        cache.set_recent("course_colors", "blue")?;
        cache.set(
            "calendar_events:stale",
            TimedEntry {
                fetched_at: now - 121,
                value: vec![2],
            },
        )?;
        cache.set(
            "calendar_events:future",
            TimedEntry {
                fetched_at: now + 120,
                value: vec![3],
            },
        )?;
        assert_eq!(
            cache.get_recent::<Vec<i32>>("calendar_events:current", 120)?,
            Some(vec![1])
        );
        assert_eq!(
            cache.get_recent::<Vec<i32>>("calendar_events:stale", 120)?,
            None
        );
        assert_eq!(
            cache.get_recent::<Vec<i32>>("calendar_events:future", 120)?,
            None
        );
        assert_eq!(cache.get_recent::<Vec<i32>>("missing", 120)?, None);
        cache.remove_matching(|key| key.starts_with("calendar_events:"))?;
        assert_eq!(
            cache.get_recent::<Vec<i32>>("calendar_events:current", 120)?,
            None
        );
        assert_eq!(
            cache.get_recent::<String>("course_colors", 120)?.as_deref(),
            Some("blue")
        );
        Ok(())
    }

    #[test]
    fn test_cache() -> Result<()> {
        const PERSON_CACHE_KEY: &str = "person_cache_key";
        let test_person = Person {
            age: 25,
            gender: "male".to_owned(),
            name: "Alice".to_owned(),
        };

        let cache = Cache::default();

        // person is not set yet
        let mut person: Option<Person> = cache.get(PERSON_CACHE_KEY)?;
        assert!(person.is_none());
        // set person
        cache.set(PERSON_CACHE_KEY, test_person.clone()).unwrap();
        // person is now set
        person = cache.get(PERSON_CACHE_KEY)?;
        assert!(person.is_some());
        assert_eq!(test_person, person.unwrap());

        // try to get person as a pet, will fail
        let result: Result<Option<Pet>> = cache.get(PERSON_CACHE_KEY);
        assert!(result.is_err());
        Ok(())
    }
}

#[test]
fn stale_reads_cannot_repopulate_an_invalidated_calendar() {
    let cache = Cache::default();
    let first = cache.generation();
    cache.remove_matching(|_| true).unwrap();
    let second = cache.generation();
    cache.set_recent_if_current(second, "event", 2).unwrap();
    cache.set_recent_if_current(first, "event", 1).unwrap();
    assert_eq!(cache.get_recent::<i32>("event", 60).unwrap(), Some(2));
    cache.clear().unwrap();
    cache.set_recent_if_current(second, "event", 2).unwrap();
    assert!(cache.get_recent::<i32>("event", 60).unwrap().is_none());
}
