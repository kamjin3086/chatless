---
name: Tidy up what is on the phone
description: >-
  Use when the user asks to sort, rename, group or clean up what they downloaded
  on Android - invoices, screenshots, photos, mixed folders.
version: 1.0.0
tags:
  - android
  - organizing
category: android
---

# Tidy up what is on the phone

"整理一下下载" is a request for a decision, not for a listing. The work is: look at what is
actually there, propose a shape, do it in one pass once the user agrees, and leave them able
to find everything again.

## Look first, in one pass

`android_directory__inventory` with no arguments shows the authorized folders and their
entries; `android_directory__summarize` answers the same question for a folder of hundreds
or thousands of files without filling the chat - counts by kind, size band and month, plus
the largest, newest and oldest entries. Screenshots and downloads usually fall into groups
on their own once you group by kind or month, so summarize before you ask anything: a
question the listing already answers costs the user a round trip.

Photos the user picked in this chat are a different tool: `android_photos__group` groups
exactly the photos they selected, by identical content and screenshot-like names, and
returns handles to talk about them with.

## Propose before you write

Write out the shape in chat before touching anything, in the user's own words, with the
numbers you found:

```
发票/            12 files   (invoice_*, 发票_*; 一月 4, 二月 8)
截图/2026-11/     9 files   (Screenshot_*)
合同/              3 files
不动/             ~40 files (音乐与安装包)
```

Then one question, if there is a real question at all: what counts as "old", whether
installers should be kept, whether a folder they clearly named on purpose stays. Do not ask
for permission to sort by month when they asked you to sort by month, and do not present
five options when one is obvious.

The plan is worth writing down when it is long or the user wants it:
`android_directory__export` puts the listing in Downloads, and
`android_directory__write_file` writes a short note or manifest inside the folder itself.

## Do it in one pass

`android_directory__rename` and `android_directory__move` take the name paths from your
listing. `move` creates destination folders, so the first move of a group makes the folder.
Work group by group, and say where things went when you are done - the path, not "done".

A folder authorized for reading only refuses every change (`FOLDER_IS_READ_ONLY`) - ask the
user to turn writing on for it (附件 → 已授权文件夹 → 开启写入) instead of trying to work
around it. For a large tidy, `script__run` can rename, move, create folders and delete inside
a writable root in one pass; read the `android-scripting` skill first. Deleting is allowed
inside a writable attached root, but only do it as part of the plan the user agreed to:
propose the `不动/` or `_待删除` choice in chat first, then execute the agreed deletions and
report what was removed. Keep a named leftover pile when the user may want to inspect files
before they are gone.

Names should be the ones the user would have chosen. `IMG_20240101_101234.jpg` becomes
`2024-01-01 海边.jpg` only if you can tell what it is; a date you can read off the name is a
fair rename, a guess about the content is not. Keep the original name inside the new one when
you are unsure (`2024-01-01 IMG_20240101.jpg`), because it keeps the file findable by
whatever they remember.

## Finish by checking

List the folders you changed with `android_directory__inventory` (`under` for one of them)
and count what you moved against what the plan said. If the counts differ, say which
group came up short instead of reporting success - a tidy that quietly dropped files is worse
than one that stopped and asked.
