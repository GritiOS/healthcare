import { Injectable } from '@nestjs/common';
import PDFDocument from 'pdfkit';
import { code128Bars } from './code128';

/**
 * PDF rendering (Phase 11, ADJ-08). Documents are drawn on the server from signed records and never stored, so a
 * PDF always matches its record. Fonts: DejaVu Sans (free licence, Latin and the ₹ sign); print is in English
 * (R11-11).
 */

const fontDir = (() => {
  const pkg = require.resolve('dejavu-fonts-ttf/package.json');
  return pkg.slice(0, -'package.json'.length) + 'ttf/';
})();
const FONTS = { regular: `${fontDir}DejaVuSans.ttf`, bold: `${fontDir}DejaVuSans-Bold.ttf` };

/** LABEL: a 50 × 25 mm sample label (Phase 12). */
export type PaperSize = 'A4' | 'A5' | 'LABEL';
const LABEL_SIZE: [number, number] = [142, 71];

export interface PdfColumn {
  header: string;
  /** Share of the line width. */
  width: number;
  align?: 'left' | 'right';
}

/** A small drawing vocabulary shared by every printed document. */
export class PdfWriter {
  readonly left: number;
  readonly width: number;
  private readonly base: number;

  constructor(readonly doc: PDFKit.PDFDocument) {
    this.left = doc.page.margins.left;
    this.width = doc.page.width - doc.page.margins.left - doc.page.margins.right;
    this.base = doc.page.width < 200 ? 6.5 : doc.page.width < 500 ? 8 : 9.5;
  }

  /** A Code 128 barcode across the given width, at the current position. */
  barcode(value: string, opts: { height: number; width?: number }): this {
    const { bars, modules } = code128Bars(value);
    const width = opts.width ?? this.width;
    // Ten-module quiet zones on both sides, as scanners need.
    const unit = width / (modules + 20);
    const y = this.doc.y;
    for (const [x, w] of bars) this.doc.rect(this.left + (x + 10) * unit, y, w * unit, opts.height);
    this.doc.fillColor('#000000').fill();
    this.doc.x = this.left;
    this.doc.y = y + opts.height + 1;
    return this;
  }

  /** Starts a new page (for example the next label). */
  page(): this {
    this.doc.addPage();
    return this;
  }

  /** Large title, for example the organization's name. */
  title(text: string): this {
    this.doc
      .font('bold')
      .fontSize(this.base + 6)
      .fillColor('#0f172a')
      .text(text, { width: this.width });
    return this;
  }

  heading(text: string): this {
    this.space(0.6);
    this.doc
      .font('bold')
      .fontSize(this.base + 1.5)
      .fillColor('#0f172a')
      .text(text, { width: this.width });
    this.space(0.2);
    return this;
  }

  text(
    text: string,
    opts: { bold?: boolean; muted?: boolean; size?: number; align?: 'left' | 'center' | 'right' } = {},
  ): this {
    this.doc
      .font(opts.bold ? 'bold' : 'regular')
      .fontSize(opts.size ?? this.base)
      .fillColor(opts.muted ? '#475569' : '#0f172a')
      .text(text, { width: this.width, align: opts.align ?? 'left' });
    return this;
  }

  /** Label and value pairs on one line, separated by spaces. */
  pairs(items: [string, string | null | undefined][]): this {
    const shown = items.filter(([, v]) => v);
    shown.forEach(([label, value], i) => {
      this.doc.font('bold').fontSize(this.base).fillColor('#475569').text(`${label}: `, { continued: true });
      this.doc
        .font('regular')
        .fillColor('#0f172a')
        .text(`${value}${i < shown.length - 1 ? '     ' : ''}`, { continued: i < shown.length - 1 });
    });
    return this;
  }

  rule(): this {
    this.space(0.3);
    const y = this.doc.y;
    this.doc
      .moveTo(this.left, y)
      .lineTo(this.left + this.width, y)
      .lineWidth(0.5)
      .strokeColor('#cbd5e1')
      .stroke();
    this.space(0.4);
    return this;
  }

  space(lines = 1): this {
    this.doc.moveDown(lines);
    return this;
  }

  /** A table with wrapping cells; starts a new page when a row does not fit. */
  table(columns: PdfColumn[], rows: string[][]): this {
    const total = columns.reduce((s, c) => s + c.width, 0);
    const widths = columns.map((c) => (c.width / total) * this.width);
    const pad = 4;
    const drawRow = (cells: string[], bold: boolean) => {
      this.doc.font(bold ? 'bold' : 'regular').fontSize(this.base);
      const heights = cells.map((c, i) => this.doc.heightOfString(c, { width: widths[i]! - pad * 2 }));
      const h = Math.max(...heights) + pad * 2;
      if (this.doc.y + h > this.doc.page.height - this.doc.page.margins.bottom) this.doc.addPage();
      const y = this.doc.y;
      let x = this.left;
      cells.forEach((c, i) => {
        this.doc
          .fillColor(bold ? '#475569' : '#0f172a')
          .text(c, x + pad, y + pad, { width: widths[i]! - pad * 2, align: columns[i]!.align ?? 'left' });
        x += widths[i]!;
      });
      this.doc
        .moveTo(this.left, y + h)
        .lineTo(this.left + this.width, y + h)
        .lineWidth(0.4)
        .strokeColor(bold ? '#94a3b8' : '#e2e8f0')
        .stroke();
      this.doc.x = this.left;
      this.doc.y = y + h;
    };
    drawRow(
      columns.map((c) => c.header),
      true,
    );
    rows.forEach((r) => drawRow(r, false));
    this.space(0.3);
    return this;
  }

  /** A shaded notice box, for example "replaced by a later version". */
  banner(text: string, tone: 'warning' | 'danger' = 'warning'): this {
    this.doc.font('bold').fontSize(this.base);
    const h = this.doc.heightOfString(text, { width: this.width - 12 }) + 10;
    const y = this.doc.y;
    this.doc.rect(this.left, y, this.width, h).fill(tone === 'danger' ? '#fee2e2' : '#fef3c7');
    this.doc
      .fillColor(tone === 'danger' ? '#991b1b' : '#92400e')
      .text(text, this.left + 6, y + 5, { width: this.width - 12 });
    this.doc.x = this.left;
    this.doc.y = y + h;
    this.space(0.4);
    return this;
  }
}

@Injectable()
export class PdfService {
  /** Renders a document and returns its bytes. */
  async render(size: PaperSize, info: { title: string }, draw: (w: PdfWriter) => void): Promise<Buffer> {
    const doc = new PDFDocument({
      size: size === 'LABEL' ? LABEL_SIZE : size,
      margin: size === 'LABEL' ? 5 : size === 'A5' ? 28 : 40,
      info: { Title: info.title, Producer: 'Hospital platform', Creator: 'Hospital platform' },
      bufferPages: true,
    });
    doc.registerFont('regular', FONTS.regular);
    doc.registerFont('bold', FONTS.bold);
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    const done = new Promise<Buffer>((resolve, reject) => {
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);
    });
    draw(new PdfWriter(doc));
    // Page numbers when the document runs over one page.
    const range = doc.bufferedPageRange();
    if (range.count > 1 && size !== 'LABEL')
      for (let i = 0; i < range.count; i++) {
        doc.switchToPage(i);
        const margin = doc.page.margins.bottom;
        const bottom = doc.page.height - margin + 8;
        // Writing inside the bottom margin would otherwise start a new page.
        doc.page.margins.bottom = 0;
        doc
          .font('regular')
          .fontSize(7)
          .fillColor('#64748b')
          .text(`Page ${i + 1} of ${range.count}`, doc.page.margins.left, bottom, {
            width: doc.page.width - doc.page.margins.left - doc.page.margins.right,
            align: 'right',
            lineBreak: false,
          });
        doc.page.margins.bottom = margin;
      }
    doc.end();
    return done;
  }
}
