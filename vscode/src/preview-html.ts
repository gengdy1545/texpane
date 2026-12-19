/**
 * Builds the strict-CSP HTML document for the VS Code preview webview. Only the bundled preview
 * script and stylesheet are loaded; no workspace data, paths or inline scripts enter the page.
 */
import { resolveUiLocale, type UiLocale } from '../../packages/editor/src/locale.js';
import { previewTranslator } from './preview-i18n.js';

export interface PreviewHtmlOptions {
  /** `webview.cspSource` for the current webview. */
  cspSource: string;
  /** Per-load random nonce for the script and stylesheet elements. */
  nonce: string;
  /** `webview.asWebviewUri` URL of the bundled `dist/preview.js`. */
  scriptUri: string;
  /** `webview.asWebviewUri` URL of the bundled `dist/preview.css`. */
  styleUri: string;
  /** VS Code UI locale; normalized to English or Simplified Chinese. */
  locale?: string;
  /** Localized panel title. */
  title?: string;
}

const NONCE_PATTERN = /^[A-Za-z0-9+/=-]{8,128}$/;

export function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function cspSourceFor(content: string): string {
  // Reject characters that could break out of the Content-Security-Policy attribute.
  return content.replace(/[^A-Za-z0-9*.:/+_-]/g, '');
}

function htmlLang(locale: UiLocale): string {
  return locale === 'zh-CN' ? 'zh-CN' : 'en';
}

/** Strict content security policy: bundled resources only, no inline code, no network, no workers. */
export function buildPreviewCsp(cspSource: string, nonce: string): string {
  const source = cspSourceFor(cspSource);
  if (!NONCE_PATTERN.test(nonce)) throw new Error('Invalid preview nonce');
  return [
    "default-src 'none'",
    `img-src ${source} data: blob:`,
    `style-src ${source} 'nonce-${nonce}'`,
    `font-src ${source} data:`,
    `script-src 'nonce-${nonce}'`,
    "connect-src 'none'",
    "worker-src 'none'",
    "frame-src 'none'",
    "object-src 'none'",
    "media-src 'none'",
    "base-uri 'none'",
    "form-action 'none'"
  ].join('; ');
}

function icon(path: string): string {
  return `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="${path}" /></svg>`;
}

export function buildPreviewHtml(options: PreviewHtmlOptions): string {
  const locale = resolveUiLocale(options.locale);
  const t = previewTranslator(locale);
  const csp = buildPreviewCsp(options.cspSource, options.nonce);
  const title = escapeHtml(options.title ?? t('TeXPane PDF preview'));
  const scriptUri = escapeHtml(options.scriptUri);
  const styleUri = escapeHtml(options.styleUri);
  const nonce = escapeHtml(options.nonce);
  const lang = htmlLang(locale);
  const goToSourceTitle = escapeHtml(
    t('Show the source for the reading position. Double-click the PDF for a specific point.')
  );

  return `<!doctype html>
<html lang="${lang}">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta http-equiv="Content-Security-Policy" content="${escapeHtml(csp)}" />
    <title>${title}</title>
    <link rel="stylesheet" nonce="${nonce}" href="${styleUri}" />
  </head>
  <body data-locale="${locale}">
    <main id="app" class="preview-app" data-pdf="empty">
      <header id="toolbar" class="toolbar" role="toolbar" aria-label="${escapeHtml(t('PDF preview toolbar'))}">
        <div class="toolbar-group toolbar-start">
          <button
            id="goToSourceBtn"
            class="icon-btn"
            type="button"
            disabled
            title="${goToSourceTitle}"
            aria-label="${escapeHtml(t('Go to source'))}"
          >
            ${icon('M20 12H4m6-6-6 6 6 6')}
          </button>
          <span id="loadStatus" class="load-status" role="status" aria-live="polite"></span>
        </div>
        <span class="spacer"></span>
        <div class="toolbar-group toolbar-end">
          <span id="pageIndicator" class="page-indicator" title="${escapeHtml(t('Current page / total pages'))}"
            >- / -</span
          >
          <button
            id="zoomOutBtn"
            class="icon-btn"
            type="button"
            title="${escapeHtml(t('Zoom out'))}"
            aria-label="${escapeHtml(t('Zoom out'))}"
          >
            ${icon('M5 12h14')}
          </button>
          <button
            id="zoomLabel"
            class="zoom-label"
            type="button"
            title="${escapeHtml(t('Reset to 100%'))}"
            aria-label="${escapeHtml(t('Zoom level. Click to reset to 100%.'))}"
          >
            100%
          </button>
          <button
            id="zoomInBtn"
            class="icon-btn"
            type="button"
            title="${escapeHtml(t('Zoom in'))}"
            aria-label="${escapeHtml(t('Zoom in'))}"
          >
            ${icon('M5 12h14M12 5v14')}
          </button>
          <button
            id="zoomFitBtn"
            class="icon-btn"
            type="button"
            title="${escapeHtml(t('Fit to width'))}"
            aria-label="${escapeHtml(t('Fit to width'))}"
          >
            ${icon('M3 5v14M21 5v14M6 12h12M9 9l-3 3 3 3M15 9l3 3-3 3')}
          </button>
          <button
            id="refreshPdfBtn"
            class="icon-btn"
            type="button"
            title="${escapeHtml(t('Reload the PDF at the current position'))}"
            aria-label="${escapeHtml(t('Refresh PDF'))}"
          >
            ${icon('M20 5v6h-6M20 11a8 8 0 1 0-2 7')}
          </button>
        </div>
      </header>
      <div id="banner" class="banner" role="status" aria-live="polite" hidden></div>
      <div id="notice" class="notice" role="alert" hidden></div>
      <section id="pdfPane" class="pdf-pane">
        <div
          id="pdfContainer"
          class="pdf-container"
          tabindex="0"
          aria-label="${escapeHtml(t('TeXPane PDF preview'))}"
        ></div>
      </section>
    </main>
    <script nonce="${nonce}" src="${scriptUri}"></script>
  </body>
</html>
`;
}
