import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

// Chrome Web Store rule (Manifest V3): every bit of code must ship inside the extension; nothing may be loaded from
// the internet, not even by a library path we never call. (In Dec 2026 the store flagged jsPDF for a cdnjs script
// loader, violation "Blue Argon"; jsPDF was replaced by pdf-lib.) This runs after every build (wxt.config.ts) and
// fails it if the built files contain a remote script, module, stylesheet or font, so a new library can't sneak one in.
const RULES: [string, RegExp][] = [
  ['a script or module file on a web address', /https?:\/\/[^\s"'`)]+\.(?:m?js|css|woff2?|ttf|otf|wasm)\b/i],
  ['a public code CDN', /(?:cdnjs\.cloudflare\.com|cdn\.jsdelivr\.net|unpkg\.com|esm\.sh|skypack\.dev|ajax\.googleapis\.com|fonts\.googleapis\.com|fonts\.gstatic\.com)/i],
  ['import() of a web address', /import\(\s*["'`]https?:/],
  ['importScripts', /importScripts\s*\(/],
  ['a script tag pointing at the web', /<script[^>]*\bsrc\s*=\s*["'`]?https?:/i],
];
const CHECKED = /\.(?:m?js|html|css|json)$/;

function files(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? files(path) : CHECKED.test(name) ? [path] : [];
  });
}

export function checkRemoteCode(outDir: string) {
  const problems: string[] = [];
  for (const file of files(outDir)) {
    const text = readFileSync(file, 'utf8');
    for (const [what, pattern] of RULES) {
      const found = text.match(pattern);
      if (found) problems.push(`${relative(outDir, file)}: ${what}: ${found[0].slice(0, 120)}`);
    }
  }
  if (problems.length) {
    throw new Error(`Remote code found in the build (the Chrome Web Store will reject it):\n  ${problems.join('\n  ')}`);
  }
}
