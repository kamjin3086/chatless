//! Install-kind detection for the in-app updater on Linux.
//!
//! The update manifest serves `.deb` under `linux-<arch>` (see
//! scripts/updater.mjs), so on Linux only a deb installation on a dpkg system
//! can update in-app: tauri-plugin-updater runs `dpkg -i` on the artifact
//! (`is_deb_package` in the plugin: /usr prefix + dpkg database + apt
//! directory + dpkg tracking the binary).
//!
//! Everything else is guided to a manual update by the frontend
//! (`get_update_install_info`):
//!
//! - RPM installs: the plugin has no RPM path; its AppImage path only yields
//!   EACCES on the root-owned /usr binary.
//! - AppImage installs: the plugin's AppImage path writes the downloaded
//!   bytes over the AppImage file, and the manifest serves .deb — letting an
//!   AppImage install reach downloadAndInstall would corrupt it. AppImage
//!   auto-update is deliberately not pursued for now; if it ever is, serve
//!   `.AppImage.tar.gz` under the arch key and flip `can_install_in_app`.
//! - Tarballs / unusual prefixes: same story as RPM.

use serde::Serialize;
use std::path::Path;
use std::process::Command;

/// How the currently running app was installed.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum UpdateInstallKind {
  /// Non-Linux (Windows/macOS): the updater works per-platform as usual.
  System,
  /// AppImage: manual update only — the manifest serves .deb, which would
  /// corrupt the AppImage file if installed through the plugin.
  AppImage,
  /// deb install on a dpkg system: in-app update works (plugin runs `dpkg -i`).
  Deb,
  /// RPM install: no in-app update; guide the user to a manual update.
  Rpm,
  /// Anything else (tarball, unusual prefix): no in-app update.
  Other,
}

impl UpdateInstallKind {
  pub fn as_str(self) -> &'static str {
    match self {
      Self::System => "system",
      Self::AppImage => "appimage",
      Self::Deb => "deb",
      Self::Rpm => "rpm",
      Self::Other => "other",
    }
  }

  /// Whether the updater plugin can run `downloadAndInstall` for this kind.
  /// Only deb installations on a dpkg system match: the manifest's Linux
  /// entries serve .deb, which no other install shape can consume safely.
  pub fn can_install_in_app(self) -> bool {
    matches!(self, Self::System | Self::Deb)
  }
}

/// Payload of the `get_update_install_info` command.
#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct UpdateInstallInfo {
  pub kind: &'static str,
  pub can_install_in_app: bool,
}

/// Pure decision table; `detect_update_install_kind` gathers the IO facts.
///
/// The deb shape mirrors the plugin's own `is_deb_package`: `/usr` prefix +
/// dpkg database + apt directory + dpkg tracking the binary, all four.
pub fn classify_update_install(
  os: &str,
  appimage_set: bool,
  exe: &str,
  dpkg_db: bool,
  apt_dir: bool,
  dpkg_tracks: bool,
  rpm_tracks: bool,
) -> UpdateInstallKind {
  if os != "linux" {
    return UpdateInstallKind::System;
  }
  if appimage_set {
    return UpdateInstallKind::AppImage;
  }
  if exe.starts_with("/usr") && dpkg_db && apt_dir && dpkg_tracks {
    return UpdateInstallKind::Deb;
  }
  if rpm_tracks {
    return UpdateInstallKind::Rpm;
  }
  UpdateInstallKind::Other
}

/// True when the given package manager reports it tracks `exe` (`dpkg -S` / `rpm -qf`).
fn package_tracks(exe: &Path, manager: &str, flag: &str) -> bool {
  Command::new(manager)
    .arg(flag)
    .arg(exe)
    .output()
    .map(|out| out.status.success())
    .unwrap_or(false)
}

/// Detect how the running app was installed. Spawns at most two short
/// subprocesses (`dpkg -S`, `rpm -qf`) on Linux.
pub fn detect_update_install_kind() -> UpdateInstallKind {
  let exe = std::env::current_exe().unwrap_or_default();
  classify_update_install(
    std::env::consts::OS,
    std::env::var_os("APPIMAGE").is_some(),
    &exe.to_string_lossy(),
    Path::new("/var/lib/dpkg").exists(),
    Path::new("/etc/apt").exists(),
    package_tracks(&exe, "dpkg", "-S"),
    package_tracks(&exe, "rpm", "-qf"),
  )
}

/// Frontend command: can this installation update in-app, and how was it installed?
#[tauri::command]
pub fn get_update_install_info() -> UpdateInstallInfo {
  let kind = detect_update_install_kind();
  UpdateInstallInfo {
    kind: kind.as_str(),
    can_install_in_app: kind.can_install_in_app(),
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn non_linux_installs_are_system() {
    for os in ["windows", "macos", "ios", "android"] {
      assert_eq!(
        classify_update_install(os, true, "/usr/bin/chatless", true, true, true, true),
        UpdateInstallKind::System,
        "os={os}"
      );
    }
  }

  #[test]
  fn appimage_env_wins_over_package_tracking() {
    assert_eq!(
      classify_update_install("linux", true, "/usr/bin/chatless", true, true, true, true),
      UpdateInstallKind::AppImage
    );
  }

  #[test]
  fn deb_requires_all_four_facts() {
    assert_eq!(
      classify_update_install("linux", false, "/usr/bin/chatless", true, true, true, false),
      UpdateInstallKind::Deb
    );
    // Missing apt dir: an RPM-family system that still carries a stray dpkg db.
    assert_eq!(
      classify_update_install("linux", false, "/usr/bin/chatless", true, false, true, true),
      UpdateInstallKind::Rpm
    );
    // Binary outside /usr.
    assert_eq!(
      classify_update_install(
        "linux",
        false,
        "/opt/chatless/chatless",
        true,
        true,
        true,
        false
      ),
      UpdateInstallKind::Other
    );
    // dpkg does not track the binary.
    assert_eq!(
      classify_update_install(
        "linux",
        false,
        "/usr/bin/chatless",
        true,
        true,
        false,
        false
      ),
      UpdateInstallKind::Other
    );
  }

  #[test]
  fn rpm_and_other_fall_through() {
    assert_eq!(
      classify_update_install(
        "linux",
        false,
        "/usr/bin/chatless",
        false,
        false,
        false,
        true
      ),
      UpdateInstallKind::Rpm
    );
    assert_eq!(
      classify_update_install(
        "linux",
        false,
        "/home/u/Chatless-0.9.1/chatless",
        false,
        false,
        false,
        false
      ),
      UpdateInstallKind::Other
    );
  }

  #[test]
  fn in_app_capability_matrix() {
    assert!(UpdateInstallKind::System.can_install_in_app());
    assert!(UpdateInstallKind::Deb.can_install_in_app());
    // The manifest serves .deb: an AppImage install would have its AppImage
    // file overwritten with .deb bytes, so it is gated to manual update.
    assert!(!UpdateInstallKind::AppImage.can_install_in_app());
    assert!(!UpdateInstallKind::Rpm.can_install_in_app());
    assert!(!UpdateInstallKind::Other.can_install_in_app());
  }
}
