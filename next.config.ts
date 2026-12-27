import type { NextConfig } from "next";


const isProd = process.env.NODE_ENV === 'production';

const internalHost = process.env.TAURI_DEV_HOST || 'localhost';


const nextConfig = {
  output: "export",
  images: { unoptimized: true },
  eslint: {
    // 在生产构建时忽略 ESLint 错误，避免因大量 lint 规则阻断打包流程
    // TODO: 后续逐步修复代码风格问题后再启用
    ignoreDuringBuilds: true,
  },
  // 将 .next 目录改为 dist，且 static export 也位于项目根的 dist 目录，
  // 与 tauri.conf.json 中 frontendDist: "../dist" 对应
  distDir: "dist",

  // Configure assetPrefix or else the server won't properly resolve your assets.
  assetPrefix: isProd ? undefined : `http://${internalHost}:3000`,

  webpack(config) {
    // Built-in skills are `SKILL.md` text in the bundle (#269). Vitest reads a `?raw`
    // import natively; webpack needs the same rule spelled out, or the import comes back
    // as a URL and every built-in skill silently stops parsing.
    config.module.rules.push({ test: /\.md$/, type: 'asset/source' });
    return config;
  },

  // The same `SKILL.md?raw` text rule for turbopack (`pnpm dev`): webpack's
  // asset/source rule above does not reach turbopack, which fails the import
  // with "Unknown module type" and takes the whole page down. The `?raw`
  // request matches rules by its full suffix, so both spellings are listed.
  turbopack: {
    rules: {
      '*.md': { loaders: ['raw-loader'], as: '*.js' },
    },
  },

  // 覆盖 Next.js 默认的 serverExternalPackages 配置
  // shiki 是 streamdown 的依赖，需要被打包而不是作为外部包
  // 在 Tauri 静态导出模式下，所有包都应该被打包
  serverExternalPackages: [],
} satisfies NextConfig;

export default nextConfig;
