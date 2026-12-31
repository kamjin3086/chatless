"use client";

import { WorkspaceSettings } from "./WorkspaceSettings";
import { FileSystemAuthSettings } from "./FileSystemAuthSettings";
import { ShellAccessSettings } from "./ShellAccessSettings";
import { ScriptExecutionSettings } from "./ScriptExecutionSettings";
import { isAndroidTauri } from "@/lib/utils/runtimePlatform";

export function SecuritySettings() {
  return (
    <>
      <ShellAccessSettings />
      <WorkspaceSettings />
      <FileSystemAuthSettings />
      {/* The embedded runtime exists only in the Android build (#324). */}
      {isAndroidTauri() && <ScriptExecutionSettings />}
    </>
  );
}
