import type { McpTool } from '@/lib/mcp/McpClient';

export const ANDROID_DIRECTORY_SERVER = 'android_directory';

/**
 * The questions a person actually asks about a folder: what is in here, what kinds of things are
 * in here, and can you put the list somewhere I can open. Three tools, because each one has a
 * different cost, and a model that knows the cost stops pulling five thousand rows into a reply.
 */
const FILTERS = {
  root: {
    type: 'string',
    maxLength: 120,
    description:
      "An authorized folder's name, from a previous result or said by the user - not a path, and not empty. A name matching nothing answers with the folders that are authorized. Omit to read all of them.",
  },
  under: {
    type: 'string',
    maxLength: 240,
    description:
      'A subfolder as a name path ("合同/2024") or a folder handle from an earlier result. A name matching nothing answers with the subfolders that exist. Omit for the folder itself.',
  },
  nameContains: {
    type: 'string',
    maxLength: 120,
    description: 'Case-insensitive part of a file or folder name.',
  },
  mimeType: {
    type: 'string',
    description:
      'Exact file MIME type (image/png) or top-level prefix (image/).',
  },
  minBytes: {
    type: 'integer',
    minimum: 0,
    description: 'Minimum file size in bytes (inclusive).',
  },
  maxBytes: {
    type: 'integer',
    minimum: 0,
    description: 'Maximum file size in bytes (inclusive).',
  },
  modifiedFrom: {
    type: 'integer',
    minimum: 0,
    description: 'Earliest modified time, Unix milliseconds (inclusive).',
  },
  modifiedBefore: {
    type: 'integer',
    minimum: 0,
    description: 'Latest modified time, Unix milliseconds (exclusive).',
  },
} as const;

const GROUP_BY = {
  type: 'string',
  enum: ['type', 'size', 'date'],
  description:
    'Group files by kind (MIME type or extension), size band, or UTC month.',
} as const;

export const ANDROID_DIRECTORY_INVENTORY: McpTool = {
  name: 'inventory',
  description:
    'Read metadata only - names, paths, types, sizes and dates - of the folders the user authorized, nested folders included; every entry carries its `path` under its folder. Omit `root` and `under` to read every authorized folder. Filters apply while the folder is walked, not after. The answer says how much it covered: `totals.stopped` means the walk hit its entry limit, so the page is a sample of the folder rather than the folder. `DIRECTORY_NOT_SELECTED` means nothing is authorized; `ROOT_NOT_FOUND` and `SUBFOLDER_NOT_FOUND` come back with the names that do exist.',
  input_schema: {
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ...FILTERS,
        groupBy: GROUP_BY,
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 1000,
          description: 'How many matching entries to return, default 200.',
        },
        offset: {
          type: 'integer',
          minimum: 0,
          description:
            'Skip this many matching entries, for the next page of the same filters.',
        },
      },
      required: [],
    },
  },
};

export const ANDROID_DIRECTORY_SUMMARIZE: McpTool = {
  name: 'summarize',
  description:
    'Count a whole folder instead of listing it: totals, counts by kind / size band / month, and the largest, newest and oldest entries with their paths. It walks the whole folder, so the counts are not a page.',
  input_schema: {
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ...FILTERS,
        groupBy: {
          ...GROUP_BY,
          description:
            'How to group the counts: by kind (default), size band, or UTC month.',
        },
      },
      required: [],
    },
  },
};

export const ANDROID_DIRECTORY_EXPORT: McpTool = {
  name: 'export',
  description:
    "Write a listing of the matching files into the phone's shared Downloads folder (Markdown, CSV or plain text) and return the file name it saved. `EXPORT_FAILED` means the phone refused the write.",
  input_schema: {
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        ...FILTERS,
        title: {
          type: 'string',
          maxLength: 60,
          description:
            'File title, used as the file name and the heading. Default: 文件清单.',
        },
        format: {
          type: 'string',
          enum: ['md', 'csv', 'txt'],
          description:
            'File format: Markdown table (default), CSV for spreadsheets, or plain text.',
        },
        columns: {
          type: 'string',
          description:
            'Comma separated columns from path, name, size, date, type. Default: path,size,date.',
        },
      },
      required: [],
    },
  },
};

export const ANDROID_DIRECTORY_READ_FILE: McpTool = {
  name: 'read_file',
  description:
    'Read the text of one file inside an authorized folder, by name path ("笔记/2026-11 周记.md") - this is how you see what a file says, as opposed to what it is called. Returns a window of the file with `nextOffset` for the rest; continue with that offset. Text files only (Markdown, txt, csv, json, code): a photo or a Word file answers `NOT_TEXT`, a folder answers `IS_A_FOLDER`.',
  input_schema: {
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        root: {
          type: 'string',
          maxLength: 120,
          description:
            'Authorized folder holding the file. Omit when one folder is authorized.',
        },
        under: {
          type: 'string',
          maxLength: 240,
          description:
            'Name path of the file inside the folder, folders included, e.g. "报告/三月.md". Take names from a previous listing.',
        },
        offset: {
          type: 'integer',
          minimum: 0,
          description:
            'Bytes to skip; use the `nextOffset` of the previous answer to continue a long file.',
        },
        limit: {
          type: 'integer',
          minimum: 1,
          maximum: 40000,
          description: 'Bytes to read, default 8000.',
        },
      },
      required: ['under'],
    },
  },
};

export const ANDROID_DIRECTORY_WRITE_FILE: McpTool = {
  name: 'write_file',
  description:
    'Write a text file inside an authorized folder: create (default; fails with `EXISTS` when the file is already there), overwrite to replace it, or append to add to the end. Folders along the way are created. Text rather than binary, and one call holds a bounded amount, so long content goes in as several appends. Writing needs the folder authorized for writing - `FOLDER_IS_READ_ONLY` means asking the user to turn that on.',
  input_schema: {
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        root: {
          type: 'string',
          maxLength: 120,
          description:
            'Authorized folder to write into. Omit when one folder is authorized.',
        },
        under: {
          type: 'string',
          maxLength: 240,
          description:
            'Name path of the file to write, folders included, e.g. "笔记/2026-11 周记.md".',
        },
        content: {
          type: 'string',
          description: 'The file content, as text.',
        },
        mode: {
          type: 'string',
          enum: ['create', 'overwrite', 'append'],
          description:
            'create (default) fails if the file exists; overwrite replaces it; append adds to the end. Default: create.',
        },
      },
      required: ['under', 'content'],
    },
  },
};

export const ANDROID_DIRECTORY_RENAME: McpTool = {
  name: 'rename',
  description:
    'Rename a file or a folder inside an authorized folder, by the name path a listing shows. `name` is the new name alone - use android_directory__move to change the folder instead. `EXISTS` means the new name is taken, and a folder authorized read-only refuses the change.',
  input_schema: {
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        root: {
          type: 'string',
          maxLength: 120,
          description:
            'Authorized folder holding it. Omit when one folder is authorized.',
        },
        under: {
          type: 'string',
          maxLength: 240,
          description: 'Name path of the file or folder to rename.',
        },
        name: {
          type: 'string',
          maxLength: 120,
          description:
            'The new name alone, without a path - use android_directory__move to change the folder.',
        },
      },
      required: ['under', 'name'],
    },
  },
};

export const ANDROID_DIRECTORY_MOVE: McpTool = {
  name: 'move',
  description:
    'Move a file or folder into another folder inside the same authorized folder; missing destination folders are created. Same write grant as a rename, so a read-only folder refuses it.',
  input_schema: {
    schema: {
      type: 'object',
      additionalProperties: false,
      properties: {
        root: {
          type: 'string',
          maxLength: 120,
          description:
            'Authorized folder holding it. Omit when one folder is authorized.',
        },
        under: {
          type: 'string',
          maxLength: 240,
          description: 'Name path of the file or folder to move.',
        },
        to: {
          type: 'string',
          maxLength: 240,
          description:
            'Destination folder as a name path from the top of the authorized folder ("" or omitted = the top), e.g. "报告/2026"; "./报告" selects 报告 directly under the root. A bare name from a nested file is refused: give the full path.',
        },
      },
      required: ['under'],
    },
  },
};

export const ANDROID_DIRECTORY_TOOLS: McpTool[] = [
  ANDROID_DIRECTORY_INVENTORY,
  ANDROID_DIRECTORY_SUMMARIZE,
  ANDROID_DIRECTORY_EXPORT,
  ANDROID_DIRECTORY_READ_FILE,
  ANDROID_DIRECTORY_WRITE_FILE,
  ANDROID_DIRECTORY_RENAME,
  ANDROID_DIRECTORY_MOVE,
];

/** Kept as the single shape for callers that only ever meant the listing tool. */
export const ANDROID_DIRECTORY_TOOL: McpTool = ANDROID_DIRECTORY_INVENTORY;

const NAMES = new Set(ANDROID_DIRECTORY_TOOLS.map((tool) => tool.name));

export function isAndroidDirectoryTool(server: string, tool: string): boolean {
  return (
    server.trim().toLowerCase() === ANDROID_DIRECTORY_SERVER &&
    NAMES.has(tool.trim().toLowerCase())
  );
}
