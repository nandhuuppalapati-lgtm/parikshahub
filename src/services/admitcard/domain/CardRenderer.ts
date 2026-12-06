import PDFDocument from 'pdfkit';
import QRCode from 'qrcode';

export interface CardData {
  applicationId: string;
  name: string;
  version: number;
  centreCode: string;
  centreName: string;
  district: number;
  shift: number;
  seatNo: number;
  scribeSeatNo: number | null;
  photo: Buffer | null;
  verifyUrl: string; // what the QR code points to
}

/** Turns card data into a printable file. Another format or layout = another implementation. */
export interface CardRenderer {
  render(card: CardData): Promise<Buffer>;
}

const SHIFT_TIMES: Record<number, string> = {
  1: 'Day 1, 10:00 - 12:30',
  2: 'Day 1, 15:00 - 17:30',
  3: 'Day 2, 10:00 - 12:30',
};

export class PdfKitRenderer implements CardRenderer {
  async render(card: CardData): Promise<Buffer> {
    const qr = await QRCode.toBuffer(card.verifyUrl, { type: 'png', margin: 1, width: 180 });
    return new Promise<Buffer>((resolve, reject) => {
      const doc = new PDFDocument({ size: 'A5', margin: 36 });
      const chunks: Buffer[] = [];
      doc.on('data', (c: Buffer) => chunks.push(c));
      doc.on('end', () => resolve(Buffer.concat(chunks)));
      doc.on('error', reject);

      doc.fontSize(15).text('Saptagiri State Recruitment Board', { align: 'center' });
      doc.fontSize(11).text(`Admit Card (version ${card.version})`, { align: 'center' }).moveDown(1.2);

      const top = doc.y;
      try {
        if (!card.photo) throw new Error('no photo');
        doc.image(card.photo, 300, top, { fit: [80, 100] });
      } catch {
        doc.rect(300, top, 80, 100).stroke().fontSize(8).text('Photo', 325, top + 45);
      }

      doc.fontSize(10).text('', 36, top);
      const line = (label: string, value: string) => doc.font('Helvetica-Bold').text(`${label}: `, { continued: true }).font('Helvetica').text(value);
      line('Name', card.name);
      line('Application', card.applicationId);
      line('Centre', `${card.centreName} (${card.centreCode})`);
      line('District', String(card.district));
      line('Shift', `${card.shift} - ${SHIFT_TIMES[card.shift] ?? ''}`);
      line('Seat', String(card.seatNo));
      if (card.scribeSeatNo) line('Scribe seat', String(card.scribeSeatNo));

      doc.image(qr, 36, top + 130, { width: 110 });
      doc.fontSize(8).text('Scan to verify this card. Only the latest version is valid.', 160, top + 170, { width: 200 });
      doc.end();
    });
  }
}
