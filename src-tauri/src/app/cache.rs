use std::{collections::HashMap, sync::Mutex};

use serde::{de::DeserializeOwned, Deserialize, Serialize};

use crate::{
    error::{AppError, Result},
    utils::json::parse_json,
};

#[derive(Deserialize, Serialize)]
struct TimedEntry<T> {
    fetched_at: i64,
    value: T,
}

#[derive(Debug, Default)]
pub struct Cache {
    inner: Mutex<HashMap<String, String>>,
}

impl Cache {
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

    pub fn remove_matching(&self, should_remove: impl Fn(&str) -> bool) -> Result<()> {
        let mut cache = self.inner.lock().map_err(|_| AppError::MutexError)?;
        cache.retain(|key, _| !should_remove(key));
        Ok(())
    }

    pub fn clear(&self) -> Result<()> {
        let mut cache = self.inner.lock().map_err(|_| AppError::MutexError)?;
        cache.clear();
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
