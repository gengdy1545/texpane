/** Translate only the initial UI shell. Never translate document or diagnostic text. */
export function translateShell(doc: Document, messages: Readonly<Record<string, string>>): void {
  doc.documentElement.lang = 'zh-CN';
  for (const element of doc.querySelectorAll('[data-i18n]')) {
    for (const key of ['title', 'aria-label']) {
      const value = element.getAttribute(key);
      if (value && Object.hasOwn(messages, value)) element.setAttribute(key, messages[value]);
    }
    for (const node of element.childNodes) {
      if (node.nodeType !== Node.TEXT_NODE) continue;
      const source = node.textContent ?? '';
      const key = source.trim().replace(/\s+/g, ' ');
      if (key && Object.hasOwn(messages, key))
        node.textContent = source.replace(source.trim(), () => messages[key]);
    }
  }
}

/** English source strings are the keys. Substitute values after choosing the language. */
export function translator<T extends Record<string, string>>(messages: T, chinese: boolean) {
  return (key: keyof T & string, ...args: (string | number)[]): string => {
    const template = chinese ? messages[key] : key;
    return template.replace(/\{(\d+)\}/g, (_, n) => String(args[Number(n)]));
  };
}
