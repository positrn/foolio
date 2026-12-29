import { PAPER_THEMES } from './constants.js';

/**
 * Draw crisp vector paper template (or custom imported image template) onto Canvas2D.
 */
export function drawPaperTemplate(ctx, template, themeId, width, height, customTemplateImg = null) {
  const theme = PAPER_THEMES[themeId] || PAPER_THEMES.white;

  ctx.save();
  ctx.fillStyle = theme.bg;
  ctx.fillRect(0, 0, width, height);

  if (customTemplateImg && customTemplateImg.complete && customTemplateImg.naturalWidth > 0) {
    ctx.drawImage(customTemplateImg, 0, 0, width, height);
    ctx.restore();
    return;
  }

  if (!template || template === 'blank') {
    ctx.restore();
    return;
  }

  ctx.strokeStyle = theme.line;
  ctx.fillStyle = theme.line;
  ctx.lineWidth = 1;

  if (template === 'ruled' || template === 'narrow') {
    const gap = template === 'narrow' ? 24 : 34;
    const topMargin = 72;
    ctx.beginPath();
    for (let y = topMargin; y < height - 24; y += gap) {
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(width, y + 0.5);
    }
    ctx.stroke();

    ctx.strokeStyle = theme.margin;
    ctx.beginPath();
    ctx.moveTo(82.5, 0);
    ctx.lineTo(82.5, height);
    ctx.stroke();
  } else if (template === 'grid') {
    const step = 28;
    ctx.beginPath();
    for (let x = step; x < width; x += step) {
      ctx.moveTo(x + 0.5, 0);
      ctx.lineTo(x + 0.5, height);
    }
    for (let y = step; y < height; y += step) {
      ctx.moveTo(0, y + 0.5);
      ctx.lineTo(width, y + 0.5);
    }
    ctx.stroke();
  } else if (template === 'dot') {
    const step = 26;
    const radius = 1.15;
    ctx.beginPath();
    for (let y = step; y < height; y += step) {
      for (let x = step; x < width; x += step) {
        ctx.moveTo(x + radius, y);
        ctx.arc(x, y, radius, 0, Math.PI * 2);
      }
    }
    ctx.fill();
  } else if (template === 'cornell') {
    const headerY = 92;
    const cueX = Math.round(width * 0.28);
    const summaryY = Math.round(height * 0.82);

    const gap = 30;
    ctx.beginPath();
    for (let y = headerY + gap; y < summaryY; y += gap) {
      ctx.moveTo(cueX + 12, y + 0.5);
      ctx.lineTo(width - 24, y + 0.5);
    }
    ctx.stroke();

    ctx.strokeStyle = theme.margin;
    ctx.lineWidth = 1.4;
    ctx.beginPath();
    ctx.moveTo(0, headerY + 0.5);
    ctx.lineTo(width, headerY + 0.5);
    ctx.moveTo(cueX + 0.5, headerY);
    ctx.lineTo(cueX + 0.5, summaryY);
    ctx.moveTo(0, summaryY + 0.5);
    ctx.lineTo(width, summaryY + 0.5);
    ctx.stroke();
  } else if (template === 'music') {
    const staffGap = 9;
    const groupGap = 92;
    const topStart = 76;
    ctx.beginPath();
    for (let base = topStart; base + staffGap * 4 < height - 40; base += groupGap) {
      for (let i = 0; i < 5; i++) {
        const y = base + i * staffGap + 0.5;
        ctx.moveTo(36, y);
        ctx.lineTo(width - 36, y);
      }
    }
    ctx.stroke();
  }

  ctx.restore();
}

export function templateSvgPreview(template) {
  switch (template) {
    case 'ruled':
      return `<svg viewBox="0 0 36 44"><line x1="9" y1="0" x2="9" y2="44" stroke="#e06c75" stroke-opacity="0.5"/><line x1="0" y1="12" x2="36" y2="12"/><line x1="0" y1="21" x2="36" y2="21"/><line x1="0" y1="30" x2="36" y2="30"/><line x1="0" y1="39" x2="36" y2="39"/></svg>`;
    case 'narrow':
      return `<svg viewBox="0 0 36 44"><line x1="9" y1="0" x2="9" y2="44" stroke="#e06c75" stroke-opacity="0.5"/><line x1="0" y1="9" x2="36" y2="9"/><line x1="0" y1="16" x2="36" y2="16"/><line x1="0" y1="23" x2="36" y2="23"/><line x1="0" y1="30" x2="36" y2="30"/><line x1="0" y1="37" x2="36" y2="37"/></svg>`;
    case 'grid':
      return `<svg viewBox="0 0 36 44"><path d="M9 0v44M18 0v44M27 0v44M0 11h36M0 22h36M0 33h36"/></svg>`;
    case 'dot':
      return `<svg viewBox="0 0 36 44">${[9, 18, 27].map((x) => [11, 22, 33].map((y) => `<circle cx="${x}" cy="${y}" r="1.3" fill="currentColor" stroke="none"/>`).join('')).join('')}</svg>`;
    case 'cornell':
      return `<svg viewBox="0 0 36 44"><line x1="0" y1="10" x2="36" y2="10" stroke="#e06c75" stroke-opacity="0.65"/><line x1="11" y1="10" x2="11" y2="34" stroke="#e06c75" stroke-opacity="0.65"/><line x1="0" y1="34" x2="36" y2="34" stroke="#e06c75" stroke-opacity="0.65"/><line x1="14" y1="18" x2="33" y2="18"/><line x1="14" y1="26" x2="33" y2="26"/></svg>`;
    case 'music':
      return `<svg viewBox="0 0 36 44"><path d="M4 10h28M4 13h28M4 16h28M4 19h28M4 26h28M4 29h28M4 32h28M4 35h28"/></svg>`;
    default:
      return `<svg viewBox="0 0 36 44"></svg>`;
  }
}

export function templateToSvgMarkup(template, themeId, width, height) {
  const theme = PAPER_THEMES[themeId] || PAPER_THEMES.white;
  const parts = [`<rect x="0" y="0" width="${width}" height="${height}" fill="${theme.bg}"/>`];

  if (template === 'ruled' || template === 'narrow') {
    const gap = template === 'narrow' ? 24 : 34;
    let d = '';
    for (let y = 72; y < height - 24; y += gap) d += `M0 ${y}H${width}`;
    parts.push(`<path d="${d}" stroke="${theme.line}" stroke-width="1" fill="none"/>`);
    parts.push(`<line x1="82.5" y1="0" x2="82.5" y2="${height}" stroke="${theme.margin}" stroke-width="1"/>`);
  } else if (template === 'grid') {
    const step = 28;
    let d = '';
    for (let x = step; x < width; x += step) d += `M${x} 0V${height}`;
    for (let y = step; y < height; y += step) d += `M0 ${y}H${width}`;
    parts.push(`<path d="${d}" stroke="${theme.line}" stroke-width="1" fill="none"/>`);
  } else if (template === 'dot') {
    const step = 26;
    const circles = [];
    for (let y = step; y < height; y += step) {
      for (let x = step; x < width; x += step) {
        circles.push(`<circle cx="${x}" cy="${y}" r="1.15"/>`);
      }
    }
    parts.push(`<g fill="${theme.line}">${circles.join('')}</g>`);
  } else if (template === 'cornell') {
    const headerY = 92;
    const cueX = Math.round(width * 0.28);
    const summaryY = Math.round(height * 0.82);
    let d = '';
    for (let y = headerY + 30; y < summaryY; y += 30) d += `M${cueX + 12} ${y}H${width - 24}`;
    parts.push(`<path d="${d}" stroke="${theme.line}" stroke-width="1" fill="none"/>`);
    parts.push(`<path d="M0 ${headerY}H${width}M${cueX} ${headerY}V${summaryY}M0 ${summaryY}H${width}" stroke="${theme.margin}" stroke-width="1.4" fill="none"/>`);
  } else if (template === 'music') {
    let d = '';
    for (let base = 76; base + 36 < height - 40; base += 92) {
      for (let i = 0; i < 5; i++) d += `M36 ${base + i * 9}H${width - 36}`;
    }
    parts.push(`<path d="${d}" stroke="${theme.line}" stroke-width="1" fill="none"/>`);
  }

  return parts.join('');
}
