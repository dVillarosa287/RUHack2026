import { useEffect, useRef, useState } from 'react';
import { Document, HeadingLevel, Packer, Paragraph } from 'docx';
import { grayscale, PDFDocument, StandardFonts, type PDFFont, type PDFPage } from 'pdf-lib';
import { aiForestSummary, type AiProvider } from '@/lib/ai';
import { getSettings, type Forest, type Seed } from '@/lib/storage';
import { Dropdown } from './Dropdown';

/** Raw HTML fragments were accidentally saved by a few page integrations; keep them out of AI and exports. */
export function isGarbageSeed(seed: Seed): boolean {
  return /<\/?[a-z][^>]*>/i.test(seed.text.trim());
}

function download(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.click();
  URL.revokeObjectURL(url);
}

type ExportBlock = { kind: 'heading' | 'bullet' | 'paragraph'; text: string; level?: number };

function markdownBlocks(summary: string): ExportBlock[] {
  return summary.split(/\r?\n/).flatMap((line): ExportBlock[] => {
    const value = line.trim();
    if (!value) return [];
    const heading = value.match(/^(#{1,6})\s+(.+)$/);
    const headingMarks = heading?.[1];
    const headingText = heading?.[2];
    if (headingMarks && headingText) return [{ kind: 'heading', text: headingText.trim(), level: headingMarks.length }];
    const bullet = value.match(/^[-*]\s+(.+)$/);
    if (bullet?.[1]) return [{ kind: 'bullet', text: bullet[1].trim() }];
    return [{ kind: 'paragraph', text: value }];
  });
}

// PDF export uses pdf-lib: it builds the file entirely in the browser and never loads anything from the internet
// (jsPDF was dropped because it carried a script loader for cdnjs.cloudflare.com, which the Chrome Web Store bans).
// pdf-lib measures in points (72 per inch) with y counted from the bottom of the page, so `y` below counts down.
const MM = 72 / 25.4;
const A4: [number, number] = [210 * MM, 297 * MM];

/** The built-in Helvetica can only draw Western characters; swap anything else for "?" instead of failing. */
function drawable(font: PDFFont, text: string): string {
  const known = new Set(font.getCharacterSet());
  return Array.from(text.replace(/\t/g, '  '), (char) => (known.has(char.codePointAt(0) ?? 0) ? char : '?')).join('');
}

/** Splits text into lines that fit `width` at `size`, breaking between words (or inside a word longer than a line). */
function wrap(font: PDFFont, text: string, size: number, width: number): string[] {
  const fits = (value: string) => font.widthOfTextAtSize(value, size) <= width;
  const lines: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    const next = line ? `${line} ${word}` : word;
    if (fits(next)) { line = next; continue; }
    if (line) lines.push(line);
    line = word;
    while (!fits(line) && line.length > 1) {
      let cut = line.length - 1;
      while (cut > 1 && !fits(line.slice(0, cut))) cut -= 1;
      lines.push(line.slice(0, cut));
      line = line.slice(cut);
    }
  }
  if (line) lines.push(line);
  return lines.length ? lines : [''];
}

async function exportPdf(forest: Forest, summary: string) {
  const pdf = await PDFDocument.create();
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const [pageWidth, pageHeight] = A4;
  const left = 20 * MM;
  const textWidth = pageWidth - 40 * MM;
  let page: PDFPage = pdf.addPage(A4);
  let y = pageHeight - 24 * MM;

  const ensureSpace = (height: number) => {
    if (y - height >= 18 * MM) return;
    page = pdf.addPage(A4);
    y = pageHeight - 24 * MM;
  };
  const write = (text: string, x: number, size: number, font: PDFFont, gray = 0) =>
    page.drawText(text, { x, y, size, font, color: grayscale(gray) });

  write(drawable(bold, forest.name), left, 22, bold);
  y -= 9 * MM;
  write('Forest study guide', left, 9, regular);
  y -= 7 * MM;
  page.drawLine({ start: { x: left, y }, end: { x: left + textWidth, y }, thickness: 0.6, color: grayscale(0.59) });
  y -= 12 * MM;

  for (const block of markdownBlocks(summary)) {
    const isHeading = block.kind === 'heading';
    const font = isHeading ? bold : regular;
    const fontSize = isHeading ? (block.level === 1 ? 16 : 12) : 10.5;
    const lineHeight = (isHeading ? 7 : 5.5) * MM;
    const indent = block.kind === 'bullet' ? 7 * MM : 0;
    const prefix = block.kind === 'bullet' ? '- ' : '';
    const lines = wrap(font, drawable(font, prefix + block.text), fontSize, textWidth - indent);
    ensureSpace(lineHeight * lines.length + (isHeading ? 5 : 3) * MM);
    for (const line of lines) {
      write(line, left + indent, fontSize, font);
      y -= lineHeight;
    }
    y -= (isHeading ? 5 : 3) * MM;
  }

  const pages = pdf.getPages();
  pages.forEach((each, index) => {
    each.drawText(`Forest study guide  |  ${index + 1} / ${pages.length}`, { x: left, y: 9 * MM, size: 8, font: regular, color: grayscale(0.43) });
  });
  const bytes = await pdf.save();
  download(new Blob([bytes as BlobPart], { type: 'application/pdf' }), `${forest.name.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '') || 'forest'}-summary.pdf`);
}

async function exportDocx(forest: Forest, summary: string) {
  const blocks = markdownBlocks(summary);
  const children = [
    new Paragraph({ text: forest.name, heading: HeadingLevel.TITLE, spacing: { after: 120 } }),
    new Paragraph({ text: 'Forest study guide', style: 'Subtitle', spacing: { after: 320 } }),
    ...blocks.map((block) => {
      if (block.kind === 'heading') {
        return new Paragraph({ text: block.text, heading: block.level === 1 ? HeadingLevel.HEADING_1 : HeadingLevel.HEADING_2, spacing: { before: 220, after: 100 } });
      }
      if (block.kind === 'bullet') {
        return new Paragraph({ text: block.text, bullet: { level: 0 }, spacing: { after: 80 } });
      }
      return new Paragraph({ text: block.text, spacing: { after: 140 } });
    }),
  ];
  const blob = await Packer.toBlob(new Document({ sections: [{ children }] }));
  download(blob, `${forest.name.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '') || 'forest'}-summary.docx`);
}

export function ForestExport({ forest, seeds }: { forest: Forest; seeds: Seed[] }) {
  const exportRef = useRef<HTMLDivElement>(null);
  const [open, setOpen] = useState(false);
  const [summary, setSummary] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [provider, setProvider] = useState<AiProvider>('gemini');
  const [keys, setKeys] = useState({ gemini: false, cerebras: false });
  const usableSeeds = seeds.filter((seed) => !isGarbageSeed(seed) && seed.text.trim());

  useEffect(() => {
    if (open) exportRef.current?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }, [open, summary]);

  useEffect(() => {
    if (open) void getSettings().then((settings) => setKeys({ gemini: Boolean(settings.geminiKey), cerebras: Boolean(settings.cerebrasKey) }));
  }, [open]);

  async function summarize() {
    setBusy(true);
    setError('');
    try {
      setSummary(await aiForestSummary(forest.name, usableSeeds, provider));
    } catch (reason) {
      console.error(`[${provider}] study-guide generation failed`, reason);
      setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div ref={exportRef} className="w-full max-w-md border-t border-edge pt-3">
      <button className="w-full rounded-lg bg-primary px-4 py-2 text-left text-base font-semibold text-primary-ink shadow-md shadow-drop hover:bg-primary-strong" onClick={() => setOpen((value) => !value)}>
        {open ? 'Hide summary tools' : 'Export'}
      </button>
      {open && (
        <div className="mt-2 space-y-2 px-1">
          <p className="text-xs text-ink-muted">{usableSeeds.length} usable {usableSeeds.length === 1 ? 'node' : 'nodes'}; raw HTML nodes are skipped.</p>
          <div className="flex gap-2">
            <Dropdown size="sm" ariaLabel="AI provider" className="w-28" value={provider} disabled={busy} onChange={(value) => setProvider(value as AiProvider)} options={[
                { value: 'gemini', label: 'Gemini', disabled: !keys.gemini },
                { value: 'cerebras', label: 'Cerebras', disabled: !keys.cerebras },
              ]} />
            <button className="min-w-0 flex-1 rounded-lg bg-primary px-2 py-1.5 text-sm font-semibold text-primary-ink hover:bg-primary-strong disabled:opacity-60" disabled={busy || usableSeeds.length === 0 || !keys[provider]} onClick={() => void summarize()}>
              {busy ? `Asking ${provider === 'cerebras' ? 'Cerebras' : 'Gemini'}…` : summary ? 'Regenerate summary' : `Summarize with ${provider === 'cerebras' ? 'Cerebras' : 'Gemini'}`}
            </button>
          </div>
          {error && <p className="text-xs text-danger-soft" role="alert">{error}</p>}
          {summary && (
            <>
              <p className="text-xs text-ink-muted">Summary ready. Choose an export format:</p>
              <div className="grid grid-cols-2 gap-1">
                <button className="rounded-lg border border-edge px-2 py-1.5 text-xs hover:bg-primary-soft" onClick={() => void exportPdf(forest, summary)}>PDF</button>
                <button className="rounded-lg border border-edge px-2 py-1.5 text-xs hover:bg-primary-soft" onClick={() => void exportDocx(forest, summary)}>DOCX</button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
}