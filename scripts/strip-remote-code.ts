import type { Plugin } from 'vite';

// Chrome Web Store rule (Manifest V3): no remotely hosted code may ship in the extension, even code we never run.
// jsPDF (used by the viewer's "Export > PDF", entrypoints/viewer/ForestExport.tsx) has an output mode,
// "pdfobjectnewwindow", that adds a <script> from cdnjs.cloudflare.com to a new window. We never use that mode,
// but the store's scanner found the URL in our bundle and flagged the item (violation "Blue Argon").
// This plugin cuts that whole branch out of jsPDF while bundling and puts a plain error in its place.
// If a jsPDF update changes the code so the cut no longer matches, the build fails rather than shipping the URL.
const BRANCH = /case\s*["']pdfobjectnewwindow["']\s*:[\s\S]*?(?=case\s*["']pdfjsnewwindow["'])/;
const REMOTE = 'cdnjs.cloudflare.com';

export function stripRemoteCode(): Plugin {
  return {
    name: 'wildernotes-strip-remote-code',
    enforce: 'pre',
    transform(code, id) {
      if (!id.includes('/node_modules/jspdf/')) return null;
      if (!code.includes(REMOTE)) return null;
      const stripped = code.replace(BRANCH, 'case"pdfobjectnewwindow":throw new Error("pdfobjectnewwindow is not available in Wildernotes.");');
      if (stripped.includes(REMOTE)) {
        throw new Error(`[strip-remote-code] jsPDF still contains ${REMOTE} in ${id}. Update the pattern in scripts/strip-remote-code.ts.`);
      }
      return { code: stripped, map: null };
    },
  };
}
