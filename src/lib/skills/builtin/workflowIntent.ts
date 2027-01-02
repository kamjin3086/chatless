/**
 * High-confidence intent matching for built-in workflows.
 *
 * Pure string matching only: no tool execution, agent calls, or registry
 * access. The caller filters the returned ids by platform, availability and
 * explicit requests, and handles everything this matcher declines.
 *
 * Deliberately conservative: negations, explanations, history, quoted or
 * code mentions, translation and plain coding without execution match
 * nothing, as do ambiguous requests.
 */

/** Ids in `builtin/sources.ts` order. */
const INTENT_ORDER = [
  'android-file-work',
  'android-organizing',
  'android-scripting',
  'chatless-desktop-git',
  'chatless-desktop-shell',
] as const;

type WorkflowIntentId = (typeof INTENT_ORDER)[number];

/** Remove fenced code, inline code and quoted spans so mentions do not match. */
function unquote(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`[^`\n]*`/g, ' ')
    .replace(/"[^"\n]*"/g, ' ')
    .replace(/[“「][^”」\n]*[”」]/g, ' ')
    .replace(/‘[^’\n]*’/g, ' ')
    .replace(/(?:^|\s)'[^'\n]*'/g, ' ');
}

const VETOES = [
  // Negations.
  /\b(?:don'?t|do not|never|no need|please don'?t)\b/i,
  /(?:不用|不要|别|不需要|请勿|没有必要|取消|停止)/,
  // Explanations and history.
  /\b(?:why|explain|explanation|how do|how to|what is|what are|last time|previously)\b/i,
  /(?:解释|为什么|上次|之前|历史|怎么|怎么做|讲讲|介绍|原理)/,
  // Translation of the request itself.
  /\b(?:translate|translation)\b/i,
  /翻译/,
];

const DRAFT = [
  /\b(?:write|create|draft|design)\b[^.]{0,30}?\b(?:code|function|program|script)\b/i,
  /(?:写|编写)[^.]{0,12}(?:代码|函数|程序|脚本)/,
];

const SCRIPTING = [
  /\b(?:run|execute|exec|calculate|compute|convert)\b[^.]{0,40}?\b(?:javascript|js|script)\b/i,
  /\b(?:javascript|js|script)\b[^.]{0,40}?\b(?:run|execute|exec|calculate|compute|convert)\b/i,
  /(?:运行|执行|算|跑).{0,10}(?:脚本|\b(?:javascript|js)\b)/i,
  /(?:脚本|\b(?:javascript|js)\b).{0,10}(?:运行|执行|算|跑)/i,
];

const ORGANIZING = [
  /\b(?:organize|organise|tidy|clean up|sort|group|rearrange|rename)\b[^.]{0,40}?\b(?:files?|downloads?|screenshots?|photos?|folders?|documents?)\b/i,
  /\b(?:files?|downloads?|screenshots?|photos?|folders?|documents?)\b[^.]{0,40}?\b(?:organize|organise|tidy|clean up|sort|group|rearrange|rename)\b/i,
  /(?:整理|归类|分类|清理|排序|重命名|分组).{0,12}(?:下载|文件|照片|截图|文件夹|文档)/,
  /(?:下载|文件|照片|截图|文件夹|文档).{0,12}(?:整理|归类|分类|清理|排序|重命名|分组)/,
];

const FILE_WORK = [
  /\b(?:read|open|list|move|rename|copy|show|count|view)\b[^.]{0,40}?\b(?:attached|attachment|uploaded)\b/i,
  /(?:读取|打开|列出|移动|重命名|复制|查看|统计).{0,12}(?:附件|附带|上传)/,
  /(?:附件|附带|上传).{0,12}(?:读取|移动|打开|查看|复制|重命名|列出|统计)/,
];

const GIT = [
  /\b(?:git|repo|repository|github)\b[^.]{0,40}?\b(?:status|diff|log|commit|push|branch|checkout|inspect|check|review|show|blame)\b/i,
  /\b(?:check|inspect|review|show|see|look at)\b[^.]{0,40}?\b(?:git|repo|repository|github|diff)\b/i,
  /(?:检查|查看|看看|审查).{0,12}(?:仓库|git|分支)/i,
  /(?:仓库|git).{0,12}(?:状态|差异|提交|日志|分支|检查|查看|改动|变更)/i,
];

const SHELL = [
  /\b(?:run|execute|exec)\b[^.]{0,30}?\b(?:shell|terminal|command|cmd|powershell|bash)\b/i,
  /\b(?:shell|terminal|command)\b[^.]{0,30}?\b(?:run|execute)\b/i,
  /(?:运行|执行).{0,10}(?:shell|终端|命令|命令行|bash|powershell)/i,
  /(?:shell|终端|命令|命令行).{0,10}(?:运行|执行)/i,
];

const PATTERNS: Record<WorkflowIntentId, RegExp[]> = {
  'android-file-work': FILE_WORK,
  'android-organizing': ORGANIZING,
  'android-scripting': SCRIPTING,
  'chatless-desktop-git': GIT,
  'chatless-desktop-shell': SHELL,
};

/**
 * Return high-confidence built-in skill ids for a current action request,
 * in manifest order. Returns `[]` for anything not clearly actionable.
 */
export function workflowIntent(text: string): string[] {
  if (text.length > 4096) return [];
  const cleaned = unquote(text.trim());
  if (!cleaned) return [];
  if (VETOES.some((pattern) => pattern.test(cleaned))) return [];
  if (
    DRAFT.some((pattern) => pattern.test(cleaned)) &&
    !/\b(?:run|execute)\b|执行|运行/i.test(cleaned)
  )
    return [];
  return INTENT_ORDER.filter((id) => {
    if (
      id === 'android-scripting' &&
      /\b(?:bash|shell|powershell|python|ruby|lua|php|node)\b|命令行/i.test(
        cleaned,
      )
    )
      return false;
    return PATTERNS[id].some((pattern) => pattern.test(cleaned));
  });
}
