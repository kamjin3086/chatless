---
name: Work with files on the phone
description: >-
  Use for a folder, document or photo batch the user attached on Android:
  listing, reading, counting, exporting, reading and writing text.
version: 1.0.0
tags:
  - android
  - files
category: android
---

# Work with files on the phone

The folder tools see only what the user handed over. A folder arrives when they pick it in
the attachment menu; until then it does not exist for you, and no path you invent will find
it. Names are what you work with: each authorized folder has a name the user chose, and
inside it entries are addressed by name path (`报告/三月.md`), never by a file-system path,
URI or drive letter.

## Find before you name

Call `android_directory__inventory` with no arguments first when you do not know what is
here. It lists every authorized folder with its entries, nested folders included, and every
entry carries its `path` under the scanned folder and the `parentHandle` of the folder
holding it, so the direct children of a folder are the entries whose `parentHandle` is
that folder's `handle`.

To look inside one subfolder, pass `under` with the name path from that listing (`合同/2024`)
or a folder handle from an earlier result. A name that matches nothing answers with the
subfolders that do exist - use one of those rather than guessing another spelling. A wrong
`root` answers the same way with the folders that are authorized.

A scan that used `under` answers with that same `under`, and every path in the answer is
relative to that folder, not to the top of it: to read, rename or move `Alpha/2024` from a
scan of `Projects`, pass `Projects/Alpha/2024`. If you scanned by handle, look up the full
name path before acting; never prefix a path with a handle.

Filters (`nameContains`, `mimeType`, size and date bounds) are applied while the folder is
walked, so they work on folders of any size.

## Coverage: a page is not a folder

Every listing says how much of the question it answered. When `totals.stopped` is set, the
walk hit its entry limit and what you hold is a sample, not the folder - say so if you
answer from it, and walk subfolders one at a time (`under`) instead of re-listing the whole
folder hoping it fits.

Aggregate questions - "what kinds of files are in here", "what is taking the space", "what
did I download recently" - belong to `android_directory__summarize`. It walks the whole
folder and returns counts by kind, size band or month plus the largest, newest and oldest
entries. Do not answer a whole-folder question by paging through entries, and do not raise
`limit` to force a folder whole.

When the user wants a list as a document, or the listing is too long to read on a phone
screen, call `android_directory__export`: it writes the matching files out as a file in the
phone's Downloads folder (Markdown, CSV or text) and tells you the name. Say that name
afterwards. Never retype hundreds of names into your reply to imitate it.

## Reading and writing text

`android_directory__read_file` returns a window of one file plus `nextOffset`; continue with
that offset rather than guessing where the file continues. Text only - Markdown, txt, csv,
json, code. A photo or a Word file answers `NOT_TEXT`: their names, sizes and dates come
from `inventory`, and their contents do not.

`android_directory__write_file` creates a file, replaces one or appends, and creates any
folders along the way, so "save the weekly note into 笔记/2026" is one call.

- Default mode is `create`, which fails with `EXISTS` rather than touching what is there.
  Something the user made is theirs: ask before replacing it, then call with `overwrite`, or
  add with `append`.
- Long content goes in across several `append` calls, not one enormous one.
- Say the path you wrote to afterwards, so the user can find the file.
- `FOLDER_IS_READ_ONLY` means the folder was authorized for reading only. Ask the user to
  turn writing on (附件 → 已授权文件夹 → 开启写入); until then nothing can be written there.

`android_directory__rename` and `android_directory__move` work on the same name paths and
need the write grant too. `rename` takes a bare new name; `move` takes a destination folder
and creates missing folders. `move`'s `to` is a folder path from the top of the authorized
folder, never from the source parent. `""` or omitted means the root itself. For a file at
`Projects/notes.txt`, use `Projects/Beta` for its sibling folder or `./Beta` for the Beta
folder directly under the root. Report the final `to` from the receipt. `EXISTS` on either means
something already sits at that name - ask rather than replacing silently.

## Scripts for transformations

For calculations, parsing or changing many files at once, `script__run` can do the work in one JavaScript snippet over the same authorized folders. Read the `android-scripting` skill first for the `files` API, limits and error codes; use the direct directory tools above when a simple listing or edit is easier for the user to review.

## When a call fails

The message names the next step, and the codes mean what they say: `INVALID_ROOT` and
`INVALID_UNDER` are parameter shape (a name, not a path); `INVALID_TO` and `AMBIGUOUS_TO`
are the move destination - a folder path from the top of the folder, never a bare name
beside a nested file; `ROOT_NOT_FOUND` and `SUBFOLDER_NOT_FOUND` come with the names that
do exist; `INVALID_PATH`, `NO_SUCH_FILE`, `NOT_A_FILE` and `IS_A_FOLDER` mean the name
path is wrong, usually one level off - check one level with `inventory` rather than
retrying the same guess; `ROOT_REQUIRED` means several folders are authorized and you
must pick one; `DIRECTORY_NOT_SELECTED` and `DIRECTORY_ACCESS_LOST` are the user's to
fix, by attaching or reselecting the folder.

Never invent a path. Never retry a call that just failed with the same arguments. If the
folder you need is not here, say which folder you need and ask the user to attach it.
