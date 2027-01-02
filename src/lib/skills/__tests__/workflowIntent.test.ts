/**
 * High-confidence intent matching for built-in workflow skills (task 4).
 *
 * Only clear, current action requests match. Negations, explanations, history,
 * quoted/code mentions, translation, plain coding and ambiguous tasks do not.
 * Platform, availability and explicit-ID filtering belong to the caller.
 */
import { describe, expect, it } from 'vitest';
import { workflowIntent } from '../builtin/workflowIntent';

describe('workflowIntent', () => {
  describe('scripting: run JavaScript / calculate with a script', () => {
    it.each([
      'Run a JavaScript snippet to calculate the total.',
      'Execute a JS script that converts this JSON.',
      '用脚本算一下这批数据的总和。',
      '用 JavaScript 计算一下这个表格。',
      'Please run the script and calculate the average.',
    ])('matches %s', (text) => {
      expect(workflowIntent(text)).toContain('android-scripting');
    });
  });

  describe('organizing: organize files', () => {
    it.each([
      'Organize the files in my downloads by month.',
      'Tidy up the screenshots on my phone.',
      '整理一下下载里的文件。',
      '把照片按月份归类。',
    ])('matches %s', (text) => {
      expect(workflowIntent(text)).toContain('android-organizing');
    });
  });

  describe('file work: read / move attached files', () => {
    it.each([
      'Read the attached file and summarize it.',
      'Move the attached photo into the Reports folder.',
      '列出附件里的文件。',
      '把附件里的文档移动一下。',
    ])('matches %s', (text) => {
      expect(workflowIntent(text)).toContain('android-file-work');
    });
  });

  describe('git: inspect an actual repository', () => {
    it.each([
      'Check the git status of this repo.',
      'Show me the diff in this repository.',
      '查看一下这个仓库的状态。',
      '看看 git 的改动。',
    ])('matches %s', (text) => {
      expect(workflowIntent(text)).toContain('chatless-desktop-git');
    });
  });

  describe('shell: run a shell command', () => {
    it.each([
      'Run this shell command for me.',
      'Execute the terminal command and show the output.',
      '运行这个 shell 命令。',
      '执行一下终端命令。',
    ])('matches %s', (text) => {
      expect(workflowIntent(text)).toContain('chatless-desktop-shell');
    });
  });

  describe('returns ids only from the builtin manifest', () => {
    it('returns no unknown ids for a mixed request', () => {
      const ids = workflowIntent(
        'Run a JavaScript script to calculate this, then check git status.',
      );
      expect(ids).toEqual(['android-scripting', 'chatless-desktop-git']);
      for (const id of ids) {
        expect([
          'android-file-work',
          'android-organizing',
          'android-scripting',
          'chatless-desktop-git',
          'chatless-desktop-shell',
        ]).toContain(id);
      }
    });
  });

  describe('excludes negations', () => {
    it.each([
      "Don't run any scripts.",
      'Do not check the git status.',
      '不用运行脚本。',
      '不要整理下载里的文件。',
      'Please do not execute that shell command.',
    ])('matches nothing for %s', (text) => {
      expect(workflowIntent(text)).toEqual([]);
    });
  });

  describe('excludes explanations and history', () => {
    it.each([
      'Why did you run a script last time?',
      'Explain how to run a JavaScript script.',
      '上次你是怎么运行脚本的？',
      '之前整理的下载文件在哪里？',
      'What is git status used for?',
    ])('matches nothing for %s', (text) => {
      expect(workflowIntent(text)).toEqual([]);
    });
  });

  describe('excludes code examples and quoted mentions', () => {
    it.each([
      'Here is an example: `run a JavaScript script to calculate this`',
      'He said "run the shell command" in the article.',
      '```\nrun git status\n```',
      '请参考 “运行这个 shell 命令” 这句话。',
    ])('matches nothing for %s', (text) => {
      expect(workflowIntent(text)).toEqual([]);
    });
  });

  describe('excludes translation and plain coding without execution', () => {
    it.each([
      'Translate "run a JavaScript script" into Chinese.',
      '翻译一下这段关于 git status 的说明。',
      'Write a JavaScript function that sorts an array.',
      '帮我写一个 JavaScript 函数。',
      'Write code to organize files.',
    ])('matches nothing for %s', (text) => {
      expect(workflowIntent(text)).toEqual([]);
    });
  });

  describe('excludes ambiguous tasks', () => {
    it.each([
      'Help me with something.',
      'git',
      'files',
      'Run something for me.',
      '整理一下。',
      '',
      '   ',
    ])('matches nothing for %s', (text) => {
      expect(workflowIntent(text)).toEqual([]);
    });
  });
});
