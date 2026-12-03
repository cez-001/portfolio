// Minimal PDF writer: pages with JPEG images placed at exact positions (in points).
// Using real millimetres means a card placed at 85.6 x 53.98 mm prints at real size.

export const MM = 72 / 25.4; // points per millimetre

const enc = new TextEncoder();
const num = (v) => (Math.round(v * 1000) / 1000).toString();

/**
 * pages: [{ w, h, images: [{ data: Uint8Array (JPEG), pxW, pxH, x, y, w, h }] }]
 * All sizes in points; x/y measured from the top-left corner of the page.
 */
export function buildPdf(pages) {
  const chunks = [];
  const offsets = [];
  let offset = 0;
  const push = (d) => {
    const b = typeof d === 'string' ? enc.encode(d) : d;
    chunks.push(b);
    offset += b.length;
  };

  let n = 3; // 1 = catalog, 2 = page tree
  const plan = pages.map((p) => {
    const pageNum = n++;
    const contentNum = n++;
    const imgs = p.images.map((im) => ({ ...im, objNum: n++ }));
    return { ...p, pageNum, contentNum, imgs };
  });
  const total = n - 1;

  const obj = (id, body) => {
    offsets[id] = offset;
    push(`${id} 0 obj\n${body}\nendobj\n`);
  };

  push('%PDF-1.4\n%âãÏÓ\n');
  obj(1, '<< /Type /Catalog /Pages 2 0 R >>');
  obj(2, `<< /Type /Pages /Kids [${plan.map((p) => `${p.pageNum} 0 R`).join(' ')}] /Count ${plan.length} >>`);

  for (const p of plan) {
    const xobjs = p.imgs.map((im, i) => `/Im${i} ${im.objNum} 0 R`).join(' ');
    obj(p.pageNum,
      `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 ${num(p.w)} ${num(p.h)}] ` +
      `/Resources << /XObject << ${xobjs} >> >> /Contents ${p.contentNum} 0 R >>`);
    const content = p.imgs
      .map((im, i) => `q ${num(im.w)} 0 0 ${num(im.h)} ${num(im.x)} ${num(p.h - im.y - im.h)} cm /Im${i} Do Q`)
      .join('\n');
    obj(p.contentNum, `<< /Length ${enc.encode(content).length} >>\nstream\n${content}\nendstream`);
    for (const im of p.imgs) {
      offsets[im.objNum] = offset;
      push(`${im.objNum} 0 obj\n<< /Type /XObject /Subtype /Image /Width ${im.pxW} /Height ${im.pxH} ` +
        `/ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${im.data.length} >>\nstream\n`);
      push(im.data);
      push('\nendstream\nendobj\n');
    }
  }

  const xref = offset;
  let x = `xref\n0 ${total + 1}\n0000000000 65535 f \n`;
  for (let i = 1; i <= total; i++) x += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  push(x);
  push(`trailer\n<< /Size ${total + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return new Blob(chunks, { type: 'application/pdf' });
}
