import { beforeEach, expect, it, vi } from 'vitest';
import { exists } from '@tauri-apps/plugin-fs';
import { openPath } from '@tauri-apps/plugin-opener';
import { toast } from '@/components/ui/sonner';
import { openCheckedPath } from '@/lib/filesystemAllowlist/openCheckedPath';
import type { Locale } from '@/i18n/types';
import { FileOpener } from '../fileOpener';

const localeState = vi.hoisted(() => ({ locale: 'zh' as Locale }));

vi.mock('@tauri-apps/plugin-fs', () => ({ exists: vi.fn() }));
vi.mock('@tauri-apps/plugin-opener', () => ({ openPath: vi.fn() }));
vi.mock('@/components/ui/sonner', () => ({
  toast: { error: vi.fn(), success: vi.fn(), warning: vi.fn() },
}));
vi.mock('@/lib/filesystemAllowlist/displayPathAliases', () => ({ resolveAliasPath: ({ path }: { path: string }) => path }));
vi.mock('@/lib/filesystemAllowlist/openCheckedPath', () => ({ openCheckedPath: vi.fn() }));
vi.mock('@/store/localeStore', () => ({
  useLocaleStore: { getState: () => ({ locale: localeState.locale }) },
}));

beforeEach(() => {
  vi.resetAllMocks();
  localeState.locale = 'zh';
});

it('uses the active locale for implicit file and directory calls but respects explicit overrides', async () => {
  localeState.locale = 'en';
  await FileOpener.openFile('');
  expect(toast.error).toHaveBeenLastCalledWith("Couldn't open file", { description: 'The path is empty.' });
  await FileOpener.openDirectory('');
  expect(toast.error).toHaveBeenLastCalledWith('Could not open directory', { description: 'The path is empty.' });
  await FileOpener.openFile('', undefined, 'zh');
  expect(toast.error).toHaveBeenLastCalledWith('打开文件失败', { description: '路径为空' });
  expect(openPath).not.toHaveBeenCalled();
});

it('localizes an existing file open while passing the same normalized path to both openers', async () => {
  vi.mocked(exists).mockResolvedValue(true);
  vi.mocked(openCheckedPath).mockResolvedValue(false);
  const name = '报告$&.pdf';
  expect(await FileOpener.openFile(`C:/files/${name}`, name, 'en')).toBe(true);
  const normalized = `C:\\files\\${name}`;
  expect(exists).toHaveBeenCalledWith(normalized);
  expect(openCheckedPath).toHaveBeenCalledWith(normalized);
  expect(openPath).toHaveBeenCalledWith(normalized);
  expect(toast.success).toHaveBeenCalledWith('Document opened', {
    description: `Opened with the default app: ${name}`,
  });
});

it('localizes missing-file feedback without changing the filename or attempting an open', async () => {
  vi.mocked(exists).mockResolvedValue(false);
  const name = '缺失$&.md';
  expect(await FileOpener.openFile(`C:/files/${name}`, name, 'en')).toBe(false);
  expect(openCheckedPath).not.toHaveBeenCalled();
  expect(openPath).not.toHaveBeenCalled();
  expect(toast.error).toHaveBeenCalledWith('File not found', {
    description: `Couldn't find file: ${name}`,
  });
});

it('keeps the existing default locale for callers outside Resources', async () => {
  expect(await FileOpener.openFile('')).toBe(false);
  expect(exists).not.toHaveBeenCalled();
  expect(toast.error).toHaveBeenCalledWith('打开文件失败', { description: '路径为空' });
});

it('localizes the file-location toasts in the current locale', async () => {
  localeState.locale = 'en';
  expect(await FileOpener.openFileLocation('')).toBe(false);
  expect(openCheckedPath).not.toHaveBeenCalled();
  expect(toast.error).toHaveBeenCalledWith("Couldn't open file location", {
    description: 'The path is empty.',
  });

  localeState.locale = 'zh';
  expect(await FileOpener.openFileLocation('')).toBe(false);
  expect(toast.error).toHaveBeenCalledWith('无法打开文件位置', {
    description: '路径为空',
  });
});

it('localizes the file-location success toast without changing the opened directory', async () => {
  vi.mocked(openCheckedPath).mockResolvedValue(true);

  localeState.locale = 'en';
  expect(await FileOpener.openFileLocation('C:/files/报告$&.pdf')).toBe(true);
  expect(openCheckedPath).toHaveBeenCalledWith('C:\\files');
  expect(toast.success).toHaveBeenCalledWith('File location opened');

  localeState.locale = 'zh';
  expect(await FileOpener.openFileLocation('D:/docs/笔记.md')).toBe(true);
  expect(openCheckedPath).toHaveBeenCalledWith('D:\\docs');
  expect(toast.success).toHaveBeenCalledWith('已打开文件位置');
});

it('localizes the too-many-files warning and keeps the batch behavior', async () => {
  const paths = Array.from({ length: 11 }, (_, i) => `C:/files/f${i}.txt`);

  localeState.locale = 'en';
  await FileOpener.openMultipleFiles(paths);
  expect(toast.warning).toHaveBeenCalledWith('Too many files', {
    description: 'You selected 11 files. Consider opening them in smaller batches.',
  });
  expect(exists).not.toHaveBeenCalled();

  localeState.locale = 'zh';
  await FileOpener.openMultipleFiles(paths);
  expect(toast.warning).toHaveBeenCalledWith('文件数量过多', {
    description: '您选择了11个文件，建议分批打开',
  });
});
