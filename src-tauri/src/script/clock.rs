//! Device clock snapshot behind `clock.now()` (ADR-0007).
//!
//! The runtime has no shell, so the only clock the script sees is this struct:
//! UTC fields, local fields, the local offset and the device time zone name.
//! Everything is derived from one `SystemTime` read so the fields can never
//! disagree with each other.

use serde::Serialize;

#[derive(Clone, Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ClockSnapshot {
  pub unix_ms: i64,
  pub iso_utc: String,
  pub iso_local: String,
  pub utc_offset_minutes: i16,
  pub weekday: &'static str,
  pub time_zone: String,
  pub year: i32,
  pub month: u8,
  pub day: u8,
  pub hour: u8,
  pub minute: u8,
  pub second: u8,
}

/// Reads the device clock once. Falls back to UTC when the platform refuses to
/// name a local offset (some containers and CI machines): the snapshot stays
/// internally consistent either way.
pub fn now() -> ClockSnapshot {
  let utc = time::OffsetDateTime::now_utc();
  let offset = time::UtcOffset::current_local_offset()
    .unwrap_or(time::UtcOffset::UTC);
  let local = utc.to_offset(offset);
  let unix_ms = utc
    .unix_timestamp_nanos()
    .div_euclid(1_000_000)
    .try_into()
    .unwrap_or(0);
  ClockSnapshot {
    unix_ms,
    iso_utc: format_iso(&utc, "Z"),
    iso_local: format_iso(&local, &offset_suffix(offset)),
    utc_offset_minutes: offset.whole_minutes(),
    weekday: weekday_name(local.weekday()),
    time_zone: detect_time_zone(offset),
    year: local.year(),
    month: local.month() as u8,
    day: local.day(),
    hour: local.hour(),
    minute: local.minute(),
    second: local.second(),
  }
}

fn format_iso(dt: &time::OffsetDateTime, suffix: &str) -> String {
  format!(
    "{:04}-{:02}-{:02}T{:02}:{:02}:{:02}{}",
    dt.year(),
    u8::from(dt.month()),
    dt.day(),
    dt.hour(),
    dt.minute(),
    dt.second(),
    suffix
  )
}

fn offset_suffix(offset: time::UtcOffset) -> String {
  let minutes = offset.whole_minutes();
  if minutes == 0 {
    return "+00:00".to_string();
  }
  let sign = if minutes < 0 { '-' } else { '+' };
  let magnitude = minutes.unsigned_abs();
  format!("{sign}{:02}:{:02}", magnitude / 60, magnitude % 60)
}

fn weekday_name(day: time::Weekday) -> &'static str {
  match day {
    time::Weekday::Monday => "Monday",
    time::Weekday::Tuesday => "Tuesday",
    time::Weekday::Wednesday => "Wednesday",
    time::Weekday::Thursday => "Thursday",
    time::Weekday::Friday => "Friday",
    time::Weekday::Saturday => "Saturday",
    time::Weekday::Sunday => "Sunday",
  }
}

/// The IANA zone Android reports, or a `UTC±HH:MM` fallback derived from the
/// offset the C library actually used.
#[cfg(target_os = "android")]
fn detect_time_zone(offset: time::UtcOffset) -> String {
  unsafe {
    let mut buf = [0u8; 64];
    let len = libc::__system_property_get(
      c"persist.sys.timezone".as_ptr().cast::<u8>(),
      buf.as_mut_ptr().cast::<u8>(),
    );
    if len > 0 {
      let end = buf.iter().position(|b| *b == 0).unwrap_or(buf.len());
      let name = String::from_utf8_lossy(&buf[..end]);
      // IANA names carry a '/'; anything else is not a zone we can show.
      if name.contains('/') {
        return name.into_owned();
      }
    }
  }
  offset_fallback(offset)
}

#[cfg(not(target_os = "android"))]
fn detect_time_zone(offset: time::UtcOffset) -> String {
  if let Ok(tz) = std::env::var("TZ") {
    if tz.contains('/') {
      return tz;
    }
  }
  offset_fallback(offset)
}

fn offset_fallback(offset: time::UtcOffset) -> String {
  if offset.whole_minutes() == 0 {
    "UTC".to_string()
  } else {
    format!("UTC{}", offset_suffix(offset))
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn snapshot_is_internally_consistent() {
    let snap = now();
    assert!(snap.unix_ms > 1_700_000_000_000, "unix_ms was {}", snap.unix_ms);
    assert_eq!(snap.iso_utc.len(), 20, "iso_utc was {}", snap.iso_utc);
    assert!(snap.iso_utc.ends_with('Z'));
    assert_eq!(snap.iso_local.len(), 25, "iso_local was {}", snap.iso_local);
    assert!(["Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"]
      .contains(&snap.weekday));
    assert!(!snap.time_zone.is_empty());
    // Local fields differ from UTC exactly by the reported offset.
    let utc = time::OffsetDateTime::from_unix_timestamp(snap.unix_ms / 1000)
      .expect("valid timestamp");
    assert_eq!(
      utc.to_offset(time::UtcOffset::from_whole_seconds(
        i32::from(snap.utc_offset_minutes) * 60
      ).expect("valid offset")).hour() as i16,
      snap.hour as i16,
      "local hour must match the reported offset"
    );
  }
}