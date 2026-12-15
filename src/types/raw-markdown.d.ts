/**
 * Built-in skills ship as `SKILL.md` text inside the bundle (#269), which means importing a
 * markdown file as a string: Vite (tests) does that with the `?raw` suffix, and the webpack
 * rule in `next.config.ts` gives the same suffix its meaning in the application build.
 */
declare module '*.md?raw' {
  const content: string;
  export default content;
}
